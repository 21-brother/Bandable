const el=id=>document.getElementById(id);
const ms=x=>Number.isFinite(x)?(x<.001?'<1':Math.round(x*1000))+' ms':'—';
const node=(tag,text='')=>Object.assign(document.createElement(tag),{textContent:text});

// Request short packets from the other end. Do not alter the browser's own
// local description. The peer may choose a different packet duration.
export function requestShortPackets(sdp) {
  if(!/^a=rtpmap:\d+ opus\/48000/im.test(sdp)) return sdp;
  return sdp.replace(/^a=ptime:\d+\r?\n/gm,'').replace(/^(m=audio [^\r\n]+\r?\n)/m,'$1a=ptime:10\r\n');
}
export function receiveStats(report,previous) {
  let pair,inbound;
  for(const item of report.values()) {
    if(item.type==='transport' && item.selectedCandidatePairId) pair=report.get(item.selectedCandidatePairId);
    if(!pair && item.type==='candidate-pair' && item.nominated && item.state==='succeeded') pair=item;
    if(item.type==='inbound-rtp' && item.kind==='audio') inbound=item;
  }
  const old=previous?.id===inbound?.id?previous:null;
  const count=inbound?.jitterBufferEmittedCount-(old?.jitterBufferEmittedCount??0);
  const delay=inbound?.jitterBufferDelay-(old?.jitterBufferDelay??0);
  const received=inbound?.packetsReceived-(old?.packetsReceived??0);
  const lost=Math.max(0,inbound?.packetsLost-(old?.packetsLost??0));
  return {inbound,rtt:pair?.currentRoundTripTime,
    buffer:count>0 && delay>=0?delay/count:undefined,
    loss:received+lost>0?lost/(received+lost):undefined};
}

// Slow the downward adjustment to avoid oscillating on a bursty link.
export function adaptBuffer(peer,jitter,missing) {
  const level=peer.target;
  if(!Number.isFinite(peer.pcm?missing:jitter)) return level;
  const high=peer.pcm?missing>.015:jitter>(level<=12 ? .008 : .017);
  const low=peer.pcm?missing<.002:jitter<(level<=25 ? .004 : .010);
  peer.bad=high?(peer.bad||0)+1:0;
  peer.good=low?(peer.good||0)+1:0;
  if(peer.bad>=2 && level<45) {
    peer.bad=0;
    return level<25?25:45;
  }
  if(peer.good>=8 && level>12) {
    peer.good=0;
    return level>25?25:12;
  }
  return level;
}

function meterFor(context,source,meter) {
  const analyser=context.createAnalyser();
  analyser.fftSize=512;
  source.connect(analyser);
  const values=new Float32Array(analyser.fftSize);
  return ()=>{
    analyser.getFloatTimeDomainData(values);
    let sum=0;
    for(const x of values) sum+=x*x;
    meter.value=Math.min(1,Math.sqrt(sum/values.length)*3);
  };
}

// Exchange one complete description per direction. This setup wait does not
// sit on the media path. No external STUN/TURN service is contacted.
export async function describe(pc,type) {
  const desc=type==='offer'?await pc.createOffer():await pc.createAnswer();
  await pc.setLocalDescription(desc);
  if(pc.iceGatheringState!=='complete') await new Promise(resolve=>{
    const complete=()=>{
      clearTimeout(timeout);
      pc.removeEventListener('icegatheringstatechange',check);
      resolve();
    };
    const check=()=>{if(pc.iceGatheringState==='complete') complete();};
    const timeout=setTimeout(complete,3000);
    pc.addEventListener('icegatheringstatechange',check);
    check();
  });
  if(pc.signalingState==='closed') return null;
  return {type,sdp:requestShortPackets(pc.localDescription.sdp)};
}

