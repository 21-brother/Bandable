import {playableTakes,startAt} from './take-utils.js';
import {hubRequest,drawRecordings} from './hub.js';
// Capture only the local score bus and the consenting performers' inputs.
// A recording stays on this device unless its player chooses to retain a stem.
const el=id=>document.getElementById(id);
function writer(ctx,master=false) {
  const dest=ctx.createMediaStreamDestination(),chunks=[];
  const recorder=new MediaRecorder(dest.stream,{audioBitsPerSecond:128000});
  const result=new Promise(resolve=>{
    recorder.ondataavailable=e=>{if(e.data.size) chunks.push(e.data);};
    recorder.onstop=()=>{
      dest.stream.getTracks().forEach(t=>t.stop());
      resolve(new Blob(chunks,{type:recorder.mimeType||chunks[0]?.type||'audio/webm'}));
    };
  });
  recorder.start(1000);
  if(!master)return {dest,recorder,result};
  const headroom=ctx.createGain(),limiter=ctx.createDynamicsCompressor();
  headroom.gain.value=.72;
  limiter.threshold.value=-5;limiter.knee.value=3;limiter.ratio.value=18;
  limiter.attack.value=.003;limiter.release.value=.12;
  headroom.connect(limiter).connect(dest);
  return {dest:headroom,recorder,result};
}
const playing=s=>s?.jam?.joined && s.jam.started && !s.offline;
const extension=blob=>blob.type.includes('mp4')?'m4a':blob.type.includes('ogg')?'ogg':'webm';
export function createRecorder(app,audio,request,current) {
  const box=el('record-box'),preview=el('record-preview'),status=el('record-status');
  const clips=new Map();
  let api,take,timer,unsub=[],url,finished,signature,started,shared=[],nextRead=0,loading=false;
  async function refreshStems(){
    const ref=app.teamRef(),owner=api;
    if(!ref || loading===owner || !owner)return;
    loading=owner;
    try{
      const rows=await hubRequest('stems',ref);
      if(owner===api)shared=rows.map(c=>({...c,ref}));
    } catch {if(owner===api)shared=[];}
    finally {if(loading===owner)loading=false;}
  }
  status.onclick=()=>el('room-details').click();
  function clearPreview(){
    preview.pause();preview.removeAttribute('src');
    if(url) URL.revokeObjectURL(url);
    url=null;
  }
  box.onclose=()=>{
    if(box.open)return;
    clearPreview();
    for(const id of ['record-save','record-solo','record-keep'])el(id).onclick=null;
  };
  function present(t,mix,solo) {
    clearPreview();
    const personal=!!(t.hadInput && solo?.size);
    const download=(blob,name)=>app.saveFile(blob,t.title+' · '+name+'.'+extension(blob));
    el('record-detail').textContent=t.title+' · '+(t.loop?'循环选段':'合奏')+' · '+Math.round(t.seconds)+' 秒';
    if(mix.size) preview.src=url=URL.createObjectURL(mix);
    el('record-save').disabled=!mix.size;
    el('record-save').onclick=()=>download(mix,'合奏');
    el('record-solo').hidden=el('record-keep').hidden=!personal;
    el('record-solo').onclick=()=>download(solo,t.name);
    el('record-help').textContent=(t.synth?'':'未检测到伴奏输出。')+(t.missing?'部分队友的音频未连通。':'')+
      (personal?'记录后，个人录音将分享给本房间的合练成员，同谱、同调、同速时自动播放。离房或解散即清除，长期保留请另存。':
      t.listener?'旁听可保存本机收到的合奏。':'本次未录到个人输入。下次合练前请在排练室开启麦克风。');
    el('persist-row').hidden=!personal || !t.ref || !t.linear;
    el('record-persist').checked=false;
    el('record-persist').disabled=false;
    el('record-keep').textContent='记录我的轨道';
    el('record-keep').disabled=!personal || current()!==t.s || !t.linear;
    if(personal && !t.linear) el('record-help').textContent='本次改变了调性或速度，请下载保存。重录时请保持速度和调性不变。';
    if(personal&&solo.size>16*1024*1024){
      el('record-keep').disabled=true;el('persist-row').hidden=true;
      el('record-help').textContent='单轨超过 16 MB，无法上传分享。仍可下载合奏与个人原声。';
    }
    const previewUrl=preview.src;
    el('record-keep').onclick=async()=>{
      const b=el('record-keep');
      b.disabled=true;
      try {
        if(current()!==t.s) throw Error('房间已关闭');
        if(solo.size>16*1024*1024) throw Error('单轨超过 16 MB，请下载保存');
        if(t.ref && el('record-persist').checked){
          await hubRequest('stem',solo,{...t.ref,track:t.track,at:t.at,speed:t.speed,shift:t.shift});
          await refreshStems();
          if(!box.open||preview.src!==previewUrl)return;
          el('record-help').textContent='已保存到乐队空间。成员用这份乐队谱合练时会自动载入。';
        } else await request('retain',t.s,solo,{jam:t.id,at:t.at});
        if(!box.open||preview.src!==previewUrl)return;
        el('record-persist').disabled=true;
        b.textContent='已记录 ✓';
      } catch(e){if(box.open&&preview.src===previewUrl){el('record-help').textContent=e.message;b.disabled=false;}}
    };
    if(!box.open) box.showModal();
  }
  function finish() {
    const t=take;
    if(!t)return;
    take=null;finished=t.id;status.hidden=true;
    for(const cleanup of t.links.values()) cleanup();
    for(const c of clips.values())if(c.dest===t.mix.dest){
      try{c.gain.disconnect(c.dest);}catch{}
      c.dest=null;
    }
    for(const w of [t.mix,t.solo]) if(w && w.recorder.state!=='inactive') w.recorder.stop();
    Promise.all([t.mix.result,t.solo?.result]).then(([mix,solo])=>present(t,mix,solo));
  }
  // alphaTab swaps its worklet on resume. Identify the actual rendering
  // node by its Web Audio type, which also works in minified builds.
  function capture(t) {
    const {s,ctx}=t;
    const keep=new Set();
    const wire=(key,connect)=>{
      keep.add(key);
      if(!t.links.has(key)) t.links.set(key,connect());
    };
    const output=Object.values(api.player.output).find(n=>n instanceof AudioNode &&
      (n.port || typeof n.onaudioprocess==='function'));
    if(output) wire(output,()=>{
      t.synth=true;output.connect(t.mix.dest);
      return ()=>{try{output.disconnect(t.mix.dest);}catch{}};
    });
    const {peers,stream}=audio.inputs();
    if(stream?.active && t.solo) wire(stream,()=>{
      const mic=ctx.createMediaStreamSource(stream);
      mic.connect(t.solo.dest);
      t.micMonitor=ctx.createGain();
      mic.connect(t.micMonitor).connect(t.mix.dest);
      t.hadInput=true;
      const monitor=t.micMonitor;
      return ()=>{mic.disconnect();monitor.disconnect();};
    });
    if(t.micMonitor)t.micMonitor.gain.value=app.band.replaying?.has(t.track)?0:1;
    for(const m of s.members){
      if(m.self || !m.joined || m.listening || m.stale || !m.mic) continue;
      const p=peers.get(m.voice);
      if(!p?.source || p.pc.connectionState!=='connected') {t.missing=true;continue;}
      wire(p,()=>{
        const bridge=p.gain.context.createMediaStreamDestination();
        p.gain.connect(bridge);
        const src=ctx.createMediaStreamSource(bridge.stream);
        src.connect(t.mix.dest);
        return ()=>{
          try{p.gain.disconnect(bridge);}catch{}
          src.disconnect();bridge.stream.getTracks().forEach(track=>track.stop());
        };
      });
    }
    for(const [key,remove] of t.links) if(!keep.has(key)){remove();t.links.delete(key);}
    if(t.shift!==app.band.shift || t.speed!==Number(el('speed').value)) t.linear=false;
    const pause=api.playerState!==1;
    for(const w of [t.mix,t.solo]) {
      if(!w) continue;
      if(pause && w.recorder.state==='recording') w.recorder.pause();
      if(!pause && w.recorder.state==='paused') w.recorder.resume();
    }
    const now=performance.now();
    if(!pause)t.seconds+=(now-t.last)/1000;
    t.last=now;
    status.textContent=(pause?'录制暂停':'录制中')+' · '+Math.floor(t.seconds/60)+':'+String(Math.floor(t.seconds%60)).padStart(2,'0')+
      (!t.listener && !stream?' · 未开麦':'');
  }
  function begin(s) {
    if(!playing(s) || !api)return;
    started=s.jam.id;
    if(s.jam.record && !take && finished!==started) {
      const ctx=api.player.output.context,listener=s.jam.listening;
      const track=+el('jam-track').value;
      try {
        const t=take={s,id:started,ctx,listener,track,at:Math.max(0,api.timePosition||0),
          speed:+el('speed').value,shift:app.band.shift,linear:true,loop:el('loop').checked,
          title:s.song.title,name:el('jam-track').selectedOptions[0]?.textContent||'我的轨道',
          ref:app.teamRef(),links:new Map(),mix:writer(ctx,true),seconds:0,last:performance.now()};
        if(!listener)t.solo=writer(ctx);
        status.hidden=false;
      } catch {
        finish();finished=started;app.message('当前设备无法录音，请使用支持 MediaRecorder 的浏览器。');
      }
    }
    tick();
  }
  function stopSource(c) {
    if(!c.node)return;
    c.node.stop();c.node.disconnect();c.gain.disconnect();c.node=c.dest=null;
    if(app.band?.replaying?.delete(c.track) && api===app.api){app.applyMix([c.track]);app.syncMix();}
  }
  function playback(s) {
    const {band}=app,ctx=api.player.output.context;
    const live=new Set();
    for(const c of clips.values()) {
      const offset=(api.timePosition-c.at)/1000;
      if(!c.buffer || !playing(s) || started!==s.jam.id || api.playerState!==1 || s.counting ||
         c.speed!==+el('speed').value || c.shift!==band.shift || offset<-.06 || offset>=c.buffer.duration) {
        stopSource(c);continue;
      }
      if(c.node && Math.abs(ctx.currentTime-c.origin-offset)>.22)stopSource(c);
      if(!c.node){
        const source=c.node=ctx.createBufferSource();
        source.buffer=c.buffer;
        const gain=c.gain=ctx.createGain();
        source.connect(gain);gain.connect(ctx.destination);
        band.replaying??=new Set();band.replaying.add(c.track);
        app.applyMix([c.track]);app.syncMix();
        c.origin=startAt(source,ctx,offset);
      }
      if(take && c.dest!==take.mix.dest){c.gain.connect(take.mix.dest);c.dest=take.mix.dest;}
      const mute=band.mix[c.track]==='mute' || (band.mix.includes('solo')&&band.mix[c.track]!=='solo');
      c.gain.gain.value=mute?0:band.volumes[c.track]/100;
      for(const m of s.members) if(m.joined && m.track===c.track) live.add(m.voice);
    }
    audio.replaceInputs(live);
  }
  function tick(){
    if(!api || api!==app.api)return;
    const s=current();
    if(clips.size && s)playback(s);
    if(take) {
      try{capture(take);}catch{finish();app.message('录制中断，已保留当前片段。');}
    }
  }
  function showClips(s,items){
    const allowed=!!(s.jam?.joined&&s.jam.replay);
    const key=JSON.stringify([allowed,items]);
    if(signature===key)return;
    signature=key;
    drawRecordings(items.map(c=>({...c,locked:!c.ref&&!c.mine&&!allowed})),async c=>{
      if(c.ref){await hubRequest('stem-delete',{...c.ref,clip:c.id});await refreshStems();}
      else await request('discard',s,{track:c.track,id:c.id});
    },c=>app.openTake(c,()=>c.ref?hubRequest('stem-audio',{...c.ref,clip:c.id}):request('clip',s,{track:c.track,id:c.id})));
  }
  function update(s,packet){
    if(!api || app.api!==api)return;
    if(take && (!playing(s) || take.id!==s.jam.id))finish();
    if(!take){
      const armed=s.jam?.joined && s.jam.record && s.jam.id!==finished;
      status.hidden=!armed;
      if(armed)status.textContent=s.jam.listening?'待录制 · 旁听':audio.inputs().stream?.active?'待录制 · 已开麦':'待录制 · 点此开麦';
    }
    if(!playing(s)) started=null;
    if(Date.now()>nextRead){nextRead=Date.now()+5000;refreshStems();}
    const tracks=api.score.tracks;
    const items=[...s.clips,...shared].filter(c=>tracks[c.track]);
    s.hasTakes=items.length>0;
    showClips(s,items);
    const wanted=s.jam?.joined&&s.jam.replay?
      playableTakes(s.clips,shared,Number(el('speed').value),app.band.shift).filter(c=>tracks[c.track]):[];
    for(const [id,c] of clips) if(!wanted.some(x=>x.id===id)){stopSource(c);clips.delete(id);}
    if(!clips.size)audio.replaceInputs(new Set());
    for(const meta of wanted){
      const previous=clips.get(meta.id);
      if(previous&&(!previous.retry||previous.retry>Date.now()))continue;
      const c={...meta,attempt:(previous?.attempt||0)+1};
      clips.set(c.id,c);
      const ctx=api.player.output.context;
      const file=c.ref?hubRequest('stem-audio',{...c.ref,clip:c.id}):request('clip',s,{id:c.id,track:c.track});
      file.then(blob=>blob.arrayBuffer()).then(bytes=>ctx.decodeAudioData(bytes))
        .then(buf=>{if(clips.get(c.id)===c)c.buffer=buf;}).catch(()=>{
          if(clips.get(c.id)!==c)return;
          if(c.attempt<3)c.retry=Date.now()+2000*c.attempt;
          else app.message('录音加载失败，保留原混音。');
        });
    }
    if(playing(s) && packet.state?.playing && !packet.start && started!==s.jam.id && api.playerState===1)begin(s);
  }
  function reset(){
    finish();
    status.hidden=true;
    for(const row of el('parts').querySelectorAll('.recorded:not(.local)'))row.remove();
    for(const c of clips.values())stopSource(c);
    clips.clear();audio.replaceInputs(new Set());
    for(const off of unsub)off();
    shared=[];nextRead=0;loading=false;
    clearInterval(timer);api=signature=finished=started=null;unsub=[];
  }
  function bind(instance,onNaturalEnd) {
    api=instance;
    unsub.push(api.playerFinished.on(()=>{
      if(api.isLooping)return;
      const leader=current()?.jam?.leader && current()?.jam?.record;
      finish();
      if(leader)onNaturalEnd();
    }));
    timer=setInterval(()=>{if(take||clips.size)tick();},45);
  }
  return {reset,bind,update,begin};
}
