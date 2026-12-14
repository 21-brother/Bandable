import {limiter,validateAudio,validateScore} from './safety.mjs';
import {maxExtra,validateExtra} from './sidecar.mjs';
import {randomBytes, randomInt,createHmac,createHash} from 'node:crypto';

const limit=12*1024*1024;
const token=()=>randomBytes(24).toString('hex');
const alphabet='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const code=()=>Array.from({length:8},()=>alphabet[randomInt(alphabet.length)]).join('');
const fail=(status,message)=>{throw Object.assign(new Error(message),{status})};
const clean=(value,length)=>typeof value==='string'?value.trim().slice(0,length):'';

async function read(req,max) {
  if (Number(req.headers['content-length'])>max) fail(413,'文件过大，排练室支持 12 MB 以内的曲谱。');
  const chunks=[];
  let size=0;
  for await(const chunk of req) {
    size+=chunk.length;
    if(size>max) fail(413,'请求过大');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function transport(data,now) {
  const {time,tick,speed,shift,loop,playing}=data??{};
  if(!Number.isFinite(time)||time<0||time>86400000||!Number.isFinite(tick)||tick<0||
    ![.5,.75,1,1.25,1.5].includes(speed)||!Number.isInteger(shift)||Math.abs(shift)>12||
    (loop!==null && (!Array.isArray(loop)||loop.length!==2||!loop.every(Number.isSafeInteger)||
      loop[0]<1||loop[1]<loop[0]||loop[1]>100000))) fail(400,'播放参数无效');
  const {loopTicks}=data;
  if(loopTicks!==undefined&&(!loop||!Array.isArray(loopTicks)||loopTicks.length!==2||
    !loopTicks.every(Number.isSafeInteger)||loopTicks[0]<0||loopTicks[0]>=loopTicks[1]||
    loopTicks[1]>2147483647))fail(400,'循环选区无效');
  return {time,tick,speed,shift,loop,...(loopTicks?{loopTicks}:{}),playing:playing===true,at:now};
}

function leaveCheck(room,m) {
  if(!m.probe) return;
  for(const other of room.members.values()) other.probe?.messages.delete(m.probe.id);
  m.probe=null;
}
function endCheck(room) {
  room.check=null;
  for(const m of room.members.values()) m.probe=null;
}
function changeCheck(room,m,data) {
  const {action,id,rate}=data;
  if(['start','end'].includes(action) && !m.host) fail(403,'仅房主能发起或结束延迟测试');
  if(action==='start') {
    if(room.check) fail(409,'测试已在进行中');
  } else if(!room.check || id!==room.check) fail(409,'本轮测试已结束');
  if(action==='end') return endCheck(room);
  if(action==='leave' && !m.host) return leaveCheck(room,m);
  if(!['start','join','quality'].includes(action) || ![24,48,96].includes(rate)) fail(400,'请选择有效的测试音质');
  if(action==='quality' && !m.probe) fail(409,'请先加入测试');
  if(action==='start') room.check=code();
  m.probe??={id:token().slice(0,24),messages:new Map()};
  m.probe.rate=rate;
}

function endJam(room) {
  room.jam=null;
  room.start=0;
  room.state=null;
  for(const member of room.members.values()) {
    member.choice=null;
    member.invited=false;
  }
}

const participating=m=>m.choice==='joined' || m.choice==='listening';

function requireTrack(room,track) {
  if(!Number.isInteger(track) || track<0 || track>=room.trackCount) fail(409,'请选择有效的演奏轨道。');
  return track;
}

function updateJam(room,member,data,now) {
  const {command,jamId}=data;
  const jam=room.jam;
  if(command==='invite') {
    if(jam) fail(409,'已有合练，请先查看当前邀请。');
    const {targets}=data;
    if(!Array.isArray(targets) || !targets.length) fail(409,'请至少选择一位队友。');
    const chosen=[...room.members.values()].filter(m=>m!==member && targets.includes(m.uid) && now-m.seen<=4000);
    if(chosen.length!==targets.length) fail(409,'成员已变化，请重新选择在线队友。');
    const sample=transport(data.transport,now);
    member.track=requireTrack(room,data.track);
    room.jam={id:code(),leader:member,started:false,record:data.record===true,replay:data.replay!==false};
    for(const m of chosen) m.invited=true;
    member.choice='joined';
    room.state={...sample,playing:false};
    return;
  }
  // Never let an in-flight command control the next rehearsal.
  if(!jam || jam.id!==jamId) {
    if(command) fail(409,'本次合练已结束，请查看最新状态。');
    return;
  }
  if(jam.leader!==member && (data.transport || (command && !['accept','listen','decline','quit'].includes(command))))
    fail(403,'只有发起人可以控制合练');
  if(jam.leader!==member && command) {
    if(!member.invited) fail(403,'你不在本次合练邀请名单中');
    if(jam.started && command!=='quit') fail(409,'合练已开始，你可以继续自由练习。');
    member.track=command==='accept'?requireTrack(room,data.track):null;
    member.choice={accept:'joined',listen:'listening',decline:'declined',quit:'left'}[command];
    return;
  }
  if(member.choice==='joined' && data.track!==undefined && !(jam.record && jam.started)) member.track=requireTrack(room,data.track);
  if(jam.leader!==member) return;
  if(command==='end') return endJam(room);
  if(!data.transport) fail(400,'缺少播放参数');
  const sample=transport(data.transport,now);
  if(command==='start') {
    if(room.start) fail(409,'正在倒数');
    const cue=data.countIn;
    let plan=null;
    if(cue!==undefined){
      const {beats,step,accent}=cue??{};
      if(!Number.isInteger(beats)||beats<1||beats>64||!Number.isFinite(step)||step<25||
        step*beats>30000||!Number.isInteger(accent)||accent<1||accent>beats)fail(400,'预备拍参数无效');
      plan={beats,step,accent};
    }
    if(jam.record && !jam.started) {
      for(const m of room.members.values()) if(m.choice==='joined')
        m.lastTake={jam:jam.id,track:m.track,speed:sample.speed,shift:sample.shift,loop:sample.loop,hash:room.song.hash};
    }
    jam.started=true;
    // Allow time for another poll and for the first beat to reach the device.
    room.start=now+(plan?Math.ceil(plan.beats*plan.step)+800:3500);
    room.state={...sample,playing:true,at:room.start,...(plan?{countIn:plan}:{})};
  } else if(command==='pause') {
    if(room.start>now) jam.started=false;
    room.start=0;
    room.state={...sample,playing:false};
  } else if(command) fail(400,'无效的合练操作');
  else if(!room.start || (now>=room.start && sample.playing) || now-room.start>4000) {
    room.start=0;
    room.state={...sample,playing:jam.started && sample.playing,
      at:now-Math.min(500,(member.latency||0)/2)};
  }
}

export function createRooms({turn=null,lan=false,inviteHost='',publicOrigin='',clock=Date.now,redeem=()=>null,enabled=()=>true}={}) {
  function participant(data){
    if(data.pass!==undefined){
      const user=redeem(data.pass);
      if(!user&&enabled())fail(401,'排练身份已过期，请重新加入');
      if(!user)fail(403,'排练室暂未开放');
      return user;
    }
    if(!enabled())fail(403,'排练室暂未开放');
    const name=clean(data.name,20).normalize('NFKC').replace(/[\p{Cc}\p{Cf}#]/gu,'').trim();
    if(!name)fail(400,'请填写访客昵称');
    return {name:'访客 · '+name};
  }
  const rooms=new Map();
  function route(relay) {
    if(!relay) return {iceServers:[]};
    const username=Math.floor(Date.now()/1000+12*3600)+':'+code();
    const credential=createHmac('sha1',turn.secret).update(username).digest('base64');
    return {iceTransportPolicy:'relay',iceServers:[{urls:turn.urls,username,credential}]};
  }
  function forget(room,m) {
    for(const [k,c] of room.clips) if(c.owner===m) room.clips.delete(k);
  }
  const takeBudget=limiter(clock);
  let receiving=0;
  async function receive(req,max){
    if(receiving>=6)fail(503,'排练上传繁忙，请稍后再试');
    receiving++;
    try{return await read(req,max);}finally{receiving--;}
  }
  let sequence=0;
  function expire() {
    const now=clock();
    for(const [id,room] of rooms) {
      if(now-room.host.seen>30000) {rooms.delete(id);continue;}
      if(room.check && now-room.host.seen>5000) endCheck(room);
      if(room.check) for(const m of room.members.values()) if(now-m.seen>5000) leaveCheck(room,m);
      if(room.jam && now-room.jam.leader.seen>5000) endJam(room);
      for(const [key,m] of room.members) if(!m.host && now-m.seen>30000) {forget(room,m);room.members.delete(key);}
    }
  }
  setInterval(expire,5000).unref();

  let generation=0;
  async function handle(req,res,path) {
    const epoch=generation;
    const ensureOpen=member=>{
      if((epoch!==generation||!enabled())&&!member?.staff?.())fail(403,'排练室暂未开放');
    };
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('X-Content-Type-Options','nosniff');
    const json=(body,status=200)=>{
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});
      res.end(JSON.stringify(body));
    };
    try {
      const origin=publicOrigin||((req.socket?.encrypted?'https://':'http://')+req.headers.host);
      if(req.method!=='POST'||req.headers['x-riffroom']!=='1' ||
          (req.headers.origin && req.headers.origin!==origin)) fail(403,'请从乐队有谱页面进入排练室');
      const peer=req.socket?.remoteAddress||'loopback';
      if(path==='/rooms/create')takeBudget('create:'+peer,12,12);
      else if(path.endsWith('/join'))takeBudget('join:'+peer,40,60);
      else takeBudget('room:'+peer,1200,36000);
      expire();
      if(path==='/rooms/info'){
        if(!enabled()){
          const body=JSON.parse((await read(req,4096)).toString()||'{}');
          ensureOpen(participant(body));
        }
        return json({lan,inviteHost,publicOrigin,relay:!!turn});
      }
      if(path==='/rooms/create') {
        const body=JSON.parse((await read(req,4096)).toString());
        const identity=participant(body);
        ensureOpen(identity);
        const relay=body.relay===true;
        if(relay && !turn) fail(409,'此服务尚未配置 TURN 中继');
        if(rooms.size>=8) fail(503,'排练室已满，请稍后再试');
        let id=code();
        while(rooms.has(id)) id=code();
        const key=token(),host={uid:code(),host:true,...identity,part:'',seen:clock()};
        rooms.set(id,{relay,clips:new Map(),revision:0,song:null,host,members:new Map([[key,host]]),start:0,state:null});
        return json({id,key,route:route(relay)});
      }
      const [,id,action]=/^\/rooms\/([A-Z2-9]{8})\/(join|score|stage|extra|publish|sync|leave|signal|check|probe|clip|retain|discard)$/.exec(path)??[];
      const data=['publish','retain','stage'].includes(action)?null:JSON.parse((await read(req,['signal','probe'].includes(action)?24576:4096)).toString()||'{}');
      const room=rooms.get(id);
      const key=req.headers.authorization?.replace(/^Bearer /,'');
      const member=room?.members.get(key);
      const joining=action==='join'?participant(data):null;
      ensureOpen(joining||member);
      if(!room) fail(404,'房间不存在或已经解散，请检查房间号。');
      if(action==='join') {
        if(room.members.size>=12) fail(409,'房间已满（12 人）');
        const ticket=token();
        room.members.set(ticket,{uid:code(),invited:false,host:false,...joining,part:'',seen:clock()});
        return json({id,key:ticket,route:route(room.relay)});
      }
      if(!member) fail(403,'已离开排练室，请重新加入。');
      takeBudget('member:'+key,100,1800);
      if(['publish','retain','stage','score','clip'].includes(action))takeBudget('media:'+key,30,60);
      const now=clock();
      member.seen=now;
      if(action==='leave') {
        if(member.host) rooms.delete(id);
        else {
          if(room.jam?.leader===member) endJam(room);
          forget(room,member);
          leaveCheck(room,member);
          room.members.delete(key);
        }
        return json({ok:true});
      }
      if(action==='retain') {
        const meta=JSON.parse(decodeURIComponent(req.headers['x-score']||'{}'));
        const practice=meta.practice===true;
        if(practice&&(!room.song||room.revision!==meta.revision||room.jam||!Number.isInteger(meta.track)||meta.track<0||
          meta.track>=room.trackCount||![.5,.75,1,1.25,1.5].includes(meta.speed)||!Number.isInteger(meta.shift)||Math.abs(meta.shift)>12))
          fail(409,'请在自由练习时共享当前曲谱的录音');
        const take=practice?{hash:room.song.hash,track:meta.track,speed:meta.speed,shift:meta.shift,loop:null}:member.lastTake;
        if(!take || take.jam!==meta.jam || !Number.isFinite(meta.at) || meta.at<0 || meta.at>86400000)
          fail(403,'没有可记录的演奏');
        const bytes=await receive(req,16*1024*1024);
        ensureOpen(member);
        if(!bytes.length || rooms.get(id)!==room || room.members.get(key)!==member || (practice?(room.revision!==meta.revision||room.jam):take!==member.lastTake))
          fail(409,'房间状态已变化');
        validateAudio(bytes);
        const slot=take.hash+':'+take.track;
        const prior=room.clips.get(slot);
        if(prior && prior.owner!==member) fail(409,'该轨道已有其他成员的记录');
        let size=bytes.length;
        for(const [k,c] of room.clips) if(k!==slot) size+=c.bytes.length;
        if(size>64*1024*1024) fail(413,'房间录音已满，请先删除旧录音');
        room.clips.set(slot,{...take,at:meta.at,id:code(),owner:member,bytes});
        return json({ok:true});
      }
      if(action==='clip'||action==='discard'){
        const slot=room.song?.hash+':'+data.track,c=room.clips.get(slot);
        if(!c || c.id!==data.id) fail(404,'录音已移除');
        if(action==='discard'){
          if(c.owner!==member) fail(403,'只能删除自己的录音');
          room.clips.delete(slot);
          return json({ok:true});
        }
        if(c.owner!==member&&(!participating(member) || !room.jam?.replay)) fail(403,'请先加入合练');
        res.writeHead(200,{'Content-Type':'application/octet-stream'});
        return res.end(c.bytes);
      }
      if(action==='check') {
        changeCheck(room,member,data);
        return json({ok:true});
      }
      if(action==='probe') {
        const to=[...room.members.values()].find(m=>m.probe && m.probe.id===data.to);
        if(!room.check || room.check!==data.id || !member.probe || member.probe.id!==data.from ||
          !to || to===member) fail(409,'测试成员已变化');
        const type=data.from<data.to?'offer':'answer';
        const media=typeof data.sdp==='string'?data.sdp.match(/^m=.*$/gm):null;
        if(data.type!==type || !data.sdp?.startsWith?.('v=0') || media?.length!==1 ||
          !/^m=application .+ webrtc-datachannel$/.test(media[0])) fail(400,'测试仅支持数据通道');
        to.probe.messages.set(data.from,{id:++sequence,from:data.from,type,sdp:data.sdp});
        return json({ok:true});
      }
      // Only the addressed room participant receives a description. Audio
      // travels over WebRTC and never enters this queue or the score data.
      if(action==='signal') {
        const to=[...room.members.values()].find(m=>m.voice && m.voice===data.to);
        if(!member.voice || member.voice!==data.from || !to || to===member || now-to.seen>4000)
          fail(409,'音频成员已变化，请重新连接');
        const type=member.voice<to.voice?'offer':'answer';
        const media=typeof data.sdp==='string'?data.sdp.match(/^m=.+$/gm):null;
        const pcm=member.pcm && to.pcm;
        // Opus can bundle one diagnostic data channel. PCM already uses SCTP.
        const channels=media?.filter(line=>/^m=application .+ webrtc-datachannel$/.test(line)).length??0;
        const tracks=media?.filter(line=>/^m=audio /.test(line)).length??0;
        if(data.type!==type || !media || !data.sdp.startsWith('v=0') || media.length!==channels+tracks ||
          (pcm?channels!==1 || tracks!==0:channels>1 || tracks!==1)) fail(400,'音频协商信息无效');
        to.signals.set(member.voice,{id:++sequence,from:member.voice,to:to.voice,type,sdp:data.sdp,at:now});
        return json({ok:true});
      }
      if(action==='stage'){
        if(!member.host)fail(403,'仅房主可上传精校数据');
        const raw=await receive(req,maxExtra);
        ensureOpen(member);
        if(rooms.get(id)!==room||room.host!==member)fail(409,'房间状态已变化');
        try{
          const extra=JSON.parse(raw.toString());
          room.staged={id:token(),extra:validateExtra(extra,extra.sha256)};
        }catch{fail(400,'精校数据无效');}
        return json({id:room.staged.id});
      }
      if(action==='extra'){
        if(!room.song||data.revision!==room.revision)fail(409,'房间曲谱已变更');
        return json({extra:room.extra??null});
      }
      if(action==='publish') {
        if(!member.host) fail(403,'只有房主可以换谱');
        if(room.uploading) fail(409,'正在切换曲谱');
        const meta=JSON.parse(decodeURIComponent(req.headers['x-score']??'{}'));
        const title=clean(meta.title,100),ext=clean(meta.ext,10);
        if(!title||!['gp','gtp','gp3','gp4','gp5','gpx','mxl','xml','musicxml'].includes(ext)) fail(400,'请选择可播放的曲谱');
        if(!Number.isInteger(meta.trackCount) || meta.trackCount<1 || meta.trackCount>4096) fail(400,'轨道数量无效，请刷新后重试。');
        if(meta.revision!==room.revision) fail(409,'曲谱已更新，请重新选择');
        let bytes;
        room.uploading=true;
        try{bytes=await receive(req,limit);}finally{room.uploading=false;}
        ensureOpen(member);
        if(room.host!==member)fail(409,'房主已变更');
        if(!bytes.length) fail(400,'曲谱为空');
        const sha=createHash('sha256').update(bytes).digest('hex');
        if(meta.extra && (meta.extra!==room.staged?.id || room.staged.extra.sha256!==sha))
          fail(409,'扩展数据和曲谱不匹配，请重新共享');
        if(rooms.get(id)!==room) fail(404,'房间已经解散');
        validateScore(bytes,ext);
        room.extra=meta.extra?room.staged.extra:null;room.staged=null;
        room.bytes=bytes;
        room.trackCount=meta.trackCount;
        room.song={title,ext,revision:++room.revision,hash:sha,reviewed:!!room.extra,
          band:clean(meta.band,36),songId:clean(meta.songId,100)};
        endJam(room);
        for(const m of room.members.values()) Object.assign(m,{part:'',track:null,loaded:false});
        return json(room.song);
      }
      if(action==='score') {
        if(!room.song||data.revision!==room.revision) fail(409,'房间曲谱已变更');
        res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':room.bytes.length});
        return res.end(room.bytes);
      }
      const voice=typeof data.voice==='string' && /^[a-f0-9]{24}$/.test(data.voice)?data.voice:'';
      if(voice!==member.voice) {
        if(voice && [...room.members.values()].some(m=>m.voice===voice)) fail(409,'请重新加入音频');
        for(const m of room.members.values()) m.signals?.delete(member.voice);
        member.voice=voice;
        member.pcm=!!voice && data.pcm===true;
        member.signals=new Map();
      }
      member.mic=!!voice && data.mic===true;
      for(const [from,msg] of member.signals)
        if(msg.id<=data.ack || now-msg.at>15000) member.signals.delete(from);
      if(Number.isFinite(data.latency) && data.latency>=0 && data.latency<=30000)
        member.latency=Math.round(data.latency);
      // Ignore old in-flight playback and readiness updates after a song change.
      const current=room.song && data.revision===room.revision;
      if(current) {
        member.part=clean(data.part,48);
        member.loaded=true;
      }
      if(!room.song && data.command) fail(409,'请先选谱');
      if(current) {
        if(Number.isFinite(data.advance)) member.advance=Math.min(500,Math.max(0,data.advance));
        updateJam(room,member,data,now);
      }
      const active=room.jam;
      const jam=active?{record:active.record,replay:active.replay,id:active.id,name:active.leader.name,leader:active.leader===member,
        invited:!!member.invited,
        speed:room.state.speed,shift:room.state.shift,
        loop:member.invited || member===active.leader ? room.state.loop : null,
        advance:active.leader.advance||0,joined:participating(member),listening:member.choice==='listening',
        declined:member.choice==='declined' || member.choice==='left',started:active.started}:null;
      const probe=member.probe;
      if(probe) for(const [from,msg] of probe.messages) if(msg.id<=data.probeAck) probe.messages.delete(from);
      const members=Array.from(room.members.values(),m=>({
        testing:!!m.probe,rate:m.probe?.rate,probe:probe?m.probe?.id:undefined,
        track:m.choice==='joined'?m.track??null:null,uid:m.uid,invited:!!m.invited,name:m.name,host:m.host,part:m.part,leader:active?.leader===m,joined:participating(m),listening:m.choice==='listening',
        declined:m.choice==='declined',left:m.choice==='left',self:m===member,
        voice:now-m.seen<=4000?m.voice||'':'',mic:now-m.seen<=4000 && !!m.mic,pcm:!!m.pcm,
        loaded:!!m.loaded,stale:now-m.seen>4000,latency:now-m.seen>4000?null:m.latency??null
      }));
      const clips=Array.from(room.clips.values()).filter(c=>c.hash===room.song?.hash)
        .map(c=>({id:c.id,track:c.track,at:c.at,owner:c.owner.name,mine:c.owner===member,speed:c.speed,shift:c.shift,loop:c.loop}));
      return json({clips,check:room.check||null,probes:probe?[...probe.messages.values()]:[],now,members,jam,song:room.song,state:jam?.joined?room.state:null,start:jam?.joined?room.start:0,hostLastSeen:room.host.seen,
        signals:[...member.signals.values()]});
    } catch(err) {
      if(err.retry)res.setHeader('Retry-After',String(err.retry));
      if(!res.headersSent) json({error:err.status?err.message:'无效的房间请求'},err.status||400);
    }
  }
  handle.restrictToStaff=()=>{
    generation++;
    expire();
    for(const [id,room] of rooms){
      for(const [key,m] of room.members){
        if(m.staff?.())continue;
        if(room.jam?.leader===m)endJam(room);
        leaveCheck(room,m);
        forget(room,m);
        room.members.delete(key);
        for(const other of room.members.values())other.signals?.delete(m.voice);
      }
      if(!room.members.size){rooms.delete(id);continue;}
      if(![...room.members.values()].includes(room.host)){
        endCheck(room);
        room.staged=null;
        room.host=[...room.members.values()].sort((a,b)=>b.seen-a.seen)[0];
        room.host.host=true;
      }
    }
  };
  return handle;
}