export function createLiveAudio({send,changed,route}) {
  const panel=el('room-box'),mic=el('live-mic'),join=el('live-join'),input=el('live-input');
  const peers=new Map(),strips=new Map();
  let context,voice='',ack=0,stream,localSource,localMeter,clock,statsTimer,requestId=0,opening=false;
  let pcm=false,captureNode,listenOnly=false,openedForListener=false;
  const mode=el('live-mode');
  mode.onchange=()=>{
    el('live-mode-note').textContent=mode.value==='pcm'?
      '双方都选极速时使用 48 kHz 单声道 PCM，建议有线局域网。其他连接自动使用 Opus。':
      '优先兼容性，申请 10 ms 音频包。退出音频后可切换模式。';
  };
  mode.onchange();
  const warn=text=>el('live-error').textContent=text;
  const unsupported=!window.isSecureContext?'麦克风需要安全连接。请用受信任的 HTTPS 邀请链接，或在服务电脑上使用本机地址。':
    !window.RTCPeerConnection || !window.AudioContext?'当前浏览器无法建立音频直连，请使用新版 Chrome 或 Edge。':'';
  function refresh() {
    const active=!!voice,live=!!stream;
    join.disabled=!!unsupported || (!!context&&!active);
    mode.disabled=!!context;
    join.textContent=active?'退出音频':'加入收听';
    el('live-help').textContent=listenOnly?'旁听模式 · 已关闭麦克风，可单独调节队友音量。':live?'正在传声 · 已加入音频的队友都能听到你。':
      active?'正在收听 · 开启麦克风后，队友才能听到你。':'建议戴耳机。先加入收听，再按需开启麦克风。';

    mic.disabled=listenOnly || !active || !navigator.mediaDevices?.getUserMedia;
    mic.setAttribute('aria-pressed',live);
    mic.querySelector('span').textContent=opening?'取消授权请求':live?'关闭麦克风':'开启麦克风';
    input.disabled=el('live-echo').disabled=opening||live;
    el('mic-kill').hidden=!live;
    el('live-state').textContent=live?'开麦中':active?'收听中':'未加入';

    el('live-output').textContent=active?'本机输出估计 '+ms(context.outputLatency):'';
    const settings=stream?.getAudioTracks()[0]?.getSettings();
    el('live-device').textContent=live?[
      settings.sampleRate?settings.sampleRate+' Hz':'',settings.channelCount?settings.channelCount+' 声道':'',
      Number.isFinite(settings.latency)?'采集延迟估计 '+ms(settings.latency):'',
      '关麦后可切换设备'
    ].filter(Boolean).join(' · '):'乐器模式请求关闭自动增益和降噪。优先用声卡硬件直通监听自己。';
  }
  async function devices() {
    if(!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const all=await navigator.mediaDevices.enumerateDevices();
      const selected=stream?.getAudioTracks()[0]?.getSettings().deviceId||input.value;
      const list=all.filter(d=>d.kind==='audioinput' && d.deviceId && d.deviceId!=='default');
      input.replaceChildren(new Option('系统默认输入',''),...list.map((d,i)=>new Option(d.label||'输入 '+(i+1),d.deviceId)));
      if(list.some(d=>d.deviceId===selected)) input.value=selected;
    } catch { /* Default device remains available. */ }
  }
  function open() {
    refresh();
    if(unsupported) warn(unsupported);

    devices();

    context?.resume().catch(()=>warn('播放被暂停，请退出音频后重新加入。'));
  }
  navigator.mediaDevices?.addEventListener?.('devicechange',()=>{if(panel.open) devices();});

  const quality=el('live-quality');
  function applyQuality(p) {
    if(p.pcm || !p.transceiver || p.pc.signalingState!=='stable') return;
    // Avoid racing setParameters calls on the same RTCRtpSender.
    p.setting=(p.setting??Promise.resolve()).then(async()=>{
      if(!current(p) || p.pc.signalingState!=='stable') return;
      const sender=p.transceiver.sender,options=sender.getParameters();
      const bitrate=Number(quality.value)*1000;
      if(!options.encodings?.length) {
        if(sender.track) warn('浏览器未提供音质设置，实际发送由浏览器控制。');
        return;
      }
      for(const encoding of options.encodings) encoding.maxBitrate=bitrate;
      await sender.setParameters(options);
      if(!current(p)) return;
      const applied=sender.getParameters().encodings[0]?.maxBitrate;
      p.cap=applied/1000;
      if(applied!==bitrate && sender.track) warn('浏览器未采用音质上限，实际发送由浏览器控制。');
    }).catch(()=>{
      if(current(p) && p.transceiver.sender.track) warn('无法切换发送音质，当前音频连接已保留。');
    });
  }
  function qualityNote() {
    const direct=[...peers.values()].filter(p=>p.pcm).length;
    el('quality-note').textContent=direct===peers.size && direct?'当前均为 PCM 直连，音质设置仅影响 Opus。':
      '限制每路 Opus 发送码率。上行拥堵时可选省流，PCM 不受影响。';
    quality.disabled=direct>0 && direct===peers.size;
  }
  quality.onchange=()=>{
    for(const p of peers.values()) applyQuality(p);
    qualityNote();
  };
  qualityNote();
  const auto=()=>el('live-buffer').value==='auto';
  function applyBuffer(peer,target=auto()?12:+el('live-buffer').value) {
    peer.target=target;
    peer.bad=peer.good=0;
    if(peer.pcm) {
      peer.source.port.postMessage(auto()?{target}:target);
      return;
    }
    if(!peer.transceiver) return;
    const receiver=peer.transceiver.receiver;
    try {
      if('jitterBufferTarget' in receiver) receiver.jitterBufferTarget=target;
    } catch { /* The browser remains responsible for the playout buffer. */ }
  }
  el('live-buffer').onchange=()=>{for(const p of peers.values()) applyBuffer(p);};
  function remix() {
    const solo=[...peers.values()].some(p=>p.strip.solo && p.pc.connectionState==='connected');
    for(const p of peers.values()) {
      const mix=p.strip;
      const silent=p.replaced || mix.muted || (solo && !mix.solo);
      p.gain.gain.setTargetAtTime(silent?0:Number(mix.level.value)/100,context.currentTime,.005);
    }
  }
  function detach(p) {
    const strip=p.strip;
    strip.peer=null;
    strip.details.hidden=true;
    strip.meter.value=0;
    strip.status.textContent='未连接';
    strip.info.textContent='';
  }
  function syncStrips(members) {
    const others=members.filter(m=>!m.self);
    for(const [id,strip] of strips) if(!others.some(m=>m.uid===id)) {
      strip.row.remove();
      strips.delete(id);
    }
    for(const m of others) {
      const strip=strips.get(m.uid)??createStrip(m);
      if(!strip.peer) strip.status.textContent=m.stale?'重连中':!m.voice?'未加入音频':!voice?'等待你收听':'连接中…';
    }
  }
  function resetRoom() {
    stop();
    syncStrips([]);
  }
  function removePeer(p) {
    peers.delete(p.id);
    remix();

    qualityNote();

    p.channel?.close();
    if(p.pcm) p.source.port.close();
    p.pc.close();
    p.source?.disconnect();
    p.gain.disconnect();
    if(p.pull) p.pull.srcObject=null;
    detach(p);
  }
  function mute() {
    requestId++;
    opening=false;
    localMeter=null;
    localSource?.disconnect();
    captureNode?.port.close();
    captureNode=null;
    localSource=null;
    stream?.getTracks().forEach(t=>t.stop());
    stream=null;
    for(const p of peers.values()) p.transceiver?.sender.replaceTrack(null).catch(()=>{});
    el('live-level').value=0;
    refresh();
    changed();
  }
  async function capture() {
    if(listenOnly) return;
    if(stream || opening) {mute();return;}
    if(!context) return;
    const id=++requestId;
    opening=true;
    warn('');
    refresh();
    try {
      const acquired=await navigator.mediaDevices.getUserMedia({video:false,audio:{
        ...(input.value?{deviceId:{exact:input.value}}:{}),
        echoCancellation:el('live-echo').checked,noiseSuppression:false,autoGainControl:false,
        channelCount:{ideal:1},sampleRate:{ideal:48000},latency:{ideal:0}
      }});
      if(!context || id!==requestId) {
        acquired.getTracks().forEach(t=>t.stop());
        return;
      }
      stream=acquired;
      const [track]=stream.getAudioTracks();
      track.onended=()=>{if(stream===acquired){mute();warn('输入设备已断开。');}};
      localSource=context.createMediaStreamSource(stream);
      localMeter=meterFor(context,localSource,el('live-level'));
      if(pcm) {
        captureNode=new AudioWorkletNode(context,'riff-capture',{
          numberOfOutputs:0,channelCount:1,channelCountMode:'explicit'
        });
        captureNode.port.onmessage=({data})=>{
          if(stream!==acquired) return;
          for(const {channel} of peers.values()) {
            // Never queue old music behind a slow network link.
            if(channel?.readyState==='open' && channel.bufferedAmount<4*data.byteLength)
              channel.send(data);
          }
        };
        localSource.connect(captureNode);
      }
      // No local mic-to-speaker route. Hardware monitoring avoids a delayed echo.
      await Promise.all(Array.from(peers.values(),p=>p.transceiver?.sender.replaceTrack(track)));
      if(id!==requestId) return;
      for(const p of peers.values()) applyQuality(p);
      opening=false;
      devices();
      refresh();
      changed();
    } catch(e) {
      if(id!==requestId) return;
      mute();
      warn(e.name==='NotAllowedError'?'麦克风未获授权，请检查站点权限。':e.name==='NotFoundError'?'未找到音频输入设备。':'无法打开该输入，请检查声卡或选择其他设备。');
    }
  }
  mic.onclick=capture;
  el('mic-kill').onclick=mute;

  function stop(reason='') {
    if(!context) return;
    voice='';
    pcm=false;
    ack=0;
    clearInterval(clock);
    clearInterval(statsTimer);
    for(const p of peers.values()) removePeer(p);
    context.close().catch(()=>{});
    context=null;
    mute();
    warn(reason);
  }
  join.onclick=async()=>{
    if(context) {stop();return;}
    warn('');
    try {
      pcm=mode.value==='pcm';
      context=new AudioContext({latencyHint:.005,...(pcm?{sampleRate:48000}:{})});
      const owner=context;
      join.disabled=true;
      mode.disabled=true;
      await context.resume();
      if(owner!==context) return;
      if(pcm) {
        try {
          await context.audioWorklet.addModule('/pcm-worklet.js');
          if(owner.sampleRate!==48000) throw new Error();
        } catch {
          if(owner!==context) return;
          pcm=false;
          warn('设备不支持极速模式，本次使用 Opus。');
        }
      }
      if(owner!==context) return;
      voice=Array.from(crypto.getRandomValues(new Uint8Array(12)),n=>n.toString(16).padStart(2,'0')).join('');
      clock=setInterval(()=>{
        if(!panel.open) return;
        localMeter?.();
        for(const p of peers.values()) p.measure?.();
      },80);
      statsTimer=setInterval(()=>{
        if(panel.open || auto()) for(const p of peers.values()) stats(p);
      },1000);
      el('live-buffer').disabled=!pcm && !('jitterBufferTarget' in RTCRtpReceiver.prototype);
      if(el('live-buffer').disabled) {
        warn('此浏览器自动管理接收缓冲，无法手动调整。');
      }
      refresh();
      changed();
    } catch {stop();warn('音频设备启动失败，请检查浏览器和输出设备。');}
  };

  async function stats(p) {
    if(p.pc.connectionState!=='connected') return;
    try {
      const report=await p.pc.getStats();
      const data=receiveStats(report,p.last);
      const sent=[...report.values()].find(s=>s.type==='outbound-rtp' && s.kind==='audio');
      const elapsed=sent?.timestamp-p.sent?.timestamp;
      const kbps=elapsed>0 && sent.bytesSent>p.sent.bytesSent?Math.round(8*(sent.bytesSent-p.sent.bytesSent)/elapsed):null;
      p.sent=sent;
      if(!current(p)) return;
      p.last=data.inbound;
      const ratio=p.pcm?p.metrics?.loss:data.loss;
      const buffer=p.pcm?(p.metrics?.buffer??NaN)/1000:data.buffer;
      const loss=Number.isFinite(ratio)?(100*ratio).toFixed(1)+'%':'—';
      const adaptive=auto() && (p.pcm || 'jitterBufferTarget' in (p.transceiver?.receiver??{}));
      if(adaptive && p.mic) {
        const target=adaptBuffer(p,data.inbound?.jitter,ratio);
        if(target!==p.target) applyBuffer(p,target);
      }
      p.info.textContent=(p.pcm?'PCM':'Opus')+(route()?.iceTransportPolicy==='relay'?' · 中继往返 ':' · 直连往返 ')+ms(data.rtt)+' · 接收缓冲 '+ms(buffer)+
        (adaptive?' · 自动目标 '+p.target+' ms':'')+(p.pcm?' · 缺帧 ':' · 丢包 ')+loss+
        (p.cap?' · 发送上限 '+p.cap+' kbps':'')+(kbps?' · 实发 '+kbps+' kbps':'');
    } catch { /* The participant may have left while stats were being sampled. */ }
  }
  const current=p=>peers.get(p.id)===p;
  function failed(p) {
    if(current(p)) p.status.textContent='连接失败，请退出音频重连';
  }
  async function transmit(p,type) {
    const description=await describe(p.pc,type);
    if(current(p) && description) await send({from:voice,to:p.id,...description});
  }
  function createStrip(m) {
    const row=node('div'),head=node('div'),status=node('span','连接中…'),info=node('small');
    const meter=node('meter'),level=node('input'),output=node('output','100%');
    const cut=node('button','M'),solo=node('button','S'),controls=node('div');
    cut.title='静音';
    solo.title='独奏';
    cut.setAttribute('aria-label','静音 '+m.name);
    solo.setAttribute('aria-label','独奏 '+m.name);
    solo.setAttribute('aria-pressed','false');
    const details=node('details'),toggle=node('summary','连接详情');
    details.append(toggle,info);
    row.className='live-peer';
    head.append(meter,status);
    level.type='range';
    level.min=0;
    level.max=150;
    level.value=100;
    level.setAttribute('aria-label',m.name+' 监听音量');
    meter.setAttribute('aria-label',m.name+' 电平');
    cut.setAttribute('aria-pressed','false');
    controls.append(cut,solo,level,output);
    details.hidden=true;
    row.append(controls,head,details);
    const mini=level.cloneNode(),hint=node('output','100%');
    const compact=node('span');
    compact.className='peer-level';
    compact.append(mini,hint);

    const strip={row,compact,status,info,meter,level,details,solo:false,muted:false};
    strips.set(m.uid,strip);
    cut.onclick=()=>{
      strip.muted=!strip.muted;
      cut.setAttribute('aria-pressed',strip.muted);
      remix();
    };
    solo.onclick=()=>{
      strip.solo=!strip.solo;
      solo.setAttribute('aria-pressed',strip.solo);
      remix();
    };
    level.oninput=mini.oninput=e=>{
      level.value=mini.value=e.target.value;
      hint.textContent=output.textContent=level.value+'%';
      for(const slider of [level,mini]) slider.setAttribute('aria-valuetext',output.textContent);
      remix();
    };
    return strip;
  }
  function addPeer(m) {
    const pc=new RTCPeerConnection({...route(),bundlePolicy:'max-bundle'});
    const direct=pcm && m.pcm;
    const transceiver=!direct && voice<m.voice?pc.addTransceiver(stream?.getAudioTracks()[0]??'audio',{direction:'sendrecv'}):null;
    const codecs=RTCRtpReceiver.getCapabilities?.('audio')?.codecs.filter(c=>c.mimeType.toLowerCase()==='audio/opus');
    if(codecs?.length && transceiver?.setCodecPreferences) transceiver.setCodecPreferences(codecs);
    const strip=strips.get(m.uid);
    const {status,info,meter}=strip;
    strip.details.hidden=false;
    status.textContent='连接中…';
    const gain=context.createGain();
    gain.connect(context.destination);
    const p={id:m.voice,name:m.name,pc,transceiver,strip,status,info,gain,mic:m.mic,pcm:direct};
    strip.peer=p;
    peers.set(p.id,p);

    qualityNote();
    if(direct) {
      p.source=new AudioWorkletNode(context,'riff-playout',{numberOfInputs:0,outputChannelCount:[1]});
      p.source.connect(gain);
      p.source.port.onmessage=e=>{p.metrics=e.data;};
      p.measure=meterFor(context,p.source,meter);
      p.channel=pc.createDataChannel('pcm',{id:0,negotiated:true,ordered:false,maxRetransmits:0});
      p.channel.binaryType='arraybuffer';
      p.channel.onmessage=({data})=>{
        if(current(p) && data instanceof ArrayBuffer && data.byteLength===260) p.source.port.postMessage(data,[data]);
      };
      p.channel.onclose=()=>failed(p);
    }
    applyBuffer(p);

    remix();
    p.update=()=>{
      if(!current(p)) return;
      const state=pc.connectionState;
      if(state==='failed') failed(p);
      else status.textContent=state==='connected'?(p.mic?'正在传声':'仅收听'):state==='disconnected'?'连接中断':'连接中…';
    };
    pc.onconnectionstatechange=()=>{
      p.update();
      if(!current(p)) return;
      remix();
      if(pc.connectionState==='connected') applyQuality(p);
    };
    pc.ontrack=event=>{
      if(!current(p)) return;
      p.transceiver=event.transceiver;
      applyBuffer(p);
      const incoming=new MediaStream([event.track]);
      // Some Chromium versions only pull a remote WebRTC track once it
      // has been attached to a media element. All audible output uses gain.
      p.pull=new Audio();
      p.pull.muted=true;
      p.pull.srcObject=incoming;
      p.pull.play().catch(()=>{});
      p.source=context.createMediaStreamSource(incoming);
      p.source.connect(gain);
      p.measure=meterFor(context,p.source,meter);
    };
    if(voice<p.id) transmit(p,'offer').catch(()=>failed(p));
    return p;
  }
  async function accept(p,msg) {
    await p.pc.setRemoteDescription({type:msg.type,sdp:msg.sdp});
    if(current(p) && msg.type==='offer') {
      if(!p.pcm) {
        p.transceiver=p.pc.getTransceivers()[0];
        p.transceiver.direction='sendrecv';
        await p.transceiver.sender.replaceTrack(stream?.getAudioTracks()[0]??null);
      }
      if(current(p)) await transmit(p,'answer');
    }
    if(current(p)) applyQuality(p);
  }
  function update(packet) {
    syncStrips(packet.members);
    if(!voice || packet.members.find(m=>m.self)?.voice!==voice) return;
    const others=packet.members.filter(m=>!m.self && m.voice);
    for(const p of peers.values()) if(!others.some(m=>m.voice===p.id)) removePeer(p);
    try {
      for(const m of others) {
        const p=peers.get(m.voice)??addPeer(m);
        if(p.mic!==m.mic) {p.mic=m.mic;p.update();}
      }
      const last=ack;
      for(const msg of packet.signals??[]) {
        if(msg.to!==voice || msg.id<=last) continue;
        ack=Math.max(ack,msg.id);
        const p=peers.get(msg.from);
        if(p) accept(p,msg).catch(()=>failed(p));
      }

    } catch {stop('此浏览器无法打开音频连接，请重新加入。');}
  }
  function setListening(enabled) {
    if(enabled===listenOnly) return;
    listenOnly=enabled;
    if(enabled) {
      if(stream || opening) mute();
      openedForListener=!context && !unsupported;
      if(openedForListener) join.onclick();
    } else {
      if(openedForListener) stop();
      openedForListener=false;
    }
    refresh();
  }
  function replaceInputs(ids) {
    let dirty=false;
    for(const p of peers.values()) if(!!p.replaced!==ids.has(p.id)) {
      p.replaced=ids.has(p.id);
      dirty=true;
    }
    if(dirty) remix();
  }
  return {listen:()=>{if(!context&&!unsupported) return join.onclick();},inputs:()=>({peers,stream}),replaceInputs,strip:uid=>strips.get(uid),snapshot:()=>({voice,mic:!!stream,ack,pcm}),update,stop,resetRoom,open,setListening,unsupported};
}
