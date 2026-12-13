const median=values=>[...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
export function updateClock(s,server,received,rtt) {
  const offset=server-received+rtt/2;
  if(s.pings.length && Math.abs(offset-s.offset)>1000+rtt) s.pings.length=0;
  s.pings.push({rtt,offset});
  if(s.pings.length>9) s.pings.shift();
  s.latency=Math.max(1,Math.round(median(s.pings.slice(-5).map(p=>p.rtt))));
  // Recent short round trips give the tightest bounds on the clock offset.
  s.offset=median([...s.pings].sort((a,b)=>a.rtt-b.rtt).slice(0,3).map(p=>p.offset));
}
export function deviceMs(ctx) {
  return Math.min(500,Math.max(0,Math.round(1000*((ctx?.baseLatency||0)+(ctx?.outputLatency||0)))));
}

function playBuffer(ctx,buffer,at) {
  const source=ctx.createBufferSource();
  source.buffer=buffer;
  source.connect(ctx.destination);
  source.onended=()=>source.disconnect();
  source.start(at);
  return source;
}

export function drums(ctx,untilStart) {
  if(!ctx) return ()=>{};
  const end=ctx.currentTime+untilStart/1000,notes=[];
  for(let i=0;i<3;i++) {
    const at=end-3+i;
    if(at<ctx.currentTime-.08) continue;
    const buffer=ctx.createBuffer(1,Math.round(ctx.sampleRate*.26),ctx.sampleRate);
    const x=buffer.getChannelData(0);
    let phase=0,last=0;
    for(let j=0;j<x.length;j++) {
      const t=j/ctx.sampleRate,noise=Math.random()*2-1;
      phase+=2*Math.PI*((i===1?174:62)+125*Math.exp(-t*45))/ctx.sampleRate;
      const body=.36*Math.sin(phase)*Math.exp(-t*(i===1?30:20));
      const snap=(noise-last)*(i===1 ? .18 : .1)*Math.exp(-t*(i===1?24:i===2?28:76));
      x[j]=(body+snap)*(i===2?1.25:1);
      last=noise;
    }
    notes.push(playBuffer(ctx,buffer,Math.max(ctx.currentTime,at)));
  }
  return ()=>notes.forEach(note=>note.stop());
}

export function sweep(rate) {
  const wave=new Float32Array(Math.round(rate*.035));
  for(let n=0;n<wave.length;n++) {
    const u=n/wave.length;
    wave[n]=.14*Math.sin(Math.PI*u)**2*Math.sin(2*Math.PI*n/rate*(600+1350*u));
  }
  return wave;
}

// Match three known sweeps against local mic frames. Reject silence, unrelated
// sound and inconsistent peaks rather than applying an arbitrary correction.
export function measureEcho(wave,samples,rate,spacing) {
  let energy=0;
  for(const v of wave) energy+=v*v;
  const hits=[];
  const stride=Math.max(1,Math.floor(rate/16000));
  for(let k=0;k<3;k++) {
    let peak=.34,lag=null;
    for(let i=0;i<rate*.48;i+=stride) {
      const start=spacing*k+i;
      let sum=0,power=0;
      for(let j=0;j<wave.length;j+=stride) {
        const v=samples[start+j];
        sum+=wave[j]*v;
        power+=v*v;
      }
      if(power<1e-8*wave.length/stride) continue;
      const score=Math.abs(sum)/Math.sqrt(power*energy/stride);
      if(score>peak) {peak=score;lag=1000*i/rate;}
    }
    if(lag!==null) hits.push(lag);
  }
  const center=median(hits);
  const stable=hits.filter(n=>Math.abs(n-center)<=8);
  if(stable.length<2 || center<1) throw new Error('未检测到稳定的回声，请靠近麦克风后重试。');
  return Math.round(median(stable));
}

const el=id=>document.getElementById(id);
export function setupTiming(app,current,audio,check) {
  const dialog=el('timing-box'),result=el('timing-result'),test=el('timing-test');
  let job;
  const context=()=>app.api?.player.output.context;
  function advance() {
    const s=current();
    return s?.correction??deviceMs(context());
  }
  function refresh() {
    const s=current();
    if(!s || !dialog.open) return;
    el('timing-net').textContent=s.latency?s.latency+' ms':'测速中';
    el('timing-clock').textContent=s.pings.length?(s.offset>=0?'+':'')+Math.round(s.offset)+' ms':'校时中';
    el('timing-out').textContent=advance()+' ms'+(s.correction!=null?' · 已校准':advance()?' · 设备估算':' · 未报告');
    el('timing-echo').textContent=s.echo?s.echo+' ms':'尚未测量';
    el('timing-reset').disabled=!!job || s.correction==null;
    test.disabled=!!job || !context()?.audioWorklet || !navigator.mediaDevices?.getUserMedia;
    if(!job && test.disabled) result.textContent='测量需要本机或 HTTPS 页面以及支持音频处理的浏览器。';
  }
  function reset() {
    const s=current();
    if(s) s.echo=s.correction=null;
    result.textContent='';
    refresh();
  }
  function cancel() {
    job?.abort();
    job=null;
  }
  el('timing-open').onclick=()=>{
    app.api?.player.output.activate();
    dialog.showModal();
    result.textContent='';
    refresh();
  };
  el('timing-reset').onclick=reset;
  el('timing-close').onclick=()=>dialog.close();
  el('timing-network').onclick=()=>{
    cancel();
    dialog.close();
    check.open();
  };
  el('acoustic').ontoggle=()=>{
    if(!el('acoustic').open && job) {
      cancel();
      result.textContent='已停止本机测量。';
      refresh();
    }
  };
  dialog.onclose=cancel;
  navigator.mediaDevices?.addEventListener?.('devicechange',()=>{if(!job) reset();});
  test.onclick=async()=>{
    const s=current(),ctx=context();
    if(!s || !ctx || job) return;
    if(s.jam?.joined || app.api.playerState===1 || audio.snapshot().voice) {
      result.textContent='请先暂停播放、退出合练和实时音频，再测量。';
      return;
    }
    const controller=job=new AbortController(),signal=controller.signal;
    let stream,probe,input,timer;
    const notes=[];
    function cleanup() {
      clearTimeout(timer);
      stream?.getTracks().forEach(t=>t.stop());
      input?.disconnect();
      probe?.disconnect();
      probe?.port.postMessage('stop');
      probe?.port.close();
      probe=null;
      notes.forEach(n=>n.stop());
    }
    signal.onabort=cleanup;
    result.textContent='请允许使用麦克风，等待三声测试音…';
    refresh();
    try {
      await ctx.resume();
      if(signal.aborted) return;
      const device=el('live-input').value;
      stream=await navigator.mediaDevices.getUserMedia({audio:{deviceId:device?{exact:device}:undefined,
        echoCancellation:false,noiseSuppression:false,autoGainControl:false,latency:{ideal:0}}});
      if(signal.aborted) return;
      const inputMs=(stream.getAudioTracks()[0].getSettings().latency||0)*1000;
      await ctx.audioWorklet.addModule('/probe-worklet.js');
      if(signal.aborted) return;
      const rate=ctx.sampleRate,wave=sweep(rate),spacing=Math.round(rate*.6);
      const buffer=ctx.createBuffer(1,wave.length,rate);
      buffer.copyToChannel(wave,0);
      const samples=new Float32Array(3*spacing);
      probe=new AudioWorkletNode(ctx,'timing-probe');
      input=ctx.createMediaStreamSource(stream);
      input.connect(probe).connect(ctx.destination);
      const start=Math.ceil((ctx.currentTime+.45)*rate);
      for(let k=0;k<3;k++) notes.push(playBuffer(ctx,buffer,(start+k*spacing)/rate));
      await new Promise((resolve,reject)=>{
        signal.addEventListener('abort',()=>reject(new Error('已取消')),{once:true});
        timer=setTimeout(()=>reject(new Error('采集超时，请检查输入设备。')),5000);
        probe.port.onmessage=({data})=>{
          const at=data.frame-start;
          if(at>=samples.length) {resolve();return;}
          if(at>=0) samples.set(data.samples.subarray(0,samples.length-at),at);
        };
      });
      if(signal.aborted) return;
      stream.getTracks().forEach(t=>t.stop());
      const echo=measureEcho(wave,samples,rate,spacing);
      s.echo=echo;
      s.correction=Math.round(inputMs>0 && inputMs<echo?echo-inputMs:echo/2);
      result.textContent='测量完成。'+(inputMs>0 && inputMs<echo?'已扣除设备报告的输入延迟。':'输入延迟未知，按往返的一半估算。')+'下次合练生效。';
    } catch(e) {
      if(!signal.aborted) result.textContent=e.name==='Error'?e.message:'无法采集，请检查麦克风和浏览器权限。';
    } finally {
      cleanup();
      if(job===controller) job=null;
      refresh();
    }
  };
  return {advance,refresh,close:()=>{cancel();dialog.close();}};
}
