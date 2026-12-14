import {recordingExtension,startAt} from './take-utils.js';
import {drums,countPlan,cueText} from './timing.js';
import {renderTake,volume} from './render-take.js';
import {hubRequest,drawRecordings} from './hub.js';
const el=id=>document.getElementById(id);
const release=s=>s?.getTracks().forEach(t=>t.stop());
const ext=b=>b.type.includes('mp4')?'m4a':b.type.includes('ogg')?'ogg':'webm';
async function storage(action){
  const db=await new Promise((resolve,reject)=>{
    const r=indexedDB.open('riffroom-takes',1);
    r.onupgradeneeded=()=>r.result.createObjectStore('takes',{keyPath:['scope','track']});
    r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
  });
  try{return await new Promise((resolve,reject)=>{
    const tx=db.transaction('takes','readwrite');
    const result=action(tx.objectStore('takes'));
    tx.oncomplete=()=>resolve(result.result);tx.onabort=()=>reject(tx.error);
  });}finally{db.close();}
}
export function overdub(app,audio,current,request){
  const key=el('punch'),label=key.querySelector('span'),dialog=el('take-box'),hint=el('take-hint'),player=el('take-audio');
  let take,scope,api,local=[],timer,off=[],url,epoch=0,loading=0,reading=false,writing=false;
  function clearUrl(){
    player.pause();player.removeAttribute('src');
    if(url)URL.revokeObjectURL(url);
    url=null;
  }
  dialog.onclose=()=>{
    if(dialog.open)return;
    clearUrl();
    for(const id of ['take-raw','take-mix','take-share','take-team'])el(id).onclick=null;
  };
  function open(c,fetchBlob){
    const id=++loading,ref=app.teamRef(),session=current(),owner=app.api;
    const title=app.current.title+' · '+(owner.score.tracks[c.track].name||'轨道 '+(c.track+1));
    const raw=el('take-raw'),mix=el('take-mix'),share=el('take-share'),team=el('take-team');
    el('take-title').textContent=title;
    clearUrl();
    hint.textContent='读取录音…';
    share.hidden=!session||!c.local;team.hidden=!ref||!c.local;
    for(const b of [raw,mix,share,team])b.disabled=true;
    dialog.showModal();
    const guard=()=>id===loading&&owner===app.api&&dialog.open;
    const action=(b,fn)=>b.onclick=async()=>{
      b.disabled=true;
      try{await fn();}catch(e){if(guard())hint.textContent=e.message;}
      finally{if(guard())b.disabled=false;}
    };
    Promise.resolve().then(fetchBlob).then(async blob=>{
      const extension=await recordingExtension(blob);
      if(!guard())return;
      player.src=url=URL.createObjectURL(blob);
      hint.textContent=(c.local?'仅存本机 · ':'')+c.speed+'× · 变调 '+c.shift+' · 从 '+(c.at/1000).toFixed(1)+' 秒开始。混音使用当前编排、音量和 M / S，录音替代本轨伴奏，同时混入已开启回放且同速同调的其他本机录音。';
      for(const b of [raw,mix,share,team])b.disabled=false;
      if(blob.size>16*1024*1024){
        share.disabled=team.disabled=true;
        hint.textContent+=' 单轨超过 16 MB，仅可在本机保存，无法上传分享。';
      }
      action(raw,()=>app.saveFile(blob,title+' · 原声.'+extension));
      action(mix,async()=>{
        hint.textContent='正在渲染整曲…';
        const result=await renderTake(owner,app.band,c,blob,p=>{
          if(!guard())throw Error('已取消');
          hint.textContent='渲染整曲 · '+p+'%';
        },local);
        if(guard()){app.saveFile(result,title+' · 混音.wav');hint.textContent='已生成立体声 WAV';}
      });
      action(share,async()=>{
        if(current()!==session||!confirm('将这段原声共享给当前房间的合练成员？离房后清除，合练时按速度和调性自动匹配。'))return;
        await request('retain',session,blob,{practice:true,revision:session.revision,track:c.track,at:c.at,speed:c.speed,shift:c.shift});
        if(guard())hint.textContent='已共享到房间';
      });
      action(team,async()=>{
        if(!confirm('保存到乐队空间，替换该轨上你之前的录音？所有队员都能收听和下载。'))return;
        await hubRequest('stem',blob,{...ref,track:c.track,at:c.at,speed:c.speed,shift:c.shift});
        if(guard()){hint.textContent='已保存到乐队空间';if(!current())app.restoreClips();}
      });
    }).catch(e=>{if(guard())hint.textContent=e.message;});
  }
  function silence(c){
    if(!c.node)return;
    c.node.stop();c.node.disconnect();c.gain.disconnect();c.node=null;
    if(app.band?.replaying?.delete(c.track)&&app.api===api)app.applyMix([c.track]);
  }
  function draw(){
    drawRecordings(local,async c=>{
      const owner=api;
      await storage(db=>db.delete([c.scope,c.track]));
      if(owner!==api)return;
      silence(c);local=local.filter(x=>x!==c);draw();
    },c=>open(c,()=>c.blob),true);
  }
  function preload(c,ctx){
    c.decoding??=c.blob.arrayBuffer().then(b=>ctx.decodeAudioData(b)).then(b=>c.buffer=b)
      .catch(()=>{c.failed=true;app.message('录音无法解码，请保存原声');});
    return c.decoding;
  }
  function monitor(){
    const s=current();
    if(!api||app.api!==api)return;
    const band=app.band;
    key.disabled=!api.isReadyForPlayback||!!s?.jam?.joined||reading||writing;
    if(take&&s?.jam?.joined)stop(true);
    for(const c of local){
      const offset=(api.timePosition-c.at)/1000;
      if(!c.enabled||s?.jam?.joined||take?.track===c.track||api.playerState!==1||
          c.shift!==band.shift||Math.abs(c.speed-api.playbackSpeed)>.001||offset<-.04||c.failed){
        silence(c);continue;
      }
      const ctx=api.player.output.context;
      if(!ctx)continue;
      if(!c.buffer){
        preload(c,ctx);
        continue;
      }
      if(offset>=c.buffer.duration){silence(c);continue;}
      if(c.node&&Math.abs(ctx.currentTime-c.origin-offset)>.14)silence(c);
      if(!c.node){
        c.node=ctx.createBufferSource();c.node.buffer=c.buffer;
        c.gain=ctx.createGain();c.node.connect(c.gain).connect(ctx.destination);
        band.replaying??=new Set();band.replaying.add(c.track);app.applyMix([c.track]);
        c.origin=startAt(c.node,ctx,offset);
      }
      c.gain.gain.value=volume(c.track,band.mix,band.volumes);
    }
  }
  function stop(pause=true){
    const t=take;if(!t)return;
    take=null;
    clearTimeout(t.alarm);clearInterval(t.clock);t.cancel?.();
    if(t.rec?.state==='recording'){
      t.duration=performance.now()-t.start;
      writing=true;key.disabled=true;t.rec.stop();
    }
    release(t.stream);
    if(t.api===app.api){
      if(pause&&api.playerState===1)api.pause();
      t.api.countInVolume=t.count;t.api.isLooping=t.loop;
      delete app.band.punch;app.applyMix([t.track]);
    }
    key.setAttribute('aria-pressed','false');label.textContent='录制';key.title='录制当前轨道 · 按小节预备';
    el('reader').removeAttribute('data-punch');
    for(const c of t.locks)c.inert=false;
  }
  async function save(t,blob){
    if(!blob.size||(t.duration??performance.now()-t.start)<200)return app.message('录音太短，已保留原记录');
    const c={scope:t.scope,track:t.track,at:t.at,speed:t.speed,shift:t.shift,blob,local:true,
      id:crypto.randomUUID(),mine:true,owner:'本机',enabled:true};
    try{await storage(db=>db.put(c));}
    catch{app.saveFile(blob,t.title+' · 原声.'+ext(blob));return app.message('本机空间不足，已改为下载原声');}
    if(api!==t.api)return;
    const old=local.find(x=>x.track===t.track);if(old)silence(old);
    local=local.filter(x=>x.track!==t.track);local.push(c);draw();
    if(blob.size<=4*1024*1024&&api.player.output.context)preload(c,api.player.output.context);
    app.message('已记录到 '+t.name+'，点击 Recorded 旁的保存可导出');
  }
  function start(t){
    if(t!==take)return;
    try{
      const chunks=[],rec=t.rec=new MediaRecorder(t.stream,{audioBitsPerSecond:128000});
      rec.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
      rec.onstop=async()=>{
        if(t===take)stop();
        try{
          if(!t.failed)await save(t,new Blob(chunks,{type:rec.mimeType||chunks[0]?.type||'audio/webm'}));
        }finally{
          if(api===t.api){writing=false;monitor();}
        }
      };
      rec.onerror=()=>{t.failed=true;stop();app.message('录制中断，请检查输入设备');};
      t.at=Math.max(0,api.timePosition||0);t.start=performance.now();
      rec.start(1000);
      api.play();
      clearInterval(t.clock);label.textContent='停止';
      t.clock=setInterval(()=>{
        const sec=Math.floor((performance.now()-t.start)/1000);
        label.textContent=Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0');
        if(api.playerState!==1&&sec>=1){t.failed=api.timePosition===t.at;stop();}
      },250);
    }catch{t.failed=true;stop();app.message('录音启动失败，请检查设备和浏览器权限');}
  }
  key.onclick=async()=>{
    if(take)return stop();
    if(!api?.isReadyForPlayback||reading||writing||current()?.jam?.joined)return;
    const track=+el('track').value;
    if(track<0)return app.message('请先在乐队编排中选择要录制的轨道');
    if(local.some(c=>c.track===track)&&!confirm('录制成功后将替换这条本机录音，继续吗？'))return;
    if(!window.MediaRecorder||!navigator.mediaDevices?.getUserMedia)return app.message('请使用支持录音的浏览器，通过 HTTPS 或本机地址打开');
    app.cancelPrecount();api.pause();
    const t=take={track,api,scope,count:api.countInVolume,loop:api.isLooping,speed:+el('speed').value,
      shift:app.band.shift,name:api.score.tracks[track].name,title:app.current.title,locks:[]};
    for(const id of ['seek','speed','track','practice-options','practice-tools','structure','parts','reset-parts','all-parts','paper','v-setup','reader-settings','settings','annotation-options','key-points','chord-legend','count-in']){
      const c=el(id);if(c&&!c.inert){c.inert=true;t.locks.push(c);}
    }
    el('reader').dataset.punch='1';key.setAttribute('aria-pressed','true');
    label.textContent='授权';key.title='停止录音 · '+t.name;
    try{
      api.player.output.activate();
      const ctx=api.player.output.context;
      await ctx.resume();
      if(take!==t)return;
      const shared=audio.inputs().stream;
      const deviceId=el('live-input').value;
      const stream=shared?.active?shared.clone():await navigator.mediaDevices.getUserMedia({audio:{
        ...(deviceId?{deviceId:{exact:deviceId}}:{}),autoGainControl:false,echoCancellation:false,noiseSuppression:false}});
      if(take!==t)return release(stream);
      t.stream=stream;
      if(!stream.active)throw Error();
      api.countInVolume=0;api.isLooping=false;
      if(api.playbackRange)api.tickPosition=api.playbackRange.startTick;
      app.band.punch=track;monitor();app.applyMix([track]);app.startFollowing();
      const plan=countPlan(api,api.playbackRange?.startTick??api.tickPosition,t.speed);
      const wait=plan.beats*plan.step+90,end=performance.now()+wait;
      t.cancel=drums(ctx,wait,plan);
      const count=()=>label.textContent=cueText(plan,end-performance.now()).split(' ')[0];
      count();t.clock=setInterval(count,50);
      t.alarm=setTimeout(()=>{t.cancel?.(true);t.cancel=null;start(t);},wait);
    }catch(e){if(t===take){stop();app.message(e.name==='NotAllowedError'?'未获得麦克风权限，已取消录制':'无法开启录音，请检查输入设备');}}
  };
  function reset(){
    stop();epoch++;clearInterval(timer);
    for(const fn of off)fn();off=[];
    for(const c of local)silence(c);
    local=[];api=null;dialog.close();clearUrl();key.disabled=true;
  }
  async function bind(instance){
    reset();api=instance;reading=true;writing=false;
    const stamp=epoch;
    scope=(app.account()||'guest')+':'+app.band.context.sha256;
    off=[api.playerReady.on(monitor),api.playerFinished.on(()=>stop(false)),api.playerStateChanged.on(e=>{
      if(e.state!==1&&take?.rec&&performance.now()-take.start>100)stop(false);
      monitor();
    })];
    timer=setInterval(()=>{if(api.playerState===1&&local.length)monitor();},45);
    try{
      const rows=await storage(db=>db.getAll(IDBKeyRange.bound([scope,0],[scope,4096])));
      if(epoch!==stamp)return;
      local=rows;draw();reading=false;monitor();
      // Pre-decode short takes, limiting memory use before playback.
      for(const c of rows.slice(0,2)){
        const ctx=api.player?.output?.context;
        if(!ctx||stamp!==epoch||c.decoding||c.blob.size>4*1024*1024)break;
        await preload(c,ctx);
      }
    }catch{
      if(epoch===stamp){reading=false;monitor();app.message('本机录音库不可用');}
    }
  }
  function matching(track){
    return local.find(c=>c.track===track&&c.speed===+el('speed').value&&c.shift===app.band.shift&&c.enabled);
  }
  async function shareMatching(track){
    const s=current(),clip=matching(track);
    if(!s||!clip)throw Error('录音或曲谱已变化，请重新发起邀请');
    if(clip.blob.size>16*1024*1024)throw Error('单轨超过 16 MB，无法共享，请取消共享本机录音');
    await request('retain',s,clip.blob,{practice:true,revision:s.revision,track,at:clip.at,speed:clip.speed,shift:clip.shift});
  }
  return {bind,reset,open,stop,matching,shareMatching,monitor,get active(){return !!take;}};
}
