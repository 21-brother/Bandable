import {localScoreFilter} from '../search-text.mjs';
import {rehearsalStatus,rehearsalPlan} from './jam-status.js';
import {apiFetch,lanEntry} from './api.js';
import {overdub} from './overdub.js';
import {createRecorder} from './recorder.js';
import {updateClock,drums,setupTiming,countPlan,cueText} from './timing.js';
import {createCheck} from './room-check.js';
import {createLiveAudio} from './live.js';
const el=id=>document.getElementById(id);
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const delay=250;
const codeFromHash=()=>/^#room=([A-Z2-9]{8})$/i.exec(location.hash)?.[1].toUpperCase();

async function request(path,session,body={},meta) {
  const headers={'X-Riffroom':'1'};
  if(session) headers.Authorization='Bearer '+session.key;
  if(meta) headers['X-Score']=encodeURIComponent(JSON.stringify(meta));
  const url='/rooms/'+(session?session.id+'/':'')+path;
  const result=await apiFetch(url,{method:'POST',headers,body:meta?body:JSON.stringify(body),
    keepalive:path==='leave',signal:AbortSignal.timeout(['publish','score','retain','clip','stage','extra'].includes(path)?20000:5000)});
  if(!result.ok) {
    const err=await result.json().catch(()=>({}));
    throw Object.assign(new Error(err.error||'排练服务暂不可用'),{status:result.status});
  }
  return ['score','clip'].includes(path)?result.blob():result.json();
}

function sample(app) {
  const {api,band}=app;
  return {time:api.timePosition,tick:api.tickPosition,speed:Number(el('speed').value),
    playing:api.playerState===1,shift:band.shift,
    ...(el('loop').checked&&band.exactLoop?{loopTicks:[Math.round(band.exactLoop.startTick),Math.round(band.exactLoop.endTick)]}:{}),
    loop:el('loop').checked?[+el('loop-from').value,+el('loop-to').value]:null};
}
function setLoop(loop,app,ticks) {
  el('loop-from').value=loop?.[0]??1;
  el('loop-to').value=loop?.[1]??el('loop-to').max;
  el('loop').checked=!!loop;
  app.applyLoop(ticks&&ticks[1]<=app.api.tickCache.masterBars.at(-1).end?{startTick:ticks[0],endTick:ticks[1]}:null);
}

export function createRehearsal(app) {
  const box=el('room-box'),form=el('room-form'),lobby=el('room-lobby'),bar=el('session-bar');
  let session=null,joining=false,loading=false,songs=[],network;
  let preferredGroup=null,enabled=true,staffOnly=false,invitePending=!!codeFromHash();
  function setEnabled(on,restricted=false){
    staffOnly=restricted;
    el('rooms').title=staffOnly?'排练室仅向管理员开放':'乐队排练室';
    enabled=on;
    el('rooms').hidden=!on;
    if(on){
      if(invitePending&&codeFromHash()&&!session&&!box.open){
        invitePending=false;
        open();
      }
      return;
    }
    network=null;
    const active=!!session||box.open;
    if(session)leave(false);
    box.close();
    if(active)app.message('排练室暂未开放');
  }
  const audio=createLiveAudio({
    route:()=>session?.route,
    send:payload=>request('signal',session,payload),
    changed:()=>{if(session && !session.busy) schedule(session,0);}
  });
  const punch=overdub(app,audio,()=>session,request);
  app.openTake=punch.open;
  const tape=createRecorder(app,audio,request,()=>session);
  const check=createCheck(request,()=>session);
  const timing=setupTiming(app,()=>session,audio,check);
  const error=text=>el('room-error').textContent=text;
  const controls=['stop','play','speed','seek','practice-options','practice-tools','repeat-section','loop-selection','whole-song','review-open','review-inspect','section-strip','key-points','chord-legend'];
  const linked=s=>!!(s?.jam?.joined && s.jam.started);
  const picker=el('jam-picker');
  function trackHint(){
    const field=el('accept-track');
    const taken=rehearsalStatus(session.members).tracks;
    for(const option of field.options){
      if(option.value==='')continue;
      const names=taken.get(+option.value);
      const label=(+option.value+1)+' · '+trackName(+option.value)+(names?' · '+names.join('、'):'');
      if(option.textContent!==label)option.textContent=label;
    }
    const same=field.value!==''&&taken.get(+field.value);
    const hint=el('track-hint');
    hint.classList.toggle('conflict',!!same);
    hint.textContent=same?same.join('、')+' 也在演奏这轨。可以同奏，或换一条空轨。':'已选轨道旁会显示演奏者姓名。';
  }
  const pickerList=el('picker-members');
  const trackName=index=>el('track').options[index]?.textContent || '轨道 '+(index+1);
  function currentTrack() {
    const current=Number(el('track').value);
    return current>=0?current:app.band.lastTrack??0;
  }
  function prepareRole(select) {
    const parts=[...el('track').options].filter(o=>+o.value>=0);
    select.replaceChildren(...parts.map(o=>new Option((+o.value+1)+' · '+o.textContent,o.value)));
    select.value=String(currentTrack());
    if(select===el('accept-track')) {
      if(el('track').value==='-1') {
        select.prepend(new Option('请选择演奏轨道',''));
        select.value='';
      }
      select.onchange=()=>{el('jam-accept').disabled=!select.value;trackHint();};
      select.onchange();
    }
  }
  function updatePicker(s) {
    if(!picker.open) return;
    if(s.jam || s.loading || s.publishing || !s.revision) {picker.close();return;}
    const others=s.members.filter(m=>!m.self);
    const signature=JSON.stringify(others.map(m=>[m.uid,m.stale,m.part,m.host,m.loaded,m.mic]));
    if(signature!==s.pickerKey) {
      const checked=new Set([...pickerList.querySelectorAll(':checked')].map(n=>n.value));
      s.pickerKey=signature;
      pickerList.replaceChildren(...others.map(m=>{
        const label=document.createElement('label'),check=document.createElement('input');
        check.type='checkbox';
        check.value=m.uid;
        check.disabled=m.stale;
        check.checked=!m.stale && checked.has(m.uid);
        const name=document.createElement('b'),part=document.createElement('small');
        name.textContent=m.name+(m.host?' · 房主':'');
        part.textContent=m.stale?'重连中':!m.loaded?'加载中':(m.part||'选择声部中')+(m.mic?' · 开麦':'');
        label.append(check,name,part);
        return label;
      }));
    }
    const selected=pickerList.querySelectorAll(':checked').length;
    const available=pickerList.querySelectorAll(':enabled').length;
    el('picker-count').textContent=others.length?'选择队友 · 已选 '+selected+' 人':'请先邀请队友进入房间';
    el('picker-all').hidden=!available;
    el('picker-all').textContent=selected===available?'取消全选':'全选';
    el('picker-send').disabled=!!(s.offline || !selected || s.command || s.pending);
    el('picker-repeat').hidden=!others.some(m=>!m.stale&&s.targets?.includes(m.uid));
    el('picker-song').textContent=rehearsalPlan(s.song.title,sample(app));
    el('picker-role').textContent=(currentTrack()+1)+' · '+trackName(currentTrack());
  }
  function openInvite() {
    if(!session || session.jam) return;
    session.pickerKey=null;
    el('record-enable').checked=false;
    el('record-enable').disabled=!window.MediaRecorder;
    el('record-tip').hidden=!!window.MediaRecorder;
    if(!window.MediaRecorder) el('record-tip').textContent='当前浏览器不支持录音';
    const match=punch.matching(currentTrack());
    el('local-to-room').hidden=!match;
    el('share-matching').checked=false;
    el('matching-hint').hidden=!match;
    el('matching-hint').textContent=match?'找到同谱、同速、同调的本机录音。勾选后合练成员可播放与保存，离开房间后清除。':'';
    el('replay-row').hidden=!session.hasTakes&&!match;
    el('replay-enable').checked=true;
    pickerList.replaceChildren();
    picker.showModal();
    updatePicker(session);
  }
  el('record-enable').onchange=()=>{el('record-tip').hidden=!el('record-enable').checked;};
  el('picker-all').onclick=()=>{
    const choices=[...pickerList.querySelectorAll(':enabled')];
    const all=choices.some(n=>!n.checked);
    for(const choice of choices) choice.checked=all;
    updatePicker(session);
  };
  el('picker-repeat').onclick=()=>{
    for(const input of pickerList.querySelectorAll(':enabled'))input.checked=session.targets.includes(input.value);
    updatePicker(session);
  };
  pickerList.onchange=()=>updatePicker(session);
  el('picker-close').onclick=el('picker-cancel').onclick=()=>picker.close();
  let sharing=false;
  el('picker-send').onclick=async()=>{
    if(sharing||!session)return;
    const original=session;
    if(el('share-matching').checked&&!el('local-to-room').hidden){
      sharing=true;
      try{
        el('matching-hint').textContent='正在共享录音…';
        await punch.shareMatching(currentTrack());
        if(session!==original||!picker.open)return;
        el('replay-enable').checked=true;
        el('share-matching').checked=false;
        el('matching-hint').textContent='已共享';
      }catch(e){el('matching-hint').textContent=e.message;return;}
      finally{sharing=false;}
    }
    session.targets=[...pickerList.querySelectorAll(':checked')].map(n=>n.value);
    issue('invite');
  };
  el('jam-track').onchange=()=>{
    if(session && !session.busy) schedule(session,0);
  };
  function syncAccompaniment(s) {
    el('jam-monitor').hidden=!s.jam?.joined;
    el('jam-track').parentElement.hidden=!!s.jam?.listening;
    el('listening-label').hidden=!s.jam?.listening;
    el('jam-track').disabled=!!(s.jam?.record && linked(s));
    app.setPerformers(s.jam?.joined && !s.offline?
      s.members.filter(m=>m.joined && !m.listening && !m.stale && Number.isInteger(m.track)):[],linked(s)&&el('auto-mute').checked);
  }
  el('auto-mute').onchange=()=>{if(session) syncAccompaniment(session);};
  function tab(join) {
    joining=join;
    el('room-create').setAttribute('aria-pressed',!join);
    el('room-join').setAttribute('aria-pressed',join);
    el('route-row').hidden=join;
    el('enter-code').hidden=!join;
    el('room-code').required=join;
    el('room-submit').textContent=join?'加入排练':'创建房间';
    el('room-help').textContent=join?'加入后可查看成员和延迟。房主选谱后，所有人会自动打开同一份谱。':
      '先创建房间，邀请队友。进入房间后可随时选谱和换谱。';
    error('');
  }
  async function info() {
    if(!network){
      try{
        network=await request('info',null,staffOnly?await app.roomPass():{});
      }catch(e){
        // The public switch may have changed since the last home refresh.
        if(staffOnly||!app.account()||e.status!==403||e.message!=='排练室暂未开放')throw e;
        network=await request('info',null,await app.roomPass());
      }
    }
    el('room-network').textContent=network.publicOrigin?(lanEntry?'内网线路':'公网线路')+' · 音频通过 WebRTC 传输。':network.lan?'伴奏由各设备本地播放。跨设备开麦需使用受信任的 HTTPS 页面。':
      '本机模式 · 可用另一个标签页试练。跨设备音频合奏请使用 HTTPS，详见排练室使用说明。';
    const relay=el('room-route').options[1];
    relay.disabled=!network.relay;
    relay.textContent=network.relay?'服务器中继 · TURN':'服务器中继 · 未配置 TURN';
    return network;
  }
  function open() {
    if(!enabled)return app.message('排练室暂未开放');
    if(loading) return;
    error('');
    form.hidden=!!session;
    lobby.hidden=!session;
    if(!session) {
      const field=el('room-name');
      field.readOnly=!!app.account();
      field.maxLength=field.readOnly?31:20;
      field.value=field.readOnly?app.nickname():app.nickname().slice(0,20);
      field.title=field.readOnly?'使用你的公开昵称，可在个人主页修改':'访客名称会带有访客标识';
      const code=codeFromHash();
      el('room-code').value=code||'';
      tab(!!code);
    }
    if(session) audio.open();
    if(session?.host) fillSongs();
    if(!box.open) box.showModal();
    info().catch(e=>{
      if(e.status===403&&e.message==='排练室暂未开放')return setEnabled(false);
      error(e.message||'无法连接排练服务');
    });
  }
  el('rooms').onclick=el('room-banner').onclick=el('room-details').onclick=open;
  el('room-change').onclick=()=>{open();el('room-song').focus();};
  el('room-create').onclick=()=>tab(false);
  el('room-join').onclick=()=>tab(true);
  el('room-close').onclick=()=>box.close();
  el('room-return').onclick=()=>{
    if(session?.revision && app.api) {
      el('library').hidden=true;
      el('reader').hidden=false;
    }
    box.close();
  };
  box.oncancel=e=>{if(loading)e.preventDefault();};
  el('copy-invite').onclick=async()=>{
    const field=el('invite-link');
    try {await navigator.clipboard.writeText(field.value);}
    catch {
      field.select();
      if(!document.execCommand('copy')) return error('已选中邀请链接，请手动复制。');
    }
    el('copy-invite').lastChild.textContent='已复制';
    setTimeout(()=>el('copy-invite').lastChild.textContent='复制邀请链接',1800);
  };
  let songTimer,searchId=0;
  async function findSongs(offset=0){
    const s=session,n=++searchId,q=el('room-query').value.trim().toLowerCase();
    if(!s?.host)return;
    const result=await app.searchChoices(q,offset).catch(e=>({items:[],total:0,error:e.message}));
    if(s!==session||n!==searchId)return;
    if(result.error)app.message(result.error);
    s.matches=result.items;s.term=q;s.offset=offset;
    el('room-prev').disabled=offset===0;
    el('room-more').disabled=offset+24>=result.total;
    el('room-page').textContent=(offset/24+1)+' / '+Math.max(1,Math.ceil(result.total/24));
    fillSongs();
  }
  el('room-query').oninput=()=>{
    session.picked=null;searchId++;clearTimeout(songTimer);songTimer=setTimeout(()=>findSongs(),200);
  };
  el('room-prev').onclick=()=>findSongs(Math.max(0,session.offset-24));
  el('room-more').onclick=()=>findSongs(session.offset+24);
  function fillSongs(selected,fromTop=false) {
    const list=el('room-song');
    const keep=selected??songs[Number(list.value)];
    const sets=el('room-set');
    const allSongs=[selected,session.previous,...(session.matches||[]),...app.choices()];
    const lookup=new Map(allSongs.filter(v=>v&&v.ext!=='pdf').map(song=>[song.id,song]));
    const playable=app.playlists().map(group=>({...group,songs:group.ids.map(id=>lookup.get(id)).filter(Boolean)})).filter(g=>g.songs.length);
    for(const g of app.teamGroups())playable.push({...g,ids:g.songs.map(x=>x.id)});
    const group=playable.find(g=>g.id===session.playlist && (!selected || g.ids.includes(selected.id)));
    session.playlist=group?.id??'';
    if(group?.fetch&&!session.waitingFor?.has(group.id)){
      const owner=session;
      (owner.waitingFor??=new Set()).add(group.id);
      group.fetch().catch(e=>{
        if(session===owner){if(owner.playlist===group.id)owner.playlist='';app.message(e.message);}
      }).finally(()=>{
        owner.waitingFor.delete(group.id);
        if(session===owner)fillSongs();
      });
    }
    el('room-sets').hidden=!playable.length;
    sets.replaceChildren(new Option('全部可播放曲谱',''),...playable.map(g=>new Option(g.name+' · '+(g.count??g.songs.length)+' 首',g.id)));
    sets.value=session.playlist;
    el('room-search').hidden=!!group;
    const q=session.term||'';
    const local=session.offset?[]:app.personal().filter(localScoreFilter(q));
    const visible=[selected,session.picked,...(session.matches||[]),...local];
    if(!q&&!session.offset)visible.unshift(session.previous);
    songs=group?.songs??[...new Map(visible.filter(x=>x&&x.ext!=='pdf').map(x=>[x.id,x])).values()];
    el('next-song').hidden=!group || songs.length<2;
    list.replaceChildren(...songs.map((song,i)=>new Option((group?(i+1)+'. ':'')+song.title+(song.id===app.current?.id?' · 当前曲谱':''),i)));
    const index=songs.findIndex(song=>song.id===keep?.id);
    if(!fromTop && index>=0) list.selectedIndex=index;
  }
  el('room-set').onchange=()=>{
    session.picked=null;session.playlist=el('room-set').value;
    fillSongs(null,true);
  };
  el('next-song').onclick=()=>{
    const list=el('room-song');
    list.selectedIndex=(list.selectedIndex+1)%songs.length;
    list.focus();
  };
  function select(song) {
    if(!session.host) return open();
    if(song.ext==='pdf') return app.message('排练室需要可播放的曲谱，PDF 仅支持单人阅读。');
    open();
    session.picked=song;fillSongs(song);
    el('room-share').focus();
  }
  function browse() {
    const s=session;
    if(!s?.host) return open();
    if(s.loading || s.publishing) return;
    if(s.counting || app.api?.playerState===1) toggle();
    box.close();
    el('reader').hidden=true;
    el('library').hidden=false;
    window.scrollTo(0,0);
  }
  el('room-browse').onclick=browse;
  el('room-local').onclick=()=>el('pick').click();
  document.querySelector('.brand').addEventListener('click',e=>{
    if(session) {e.preventDefault();browse();}
  });
  function drawResponses(s) {
    const panel=el('jam-responses');
    const warning=el('jam-warning');
    warning.hidden=true;
    panel.hidden=!s.jam?.leader;
    if(panel.hidden) {s.responses=null;return;}
    const {doubles,pending,away}=rehearsalStatus(s.members);
    panel.querySelector('strong').textContent=!s.jam.started&&pending?'待回应 '+pending+' 人':'邀请回应';
    const notes=doubles.map(([track,names])=>trackName(track)+' 同轨 · '+names.join('、'));
    if(away)notes.push(away+' 人正在重连');
    warning.textContent=notes.join('　');
    warning.hidden=!notes.length;
    const rows=s.members.filter(m=>m.invited).map(m=>[
      m.name,m.stale?'重连中':m.left?'已退出':m.declined?'已拒绝':m.listening?'旁听':
        m.joined?'已加入 · '+(m.track+1)+' '+trackName(m.track):s.jam.started?'未回应':'待回应',
      m.stale?'':m.listening?'listening':m.joined?'playing':m.declined?'declined':''
    ]);
    const signature=JSON.stringify(rows);
    if(s.responses===signature) return;
    s.responses=signature;
    const list=el('response-list');
    list.replaceChildren(...rows.map(([name,answer,kind])=>{
      const chip=document.createElement('span'),status=document.createElement('b');
      chip.className=kind;
      status.textContent=answer;
      chip.append(name,status);
      return chip;
    }));
    if(!rows.length) list.textContent='受邀队友已离开房间';
  }
  function drawMembers(s) {
    const roster=JSON.stringify([s.jam?.started,s.members,s.direct]);
    if(roster===s.roster) return;
    s.roster=roster;
    // Keep range inputs mounted during polling, including while dragging.
    s.cards??=new Map();
    for(const [uid,card] of s.cards) if(!s.members.some(m=>m.uid===uid)) {
      card.li.remove();
      card.peer.remove();
      s.cards.delete(uid);
    }
    for(const m of s.members) {
      let card=s.cards.get(m.uid);
      if(!card) {
        const li=document.createElement('li'),peer=document.createElement('span');
        const name=document.createElement('b'),part=document.createElement('span'),
          status=document.createElement('small'),ping=document.createElement('em');
        li.append(name,part,status,ping);
        peer.append(document.createElement('b'),document.createElement('em'));
        el('roster').append(li);
        el('room-peers').append(peer);
        card={li,peer,name,part,status,ping};
        s.cards.set(m.uid,card);
      }
      const {li,peer,name,part,status,ping}=card;
      const strip=audio.strip(m.uid);
      if(strip && strip.row.parentNode!==li) {
        li.append(strip.row);
        peer.append(strip.compact);
      }
      status.className='';
      name.textContent=m.name+(m.self?'（我）':'')+(m.voice?(m.mic?' · 开麦':' · 收听'):'');
      name.title=name.textContent;
      part.textContent=m.stale?'重连中':!s.song?'等待选谱':!m.loaded?'加载中':m.part||'选择声部中';
      if(m.listening) part.textContent='不占轨道';
      status.textContent=m.leader?'发起人':m.listening?'旁听':m.joined?'已加入':m.declined?'已拒绝':
        m.left?'已退出':m.invited && !s.jam?.started?'待回应':s.song?'自由练习':'在线';
      if(m.host) name.textContent+=' · 房主';
      if(!m.stale && (m.joined||!s.song)) status.className='ready';
      const ms=m.latency;
      ping.textContent=ms==null?(m.stale?'离线':'测速中'):ms+' ms';
      ping.className='latency '+(ms==null?'unknown':ms<80?'good':ms<160?'fair':'poor');
      ping.title='设备到排练服务器的往返时间';
      peer.className=m.joined?'joined':'';
      peer.title=status.textContent;
      peer.children[0].textContent=(m.joined && !m.stale?'✓ ':'')+name.textContent;
      const direct=s.direct?.[m.uid];
      const route=s.route?.iceTransportPolicy==='relay'?'中继':'直连';
      peer.children[1].textContent=direct?route+' '+direct.text:ping.textContent;
      peer.children[1].className=direct?'latency '+(direct.tone||'unknown'):ping.className;
      peer.children[1].title=direct?'与该成员的'+route+'往返中位数':ping.title;
    }
    el('roster-title').textContent='排练成员 · '+s.members.length+' 人';
  }
  function redraw(s) {
    const count=s.members.length;
    const busy=s.loading || s.publishing;
    const title=s.song?.title;
    const desc=busy?'正在切换曲谱…':s.failed?'曲谱加载失败':title||(s.host?'选择排练曲谱':'等待房主选谱');
    el('room-title').textContent=desc;
    el('room-banner').querySelector('strong').textContent='排练室 · '+s.id;
    el('room-banner').querySelector('span').textContent=desc+' · '+count+' 人';
    el('room-return').textContent=s.revision && app.api?'回到谱面':'收起面板';
    el('room-share').textContent=s.song?'切换曲谱':'共享曲谱';
    el('room-retry').hidden=!s.failed;
    for(const id of ['room-share','room-local','room-browse','room-song','room-set','next-song']) el(id).disabled=!!busy;
    drawMembers(s);
    drawResponses(s);
    updatePicker(s);
    const jam=s.jam,leader=jam?.leader,joined=jam?.joined;
    const total=s.members.filter(m=>m.joined && !m.listening && !m.stale).length;
    const listeners=s.members.filter(m=>m.listening && !m.stale).length;
    const remain=s.counting?s.counting-Date.now():0;
    const playing=linked(s) && app.api?.playerState===1;
    const caption=s.offline?'正在重连…':busy?'加载中…':remain>0?cueText(s.cue,remain):
      leader?total+' 人演奏'+(listeners?' · '+listeners+' 人旁听':''):
      jam?.listening?'旁听 · '+jam.name:linked(s)?'跟随 '+jam.name:joined?'已加入 · 等待开始':
      jam?.invited && !jam.started && !jam.declined?jam.name+' 邀请合练':'自由练习';
    if(el('room-status').textContent!==caption) el('room-status').textContent=caption;
    const action=el('room-action'),exit=el('jam-exit');
    const locked=!!(busy || !s.revision || s.offline || s.pending || s.command);
    action.textContent=leader?(s.counting?'取消倒数':playing?'暂停合练':jam.started?'继续合练':'开始合练'):
      jam?.listening?'退出旁听':joined?'退出合练':!jam?'发起合练':jam.started?'合练中':'查看邀请';
    action.hidden=!!(jam && !joined && (!jam.invited || jam.started));
    action.disabled=locked;
    exit.hidden=!leader;
    exit.textContent=jam?.started?'结束':'取消邀请';
    exit.disabled=locked;
    bar.dataset.counting=!!s.counting;
    timing.refresh();
  }
  function cancelStart(s,started=false) {
    clearInterval(s.countdown);
    clearTimeout(s.alarm);
    s.cancelDrums?.(started);
    s.cancelDrums=null;
    s.counting=0;
  }
  function countdown(s,start,plan) {
    if(s.start===start) return;
    cancelStart(s);
    s.start=start;
    app.cancelPrecount();
    s.counting=start-s.offset-timing.advance();
    app.startFollowing();
    const wait=s.counting-Date.now();
    s.cue=plan??countPlan(app.api);
    s.cancelDrums=drums(app.api.player.output.context,wait,s.cue);
    s.countdown=setInterval(()=>redraw(s),100);
    s.alarm=setTimeout(()=>{
      if(session!==s || !s.jam?.joined || s.offline)return cancelStart(s);
      cancelStart(s,true);
      const api=app.api;
      if(api.playerState!==1) api.play();
      tape.begin(s);
      s.justStarted=Date.now();
      redraw(s);
    },Math.max(0,wait));
  }
  function setJam(s,jam) {
    const old=s.jam;
    const wasLinked=linked(s);
    if(jam?.joined&&punch.active)punch.stop();
    s.jam=jam;
    if(old?.joined!==jam?.joined)punch.monitor();
    if(!jam?.leader)el('jam-responses').hidden=el('jam-warning').hidden=true;
    if(!jam?.listening) audio.setListening(false);
    syncAccompaniment(s);
    if(wasLinked && (old.id!==jam?.id || !linked(s))) {
      cancelStart(s);
      s.start=0;
      s.justStarted=0;
      if(app.api?.playerState===1) app.api.pause();
      if(app.band?.resume) app.band.resume.play=false;
    }
    const invite=el('jam-invite');
    el('record-consent').hidden=!jam?.record;
    if(jam) picker.close();
    if(!jam?.invited || jam.joined || jam.started) invite.close();
    else if(!jam.declined && s.prompted!==jam.id) {
      timing.close();
      s.prompted=jam.id;
      el('jam-from').textContent=jam.name+' 邀你合练';
      prepareRole(el('accept-track'));
      invite.showModal();
    }
    if(invite.open){el('jam-song').textContent=rehearsalPlan(s.song.title,jam);trackHint();}
    if(old?.id===jam?.id && old?.joined===jam?.joined && wasLinked===linked(s)) return;
    s.loop=undefined;
    const joined=linked(s),following=joined && !jam.leader;
    if(following && !wasLinked) {
      if(app.api.playerState===1) app.api.pause();
      if(app.band.resume) app.band.resume.play=false;
    }
    el('reader').toggleAttribute('data-following',following);
    el('reader').toggleAttribute('data-ensemble',joined);
    if(joined)app.band?.picker?.cancel();
    for(const id of controls) el(id).inert=following;
    if(app.api) {
      app.api.settings.player.enablePlaybackRangeSelection=!joined;
      app.api.countInVolume=0;
    }
  }

  // The synth reports elapsed milliseconds at the selected playback speed.
  // Pauses and countdowns use MIDI ticks to avoid drift across tempo changes.
  function follow(s,packet) {
    const {state,start}=packet;
    const {api,band}=app;
    // The invitation shows the proposed range. Keep personal practice intact until start.
    if(!linked(s))return;
    if(!s.jam.leader) {
      if(band.shift!==state.shift) {
        app.shiftBy(state.shift);
        if(band.shift!==state.shift) throw new Error('本机无法应用发起人的变调');
      }
      if(band.resume || !api.isReadyForPlayback) return;
      if(+el('speed').value!==state.speed) {
        el('speed').value=Array.from(el('speed').options).find(o=>Number(o.value)===state.speed).value;
        api.playbackSpeed=state.speed;
      }
      const loop=JSON.stringify([state.loop,state.loopTicks]);
      if(s.loop!==loop) {
        setLoop(state.loop,app,state.loopTicks);
        s.loop=loop;
      }
      if(!state.playing || start) {
        if(api.playerState===1 && (!state.playing || start!==s.start)) api.pause();
        if((!state.playing || start!==s.start) && Math.abs(api.tickPosition-state.tick)>2) api.tickPosition=state.tick;
      } else {
        const target=Math.max(0,state.time+Date.now()+s.offset-state.at+timing.advance()-s.jam.advance);
        const drift=Math.abs(api.timePosition-target);
        if(drift>Math.max(130,Math.min(300,s.latency*1.5)) && Date.now()-s.justStarted>550) api.timePosition=Math.min(target,api.endTime || target);
        if(api.playerState!==1 && Date.now()-s.justStarted>450) api.play();
      }
    }
    if(start) countdown(s,start,state.countIn);
    else {
      cancelStart(s);
      s.start=0;
    }
  }
  function schedule(s,ms) {
    clearTimeout(s.timer);
    if(session===s) s.timer=setTimeout(()=>sync(s),ms);
  }
  async function sync(s) {
    if(session!==s || s.busy) return;
    s.busy=true;
    const command=s.command||undefined;
    s.command=null;
    s.pending=command;
    try {
      const listening=command==='listen' || s.jam?.listening;
      const participating=!listening && (s.jam?.joined || command==='invite' || command==='accept');
      const role=el('jam-track');
      const data={revision:s.revision,latency:s.latency,jamId:s.jam?.id,command,advance:timing.advance(),
        track:participating?Number(role.value):null,
        part:listening?'旁听':s.revision?(participating?role:el('track')).selectedOptions[0]?.textContent:''};
      if(command==='invite') Object.assign(data,{targets:s.targets,record:el('record-enable').checked,replay:el('replay-enable').checked});
      if((s.jam?.leader || command==='invite') && s.revision && app.api) {
        data.transport=sample(app);
        if(command==='start')data.countIn=countPlan(app.api,data.transport.tick,data.transport.speed);
        if(app.band.resume) data.transport.playing=app.band.resume.play;
      }
      const checkOp=check.submitted();
      Object.assign(data,audio.snapshot(),{probeAck:check.ack()});
      const before=performance.now();
      const packet=await request('sync',s,data);
      if(session!==s) return;
      const received=Date.now(),rtt=performance.now()-before;
      updateClock(s,packet.now,received,rtt);
      if((packet.song?.revision??0)<(s.song?.revision??0)) return;
      s.members=packet.members;
      if(!s.host&&s.members.some(m=>m.self&&m.host)){
        s.host=true;
        showHostControls(s);
        app.message('原房主已退出，你已接任房主。');
      }
      s.clips=packet.clips??[];
      s.offline=packet.now-packet.hostLastSeen>4000;
      if(s.offline) audio.stop('房主离线，已退出音频。');
      else audio.update(packet);
      check.update(s,packet,checkOp);
      s.lastSeen=received;
      if(s.offline) {
        cancelStart(s);
        s.start=0;
        syncAccompaniment(s);
        if(linked(s) && app.api?.playerState===1) app.api.pause();
      } else if(packet.song && !s.publishing && !s.loading) {
        if(packet.song.revision!==s.revision) {
          if(s.failed!==packet.song.revision) mountSong(s,packet.song);
        } else if(!s.command && data.revision===s.revision) {
          setJam(s,packet.jam);
          tape.update(s,packet);
          if(s.jam?.joined) follow(s,packet);
        }
      }
    } catch(e) {
      if(session!==s) return;
      if(!e.status || e.status>=500) audio.stop('房间连接中断，已关闭音频。');
      if(e.status===403&&e.message==='排练室暂未开放')return setEnabled(false);
      if(command==='listen') audio.setListening(false);
      if(e.status===409) app.message(e.message);
      else if(e.status || Date.now()-s.lastSeen>15000 || e.message==='本机无法应用发起人的变调') {
        leave(e.status!==404 && e.status!==403);
        app.message(e.status || e.message==='本机无法应用发起人的变调'?e.message:'连接中断，已退出排练室。');
        return;
      } else {
        s.offline=true;
        cancelStart(s);
        s.start=0;
        syncAccompaniment(s);
        if(linked(s)) app.api?.pause();
      }
    } finally {
      s.pending=null;
      s.busy=false;
      if(session===s) {
        redraw(s);
        schedule(s,s.command?0:s.offline?1000:delay);
      }
    }
  }
  function issue(command) {
    const s=session;
    if(!s || s.pending || s.command || s.offline || !s.revision || s.loading || s.publishing) return;
    const api=app.api;
    if(['invite','accept','listen','start'].includes(command)) {
      app.cancelPrecount();
      if(!api.isReadyForPlayback || app.band.resume) return app.message('曲谱正在加载，请稍候。');
      api.player.output.activate();
      app.startFollowing();
      if(command==='accept' || command==='invite') {
        prepareRole(el('jam-track'));
        if(command==='accept') {
          if(!el('accept-track').value) return;
          el('jam-track').value=el('accept-track').value;
        }
      }
      if(command==='accept' || command==='listen') {
        el('library').hidden=true;
        el('reader').hidden=false;
      }
      if((command==='invite' && el('record-enable').checked) || (command==='accept' && s.jam?.record)) audio.listen();
      box.close();
    }
    el('jam-invite').close();
    picker.close();
    if(command==='start' || (linked(s) && command!=='decline')) {
      cancelStart(s);
      if(api.playerState===1) api.pause();
      if(app.band.resume) app.band.resume.play=false;
      if(command==='start' && !s.jam.started) api.tickPosition=api.playbackRange?.startTick??0;
    }
    s.command=command;
    if(command==='listen') {
      audio.setListening(true);
      if(audio.unsupported) app.message('已选择旁听。当前浏览器或连接不支持实时音频，只能跟随谱面和伴奏。');
    }
    redraw(s);
    sync(s);
  }
  function toggle() {
    const s=session;
    if(!s || !s.revision || s.loading || s.publishing || s.command || s.pending) return;
    if(!linked(s)) {
      app.startFollowing();
      app.api.playPause();
    } else if(s.jam.leader) issue(s.counting || app.api.playerState===1?'pause':'start');
  }
  el('jam-accept').onclick=()=>issue('accept');
  el('jam-listen').onclick=()=>issue('listen');
  el('jam-decline').onclick=()=>issue('decline');
  el('jam-invite').oncancel=()=>issue('decline');
  el('jam-exit').onclick=()=>issue('end');
  el('room-action').onclick=()=>{
    const jam=session?.jam;
    if(!jam) openInvite();
    else if(jam.leader) {
      if(jam.started) toggle();
      else {
        const {pending,away,doubles,players,listeners}=rehearsalStatus(session.members);
        const alerts=[];
        if(pending)alerts.push(pending+' 人尚未回应');
        if(away)alerts.push(away+' 人正在重连');
        if(players+listeners<2)alerts.push('目前只有你加入');
        if(doubles.length&&jam.record)alerts.push('多人选择同轨，每轨只能保留一份录音');
        if(!alerts.length||confirm(alerts.join('，')+'。仍要开始合练吗？'))issue('start');
      }
    } else if(jam.joined) issue('quit');
    else {
      prepareRole(el('accept-track'));
      el('jam-song').textContent=rehearsalPlan(session.song.title,jam);
      el('jam-invite').showModal();
    }
  };

  function leave(notify=true) {
    const s=session;
    if(!s) return;
    timing.close();
    picker.close();
    setJam(s,null);
    session=null;
    punch.monitor();
    tape.reset();
    audio.resetRoom();
    check.close();
    s.unlisten?.();
    clearTimeout(s.timer);
    cancelStart(s);
    if(notify) request('leave',s).catch(()=>{});
    if(app.api) {
      app.api.pause();
      app.api.settings.player.enablePlaybackRangeSelection=true;
    }
    for(const id of controls) el(id).inert=false;
    delete el('reader').dataset.room;
    bar.hidden=true;
    el('controls').inert=false;
    el('room-banner').hidden=true;
    el('rooms').querySelector('span').textContent='排练室';
    el('room-peers').replaceChildren();
    el('roster').replaceChildren();
    el('room-song').replaceChildren();
    songs=[];
    if(el('reader').hidden || s.loading) app.closeReader();
    else app.restoreClips();
    box.close();
  }
  function showHostControls(s){
    const {host,previous}=s;
    el('reader').dataset.room=host?'host':'guest';
    el('room-leave').textContent=host?'解散房间':'退出房间';
    el('room-change').hidden=el('room-picker').hidden=!host;
    if(host) {
      clearTimeout(songTimer);el('room-query').value='';s.offset=0;
      el('room-prev').disabled=el('room-more').disabled=true;
      s.playlist=preferredGroup??(previous?.band?'band:'+previous.band:'');
      fillSongs(preferredGroup || previous?.ext==='pdf'?null:previous);
      findSongs();
      app.loadChoices().then(()=>{if(session===s)fillSongs();}).catch(e=>app.message(e.message));
    }
  }
  function enter(room,host) {
    const previous=host?app.current:null;
    app.closeReader();
    const s=session={...room,host,previous,offline:false,offset:0,lastSeen:Date.now(),
      members:[],pings:[],revision:0,start:0,justStarted:0};
    const address=network.inviteHost && ['127.0.0.1','localhost'].includes(location.hostname)
      ? location.protocol+'//'+network.inviteHost : location.origin;
    const boxEntry=el('invite-entry'),publicLink=boxEntry.querySelector('input');
    boxEntry.hidden=!lanEntry||!network.publicOrigin;
    publicLink.checked=false;
    const updateInvite=()=>{
      const path=lanEntry&&!publicLink.checked?'/lan':'/';
      el('invite-link').value=(network.publicOrigin||address)+path+'#room='+s.id;
    };
    publicLink.onchange=updateInvite;
    updateInvite();
    el('room-id').textContent=s.id;
    el('route-label').textContent=s.route?.iceTransportPolicy==='relay'?'服务器中继 · TURN':'设备直连 · 局域网优先';
    el('room-details').querySelector('b').textContent=s.id;
    el('room-instruction').textContent='打开曲谱后，任何成员都能发起合练。受邀队友可选择演奏、旁听或拒绝。';
    showHostControls(s);
    preferredGroup=null;
    form.hidden=true;
    lobby.hidden=false;
    el('room-banner').hidden=false;
    el('rooms').querySelector('span').textContent='房间 · '+s.id;
    if(location.hash.startsWith('#room=')) history.replaceState(null,'',location.pathname+location.search);
    audio.open();
    check.render(s);
    redraw(s);
    sync(s);
  }
  function halt(s) {
    cancelStart(s);
    s.command=null;
    s.start=0;
    if(app.api?.playerState===1) app.api.pause();
  }
  async function mountSong(s,song,file,prepared) {
    halt(s);
    s.unlisten?.();
    s.unlisten=null;
    tape.reset();
    s.song=song;
    s.loading=true;
    timing.close();
    setJam(s,null);
    s.loop=undefined;
    s.failed=null;
    s.revision=0;
    s.roster=null;
    bar.hidden=false;
    el('controls').inert=true;
    redraw(s);
    error('');
    try {
      if(!file) {
        const blob=await request('score',s,{revision:song.revision});
        if(session!==s) return;
        file={id:'room:'+song.hash,band:song.band,songId:song.songId,blob,title:song.title,ext:song.ext,
          filename:song.title.replace(/[\\/:*?"<>|]/g,'_')+'.'+song.ext};
      }
      if(!prepared&&song.reviewed){
        const {extra}=await request('extra',s,{revision:song.revision});
        if(session!==s)return;
        if(!extra)throw Error('未能读取排练室精校数据');
        file={...file,roomExtra:extra};
      }
      await app.show(file,true,prepared);
      if(session!==s) return;
      const api=app.api;
      if(!api || app.current?.id!==file.id) throw new Error('曲谱无法解析');
      const until=Date.now()+30000;
      while(!api.isReadyForPlayback || app.band.resume) {
        if(session!==s) return;
        if(Date.now()>until) throw new Error('曲谱或音源加载超时');
        await sleep(80);
      }
      if(session!==s) return;
      api.settings.player.enablePlaybackRangeSelection=true;
      api.countInVolume=0;
      app.refreshTools();
      s.unlisten=api.playerPositionChanged.on(position=>{
        if(session===s && s.jam?.leader && position.isSeek && !s.busy) schedule(s,0);
      });
      s.revision=song.revision;
      tape.bind(api,()=>{
        if(session!==s || !s.jam?.started || !s.jam.leader || s.command || s.pending==='end')return;
        s.command='end';
        if(!s.busy)schedule(s,0);
      });
      box.close();
    } catch(e) {
      if(session!==s || e.status===409) return;
      s.failed=song.revision;
      open();
      error('加载失败，请重试或请房主切换曲谱。');
    } finally {
      if(session===s) {
        s.loading=false;
        el('controls').inert=false;
        redraw(s);
        schedule(s,0);
      }
    }
  }
  el('room-retry').onclick=()=>{if(session?.failed) mountSong(session,session.song);};
  el('room-share').onclick=async()=>{
    const s=session,song=songs[el('room-song').selectedIndex];
    if(!s?.host || s.publishing || s.loading || !song) return;
    halt(s);
    s.publishing=true;
    error('');
    redraw(s);
    try {
      const file=await app.getFile(song);
      if(file.blob.size>12*1024*1024) throw new Error('曲谱过大，请选择 12 MB 以内的曲谱。');
      // Validate locally before replacing a working shared score.
      const prepared=await app.prepareFile(new Uint8Array(await file.blob.arrayBuffer()),file);
      if(session!==s) return;
      if(prepared.review && !confirm('将原谱和精校标注一起分享给本房间的所有人？')){
        s.publishing=false;redraw(s);return;
      }
      const extra=prepared.review?(await request('stage',s,prepared.review)).id:null;
      if(session!==s)return;
      const title=file.id.startsWith('local:') && prepared.score.title || file.title;
      const meta=await request('publish',s,file.blob,{extra,title,band:file.band,songId:file.songId,ext:file.ext,trackCount:prepared.score.tracks.length,revision:s.song?.revision??0});
      if(session!==s) return;
      s.publishing=false;
      await mountSong(s,meta,file,prepared);
    } catch(e) {
      if(session!==s) return;
      s.publishing=false;
      redraw(s);
      error(e.status || e.message.startsWith('曲谱过大')?e.message:'未能切换，请检查文件或网络，原房间已保留。');
    }
  };
  el('room-leave').onclick=()=>{
    if(!session?.host || confirm('解散后所有成员会退出排练，确定解散吗？')) leave();
  };
  window.addEventListener('pagehide',()=>leave());
  el('stop').addEventListener('click',()=>{
    if(linked(session) && session.jam.leader) {
      cancelStart(session);
      session.command='pause';
      schedule(session,40);
    }
  });
  form.onsubmit=async event=>{
    event.preventDefault();
    if(loading || session) return;
    const name=el('room-name').value.trim();
    if(!name) return error('请输入昵称');
    const id=el('room-code').value.trim().toUpperCase();
    if(joining && !/^[A-Z2-9]{8}$/.test(id)) return error('请检查 8 位房间号');
    const host=!joining;
    loading=true;
    error('');
    const submit=el('room-submit'),caption=submit.textContent;
    submit.textContent=host?'正在创建…':'正在加入…';
    for(const item of [...form.elements,el('room-close')]) item.disabled=true;
    let room;
    try {
      await info();
      const identity=app.account()?await app.roomPass():{name};
      room=host?await request('create',null,{...identity,relay:el('room-route').value==='relay'}):await request('join',{id,key:''},identity);
      if(!enabled)throw Error('排练室暂未开放');
      if(!app.account())app.remember(name);
      enter(room,host);
    } catch(e) {
      if(room) request('leave',room).catch(()=>{});
      if(e.status===403&&e.message==='排练室暂未开放')return setEnabled(false);
      error(e.status || e.name==='Error'?e.message:'无法连接排练室，请检查网络后重试。');
    } finally {
      submit.textContent=caption;
      for(const item of [...form.elements,el('room-close')]) item.disabled=false;
      loading=false;
    }
  };
  // Wait for home to resolve the account before following a direct invitation.
  window.addEventListener('hashchange',()=>{
    invitePending=!!codeFromHash()&&!enabled;
    if(codeFromHash()&&enabled&&!session&&!box.open)open();
  });
  function openGroup(group){
    if(session?.host) {session.playlist=group;open();fillSongs(null,true);}
    else {if(!session) preferredGroup=group;open();}
  }
  return {setEnabled,punch,leave,toggle,select,browse,openGroup,get active(){return !!session;},get linked(){return linked(session);}};
}
