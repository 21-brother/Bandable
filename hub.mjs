import {searchKey} from './search-text.mjs';
import {createBulletins} from './bulletins.mjs';
import {createPlectrums} from './plectrums.mjs';
import {createOfficial} from './official.mjs';
import {createEditions} from './editions.mjs';
import {createMarkers} from './markers.mjs';
import {createRater} from './rating.mjs';
import {createSubmissions} from './submissions.mjs';
import {limiter,validateAudio} from './safety.mjs';
import {accounts} from './accounts.mjs';
import {musicBrainz} from './musicbrainz.mjs';
import {createCatalog,validateScore} from './catalog.mjs';
import {moderation} from './moderation.mjs';
import {createTeams} from './teams.mjs';
import {maxExtra,validateExtra,validHash} from './sidecar.mjs';
import {DatabaseSync} from 'node:sqlite';
import {randomBytes,createHash,scrypt,timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
import {mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {initMedia,recordingExt} from './media.mjs';
import {createCaptcha} from './captcha.mjs';
const derive=promisify(scrypt);
const key=()=>randomBytes(18).toString('hex');
const hash=x=>createHash('sha256').update(x).digest('hex');
const fail=(status,message)=>{throw Object.assign(new Error(message),{status})};
const check=(ok,message='请求无效')=>{if(!ok) fail(400,message)};
function label(v,max=40){
  check(typeof v==='string' && v.trim() && v.length<=max,'请填写有效内容，最多 '+max+' 个字符');
  return v.trim();
}
async function read(req,max) {
  const chunks=[];
  let size=0;
  for await(const chunk of req) {
    size+=chunk.length;
    req.bodyBytes=size;
    if(size>max) fail(413,'文件或请求过大');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
export function createHub(file,publicOrigin='',env={},captcha=createCaptcha(env),monitorFactory){
  if(file!==':memory:') mkdirSync(dirname(file),{recursive:true});
  const db=new DatabaseSync(file);
  db.function('search_key',{deterministic:true},searchKey);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,name TEXT UNIQUE COLLATE NOCASE,salt TEXT,digest BLOB);
    CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,uid TEXT,until INTEGER);
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS score_assets(id TEXT PRIMARY KEY,owner TEXT NOT NULL,title TEXT,ext TEXT,sha TEXT NOT NULL REFERENCES score_bytes(sha),pending INTEGER DEFAULT 0);
    CREATE INDEX IF NOT EXISTS asset_owner ON score_assets(owner);
    CREATE INDEX IF NOT EXISTS asset_sha ON score_assets(sha);
    CREATE TABLE IF NOT EXISTS extra_data(digest TEXT PRIMARY KEY,body TEXT NOT NULL,size INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS extra_links(scope TEXT NOT NULL,song TEXT NOT NULL,sha TEXT NOT NULL,digest TEXT NOT NULL REFERENCES extra_data(digest),PRIMARY KEY(scope,song));
    CREATE TABLE IF NOT EXISTS personal_reviews(
      scope TEXT NOT NULL,song TEXT NOT NULL,title TEXT NOT NULL,updated INTEGER NOT NULL,
      PRIMARY KEY(scope,song),FOREIGN KEY(scope,song) REFERENCES extra_links(scope,song) ON DELETE CASCADE);
    CREATE INDEX IF NOT EXISTS extra_digest ON extra_links(digest);
    CREATE TABLE IF NOT EXISTS bands(id TEXT PRIMARY KEY,name TEXT,owner TEXT,invite TEXT UNIQUE);
    CREATE TABLE IF NOT EXISTS members(band TEXT,uid TEXT,PRIMARY KEY(band,uid));
    CREATE TABLE IF NOT EXISTS scores(band TEXT,song TEXT,added TEXT,PRIMARY KEY(band,song));
    CREATE TABLE IF NOT EXISTS notes(id TEXT PRIMARY KEY,band TEXT,song TEXT,uid TEXT,bar INTEGER,body TEXT);
    CREATE TABLE IF NOT EXISTS configs(band TEXT,song TEXT,uid TEXT,config TEXT,PRIMARY KEY(band,song,uid));
    CREATE TABLE IF NOT EXISTS lists(id TEXT PRIMARY KEY,owner TEXT,local TEXT,name TEXT,updated INTEGER,UNIQUE(owner,local));
    CREATE TABLE IF NOT EXISTS entries(list TEXT REFERENCES lists(id) ON DELETE CASCADE,song TEXT,pos INTEGER,PRIMARY KEY(list,song));
    CREATE TABLE IF NOT EXISTS likes(list TEXT REFERENCES lists(id) ON DELETE CASCADE,uid TEXT,PRIMARY KEY(list,uid));
  `);
  let media;
  try{media=initMedia(db,file,env);}catch(e){db.close();throw e;}
  const one=(q,...a)=>db.prepare(q).get(...a);
  const all=(q,...a)=>db.prepare(q).all(...a);
  const run=(q,...a)=>db.prepare(q).run(...a);
  const take=limiter();
  const rater=createRater();
  const music=musicBrainz({env,fail,check,label});
  // Keep an audit trail without credentials, session IDs, file contents or IP addresses.
  db.exec(`CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY,at INTEGER,actor TEXT,action TEXT,status INTEGER,target TEXT);
    CREATE INDEX IF NOT EXISTS event_time ON events(at);`);
  const log=db.prepare('INSERT INTO events(at,actor,action,status,target) VALUES(?,?,?,?,?)');
  const sensitive=new Set(['official-save','startup-publish','startup-withdraw','release-publish','release-withdraw','system-send','pick-grant','pick-download','edition-publish','edition-withdraw','edition-vote','marker-save','marker-delete','room-policy','signup-policy','signup-generate','signup-revoke','list-pin','account-update','quota-update','organize','cloud-save','register','login','logout','password','upload','cloud-remove','publish','unpublish','submit-score','judge-score','withdraw-score','catalog-regrade','catalog-accept-ratings','catalog-feature','catalog-work','catalog-aliases','catalog-credits','catalog-delete','catalog-batch','catalog-bulk','catalog-edit','catalog-import','catalog-create','moderate','stem','stem-delete','remove','dissolve','transfer','extra-save','review-file']);
  async function passwordDigest(password,salt){
    if(deriving>=4)fail(503,'登录繁忙，请稍后重试');
    deriving++;
    try{return await derive(password,salt,64,{N:32768,r:8,p:3,maxmem:64*1024*1024});}
    finally{deriving--;}
  }
  const transaction=fn=>{
    db.exec('BEGIN IMMEDIATE');
    try { fn();db.exec('COMMIT'); } catch(e) {db.exec('ROLLBACK');throw e;}
  };
  const access=accounts({db,one,all,run,transaction,check,fail,label,env,hash});
  const teams=createTeams({db,one,all,run,transaction,fail,check,label,key,cleanup,media,access});
  const mod=moderation({access,db,one,all,run,transaction,fail,check,label,key,env});
  let library;
  try{library=createCatalog({access,db,one,all,run,transaction,fail,check,label,key,hash,media,cleanup,rater});}
  catch(e){db.close();throw e;}
  const official=createOfficial({db,one,run,library,check,fail,media,rater});
  const editions=createEditions({db,one,all,run,transaction,check,fail,key,cleanExtras});
  const markers=createMarkers({db,one,all,run,check,fail,label,key,library});
  const submissions=createSubmissions({db,one,all,run,transaction,fail,check,label,key,hash,library,media,take});
  const picks=createPlectrums({db,one,all,run,check,fail,transaction,library,access,label});
  const bulletins=createBulletins({db,one,all,run,transaction,access,check,fail,label});
  // Room APIs never receive the account cookie. Issue a short-lived single-use
  // pass bound to the session, and resolve the display name on the server.
  const roomPasses=new Map();
  db.exec(`CREATE TABLE IF NOT EXISTS room_policy(id INTEGER PRIMARY KEY,enabled INTEGER NOT NULL,version INTEGER NOT NULL);
    INSERT OR IGNORE INTO room_policy VALUES(1,1,1);`);
  let roomPolicy=one('SELECT enabled,version FROM room_policy WHERE id=1');
  let nextPurge=0,uploads=0,deriving=0;
  // Resolve each collection in one query, even when a public playlist has 100 scores.
  // Public playlists are ordered score references. Legacy asset IDs resolve to
  // published catalog entries without ever looking up a review or its author.
  const listSongs=db.prepare(`SELECT c.*,x.song,a.ext AS assetExt FROM entries x
    LEFT JOIN score_assets a ON x.song=a.id
    LEFT JOIN catalog c ON x.song=c.id OR c.sha=a.sha
    WHERE x.list=? ORDER BY x.pos`);
  function publicSong({song,assetExt,...item}){
    if(!item.id||!item.active)return {id:song,ext:item.ext||assetExt||'gp',
      title:item.id?'曲谱已下架':'曲谱未上架',unavailable:true};
    return {...library.meta(item),id:song,catalogId:item.id};
  }
  const bandSongs=db.prepare(`SELECT c.*,x.song,x.added,a.title AS assetTitle,
      a.ext AS assetExt,r.level AS assetLevel,e.digest AS reviewed
    FROM scores x LEFT JOIN score_assets a ON x.song=a.id
    LEFT JOIN catalog c ON x.song=c.id
    LEFT JOIN ratings r ON r.asset=a.id
    LEFT JOIN extra_links e ON e.song=x.song AND e.scope=?
    WHERE x.band=? ORDER BY x.rowid DESC`);
  function song({song:id,added,assetTitle:title,assetExt:ext,assetLevel:difficulty,reviewed,...item}) {
    if(item.id&&!item.active||!item.id&&!title)return {id,title:'曲谱已下架',unavailable:true,ext:item.ext||ext||'gp'};
    return {...(item.id?library.meta(item):{id,title,ext,difficulty}),reviewed:!!reviewed};
  }
  function checkSource(id,sha){
    check(validHash(sha),'曲谱标识无效');
    const item=library.get(id);
    if(item)check(item.active&&item.sha===sha&&item.ext!=='pdf','原谱已下架或不匹配');
    else check(!!one("SELECT 1 FROM score_assets WHERE id=? AND sha=? AND ext!='pdf'",id,sha),'原谱不匹配');
  }
  function cleanExtras(){
    run('DELETE FROM extra_data WHERE NOT EXISTS(SELECT 1 FROM extra_links l WHERE l.digest=extra_data.digest) AND NOT EXISTS(SELECT 1 FROM edition_posts p WHERE p.digest=extra_data.digest)');
  }
  // Idempotent upgrade, including withdrawn playlists. Keep any payload still
  // referenced by a private review, a band or an explicit community publication.
  transaction(()=>{
    if(run("DELETE FROM extra_links WHERE scope GLOB 'list:*'").changes)cleanExtras();
  });
  function cleanup(owner){
    const removed=all(`DELETE FROM score_assets WHERE owner=? AND pending<?
      AND NOT EXISTS(SELECT 1 FROM entries WHERE song=score_assets.id)
      AND NOT EXISTS(SELECT 1 FROM scores WHERE song=score_assets.id)
      AND NOT EXISTS(SELECT 1 FROM cloud_scores WHERE song=score_assets.id) RETURNING sha`,owner,Date.now());
    for(const {sha} of removed)run('DELETE FROM score_bytes WHERE sha=? AND NOT EXISTS(SELECT 1 FROM score_assets WHERE sha=?) AND NOT EXISTS(SELECT 1 FROM catalog WHERE sha=?) AND NOT EXISTS(SELECT 1 FROM submissions WHERE sha=? AND state=\'pending\')',sha,sha,sha,sha);
    cleanExtras();
  }
  function checkCloudGrowth(uid,delta){
    // After a quota reduction, edits that free space or keep usage flat are still allowed.
    if(delta<=0)return;
    const {bytes,quota}=access.profile(uid);
    if(bytes+delta>quota)fail(409,'个人云空间不足，原谱与精校共用 '+quota/1048576+' MB，已用 '+(bytes/1048576).toFixed(2)+' MB');
  }
  function limitBandReviews(scope){
    check(one('SELECT COALESCE(SUM(size),0) AS n FROM extra_links JOIN extra_data USING(digest) WHERE scope=?',scope).n<=64*1024*1024,'乐队精校数据超过 64 MB');
  }
  // Adding a score to a band takes a snapshot independent of later personal edits.
  function shareWithBand(uid,band,id,sha){
    if(!sha)return;
    checkSource(id,sha);
    run('INSERT INTO extra_links SELECT ?,?,?,digest FROM extra_links WHERE scope=? AND song=?',
        'band:'+band,id,sha,'user:'+uid,sha);
  }
  const monitor=monitorFactory?.({db,one,all,run,transaction});
  const sessionToken=req=>hash(/(?:^|;\s*)riff_session=([a-f0-9]+)/.exec(req.headers.cookie??'')?.[1]??'');
  const recentOpens=new Map();
  const handler=async (req,res,path)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    let actor='',target='',statusCode=200,commit=true;
    const action=path.slice(5);
    const json=(data,status=200)=>{statusCode=status;res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(data));};
    try {
      const origin=publicOrigin||((req.socket.encrypted?'https://':'http://')+req.headers.host);
      const allowed=req.headers.origin===origin;
      if(req.method!=='POST' || req.headers['x-riffroom']!=='1' || !allowed) fail(403,'请从乐队有谱页面操作');
      const secure=req.headers.origin.startsWith('https://');
      const peer=req.socket.remoteAddress||'loopback';
      take('peer:'+peer,600,2400);
      const binary=['upload','submit-score','catalog-create','catalog-import','stem'].includes(action);
      const token=sessionToken(req);
      const session=()=>one('SELECT u.id,p.name FROM users u JOIN sessions s ON s.uid=u.id LEFT JOIN public_users p ON p.id=u.id WHERE s.token=? AND s.until>?',token,Date.now());
      const user=session();
      actor=user?.id||'';
      const principal=actor||'guest:'+peer;
      if(['pick-history','edition-list','marker-list','marker-open','catalog','catalog-admin','catalog-rating-status','public-lists','public-list','band-songs','board','home','notifications'].includes(action))take('browse:'+principal,actor?90:200,actor?240:600);
      else if(['official','edition-read','file','stem-audio','review-file'].includes(action))take('file:'+principal,actor?36:90,actor?90:240);
      else if(!['chat','captcha','login','register','logout','extra','stems','sheet','cloud'].includes(action))take('write:'+principal,180,240);
      if(binary){
        if(!user)fail(401,'请先登录');
        if(mod.banned(user.id)||action.startsWith('catalog-')&&!mod.admin(user.id))fail(403,'无权上传');
        if(action==='stem'){
          let ref;
          try{ref=JSON.parse(decodeURIComponent(req.headers['x-score']||'{}'));}catch{fail(400,'录音信息无效');}
          if(typeof ref?.band!=='string'||!one('SELECT 1 FROM members WHERE band=? AND uid=?',ref.band,user.id))fail(403,'仅乐队成员可上传');
        }
        take('upload:'+actor,user.id&&mod.admin(actor)?120:36,120);
        if(uploads>=4)fail(503,'上传繁忙，请稍后重试');
        uploads++;
      }
      let raw;
      try{
        raw=await read(req,action==='catalog-import'?17*1024*1024:action==='upload'||action==='submit-score'||action==='catalog-create'?12*1024*1024:action==='stem'?16*1024*1024:(action==='extra-save'||action==='official-save')?maxExtra+8192:action==='organize'?512*1024:action==='catalog-bulk'||action==='catalog-aliases'?128*1024:32768);
      }finally{if(binary)uploads--;}
      const data=binary?JSON.parse(decodeURIComponent(req.headers['x-score']||'{}')):JSON.parse(raw.toString()||'{}');
      const now=Date.now();
      check(data&&typeof data==='object'&&!Array.isArray(data));
      if(user?.id!==session()?.id)fail(401,'会话已变化，请重新登录');
      if((action==='catalog-aliases'&&['list','preview','scan','batchPreview','splitPreview','mixedWorks'].includes(data.op))||(['catalog-import','catalog-delete'].includes(action)&&data.preview===true)||(action==='catalog-bulk'&&['select','status'].includes(data.op)))commit=false;
      const reference=data.id??data.target??data.band;
      if(typeof reference==='string'&&/^[a-zA-Z0-9_.:-]{1,120}$/.test(reference))target=reference;
      if(now>=nextPurge){
        teams.purge(now);
        run('DELETE FROM events WHERE at<? OR seq<=(SELECT max(seq)-50000 FROM events)',now-90*86400000);
        run('DELETE FROM sessions WHERE until<=?',now);
        for(const row of all('SELECT DISTINCT owner FROM score_assets WHERE pending>0 AND pending<? LIMIT 50',now))cleanup(row.owner);
        media.collect();
        nextPurge=now+3600000;
      }
      const me=session();
      if(me){
        if(action!=='logout'&&mod.banned(me.id))fail(403,'此账号已被封禁');
        Object.assign(me,access.policy(me.id));
      }
      const uid=me?.id??'';
      // Parsing yields to other requests. Recheck the session before committing.
      const guard=()=>{
        if(!uid||session()?.id!==uid||mod.banned(uid)||action!=='upload'&&!mod.admin(uid))
          fail(403,'账号或权限已变化，请重新登录');
      };
      const grading={rate:rater.rate,guard};
      const cookie=(t,age)=>res.setHeader('Set-Cookie','riff_session='+t+'; Path=/api/v1/hub/; Max-Age='+age+'; HttpOnly; SameSite=Strict'+(secure?'; Secure':''));
      if(action==='captcha'){
        const registration=access.registration();
        return json(registration.mode==='closed'?{registration}:{...captcha.issue(req.socket.remoteAddress),registration});
      }
      if(action==='register'||action==='login'){
        const host=new URL(origin).hostname;
        if(!secure && (!['127.0.0.1','localhost','[::1]'].includes(host) || !['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)))
          fail(403,'登录需使用 HTTPS 或本机地址，访客仍可排练');
        const name=label(data.name,24);
        check(typeof data.password==='string' && data.password.length>=8 && data.password.length<=128,'密码需为 8–128 个字符');
        take('auth:'+peer,24,30);
        if(action==='login')take('name:'+hash(name.toLowerCase()),8,8);
        if(action==='register'){
          if(access.registration().mode==='closed')access.checkSignup();
          await captcha.verify(data,new URL(origin).hostname);
          access.checkSignup(data.signupCode);
        }
        const user=action==='login'?one('SELECT * FROM users WHERE name=?',name):null;
        const salt=user?.salt??key();
        const digest=await passwordDigest(data.password,salt);
        let id=user?.id;
        if(action==='register'){
          id=key();
          access.register(id,name,data.nickname,salt,digest,data.signupCode,data.inviterUsername);
          monitor?.event('users');
        } else if(!user || !timingSafeEqual(digest,user.digest)||!one('SELECT 1 FROM users WHERE id=? AND salt=?',user.id,salt)) fail(401,'用户名或密码错误');
        if(mod.banned(id))fail(403,'此账号已被封禁 · '+mod.banned(id).reason);
        actor=id;
        const t=key();
        run('DELETE FROM sessions WHERE until<=? OR token=?',now,token);
        run('INSERT INTO sessions VALUES(?,?,?)',hash(t),id,now+604800000);
        cookie(t,604800);
        return json({ok:true});
      }
      if(action==='logout'){run('DELETE FROM sessions WHERE token=?',token);cookie('',0);return json({ok:true});}
      if(['submit-score','my-submissions','judge-score','review-file','withdraw-score'].includes(action)){
        const result=await submissions(action,me,data,raw,now,grading);
        if(action!=='review-file')return json(result);
        res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Disposition':'attachment','Content-Length':result.length});
        return res.end(result);
      }
      if(action==='board')return json(teams.board(uid,data));
      if(action==='music-match'){
        const result=await music.lookup(me,data);
        const fresh=session();
        if(!fresh||fresh.id!==uid||!mod.admin(uid)||mod.banned(uid))fail(403,'管理权限已变化');
        return json(result);
      }
      if(action==='catalog-rating-status')return json(await library.edit(action,me,data,raw,now,grading));
      if(action==='catalog-admin'){
        return json({...await library.edit(action,me,data,raw,now,grading),musicEnabled:music.enabled,canDelete:me.role==='super'});
      }
      if(action==='catalog')return json(library.browse(data));
      if(['catalog-create','catalog-regrade','catalog-accept-ratings','catalog-feature','catalog-work','catalog-aliases','catalog-credits','catalog-delete','catalog-batch','catalog-bulk','catalog-edit','catalog-import'].includes(action))return json(await library.edit(action,me,data,raw,now,grading));
      if(action==='cloud')return json({...library.cloud(action,uid,data,now),picks:picks.balance(uid)});
      if(['cloud-save','cloud-remove'].includes(action))return json(library.cloud(action,uid,data,now));
      const teamSongs=(band,mine)=>bandSongs.all('band:'+band,band).map(x=>({...song(x),removable:!!mine||x.added===uid}));
      if(action==='band-songs'){
        const band=label(data.band,48);
        const access=one('SELECT b.owner=? mine FROM bands b JOIN members m ON b.id=m.band WHERE b.id=? AND m.uid=?',uid,band,uid);
        if(!access)fail(403,'仅乐队成员可访问');
        const songs=teamSongs(band,access.mine);
        teams.progress(uid,band,songs);
        return json({songs,setlist:all('SELECT song FROM setlist WHERE band=? ORDER BY pos',band).map(x=>x.song)});
      }
      if(action==='home'||action==='public-list'||action==='public-lists'){
        const detail=action==='public-list';
        const sql=`SELECT l.id,l.name,u.name AS author,l.owner=? AS mine,
          (SELECT seq FROM list_pins WHERE list=l.id) pin,
          CASE WHEN l.owner=? THEN l.local END AS local,
          (SELECT count(*) FROM entries WHERE list=l.id) AS count,
          (SELECT count(*) FROM likes WHERE list=l.id) AS stars,
          EXISTS(SELECT 1 FROM likes WHERE list=l.id AND uid=?) AS liked
          FROM public_lists l JOIN public_users u ON l.owner=u.id`;
        if(action==='public-lists'){
          const q=data.q?searchKey(label(data.q,80)):'',offset=data.offset??0;
          check(Number.isSafeInteger(offset)&&offset>=0);
          if(data.liked&&!uid)fail(401,'请先登录');
          if(data.q&&!q)return json({total:0,items:[]});
          const where=' WHERE '+(q?'(instr(search_key(l.name),?) OR instr(search_key(u.name),?))':'1')+
            (data.liked?' AND EXISTS(SELECT 1 FROM likes WHERE list=l.id AND uid=?)':'');
          const args=q?[q,q]:[];
          if(data.liked)args.push(uid);
          const total=one('SELECT count(*) n FROM public_lists l JOIN public_users u ON l.owner=u.id'+where,...args).n;
          return json({total,items:all(sql+where+' ORDER BY '+(data.liked?'':'pin DESC,')+'stars DESC,l.updated DESC,l.id LIMIT 12 OFFSET ?',uid,uid,uid,...args,offset)});
        }
        if(detail){
          const l=one(sql+' WHERE l.id=?',uid,uid,uid,label(data.id,100));
          if(!l)fail(404,'歌单不存在或已下架');
          return json({...l,songs:listSongs.all(l.id).map(publicSong)});
        }
        const lists=all(sql+' ORDER BY pin DESC,stars DESC,updated DESC LIMIT 60',uid,uid,uid);
        // Previous Workers builds still need inline tracks during a rolling upgrade.
        if(!data.summary)for(const l of lists)l.songs=listSongs.all(l.id).map(publicSong);
        if(me)Object.assign(me,{picks:picks.balance(uid)},one('SELECT p.nick,p.tag,p.ref,u.name AS login FROM users u JOIN public_users p ON p.id=u.id WHERE u.id=?',uid));
        const bands=all('SELECT b.id,b.name,b.owner=? AS mine FROM bands b JOIN members m ON m.band=b.id WHERE m.uid=?',uid,uid);
        for(const b of bands){
          if(data.summary){
            b.songCount=one('SELECT count(*) n FROM scores WHERE band=?',b.id).n;
            b.setCount=one('SELECT count(*) n FROM setlist WHERE band=?',b.id).n;
          }else b.songs=teamSongs(b.id,b.mine);
          b.people=all('SELECT name FROM members JOIN public_users ON public_users.id=uid WHERE band=?',b.id).map(x=>x.name);
          if(b.mine) b.invite=one('SELECT invite FROM bands WHERE id=?',b.id).invite;
        }
        const publications=all('SELECT local,id,name FROM lists WHERE owner=?',uid);
        return json({me:me??null,bands,lists,registration:access.registration(),roomsEnabled:!!roomPolicy.enabled,roomsAllowed:!!roomPolicy.enabled||!!me?.admin,roomVersion:roomPolicy.version,publications,...teams.details(me,bands),teams:true,support:true,notifications:true,bulletins:true,startupNote:bulletins.startup(),handles:true});
      }
      const {band,id}=data;
      if(action==='official')return json(official.get(me,data));
      if(action==='official-save')return json(await official.save(me,data,guard));
      if(action==='score-open'){
        take('open:'+principal,60,120);
        if(!library.visible(label(id,120)))return json({counted:false});
        const bucket=hash(principal+'|'+id);
        if(recentOpens.get(bucket)>now)return json({counted:false});
        if(recentOpens.size>=10000)recentOpens.delete(recentOpens.keys().next().value);
        recentOpens.set(bucket,now+300000);
        run('UPDATE catalog_detail SET clicks=clicks+1 WHERE song=?',id);
        monitor?.event('clicks');
        return json({counted:true});
      }
      if(action==='file'){
        check(typeof id==='string'&&id.length<=150);
        const item=library.get(id);
        if(item){
          if(!library.canOpen(uid,id)&&(!me?.admin||library.meta(item).unavailable))fail(404,'曲谱不可用');
          const stored=one('SELECT * FROM score_bytes WHERE sha=?',item.sha);
          const content=media.read('scores',stored);
          res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':content.length});
          return res.end(content);
        }
        const f=one(`SELECT sha,size,extension FROM score_assets JOIN score_bytes USING(sha) WHERE id=? AND (owner=? OR EXISTS(SELECT 1 FROM entries JOIN public_lists l ON list=l.id WHERE song=score_assets.id AND EXISTS(SELECT 1 FROM catalog WHERE active=1 AND sha=score_assets.sha))
          OR EXISTS(SELECT 1 FROM scores JOIN members USING(band) WHERE song=score_assets.id AND uid=?))`,id,uid,uid);
        if(!f) fail(404,'无法读取这份曲谱');
        const content=media.read('scores',f);
        res.writeHead(200,{'Content-Type':'application/octet-stream'});return res.end(content);
      }
      if(['edition-list','edition-read','edition-vote','edition-publish','edition-withdraw'].includes(action))
        return json(editions.handle(action,uid,data,now));
      if(action==='extra' || action==='extra-save'){
        const writing=action==='extra-save',sha=data.sha256;
        check(validHash(sha),'曲谱标识无效');
        let scope,item,editable=false;
        // Old clients still request a playlist snapshot. Never fall back to
        // another scope, even for a signed-in viewer or the owner of the list.
        if(data.list!==undefined){
          if(writing)fail(403,'公开歌单不保存精校');
          if(!one('SELECT 1 FROM entries JOIN public_lists l ON list=l.id WHERE list=? AND song=?',data.list,id))fail(404,'歌单里没有此谱');
          if(!library.visible(id)&&!one('SELECT 1 FROM score_assets a JOIN catalog c USING(sha) WHERE a.id=? AND c.active=1',id))fail(404,'曲谱未上架');
          checkSource(id,sha);
          return json({editable:false,digest:null,extra:null});
        }
        if(band){
          const access=one('SELECT b.owner,s.added FROM scores s JOIN bands b ON b.id=s.band JOIN members m ON m.band=b.id WHERE b.id=? AND s.song=? AND m.uid=?',band,id,uid);
          if(!access)fail(403,'无权查看该乐队曲谱');
          scope='band:'+band;item=id;
          editable=access.owner===uid || access.added===uid;
        }else{
          if(!uid)fail(401,'请先登录');
          if(data.account!==uid)fail(409,'账号已变化，请重新打开曲谱');
          scope='user:'+uid;item=sha;editable=true;
        }
        if(band)checkSource(id,sha);
        if(writing){
          if(!editable)fail(403,'无权更改该精校数据');
          const personal=scope==='user:'+uid;
          if(data.publication){
            check(personal&&data.extra,'只能发布个人精校');
            const saved=one('SELECT digest FROM extra_links WHERE scope=? AND song=?',scope,item);
            if((saved?.digest??null)!==data.publication.base)fail(409,'个人精校已在其他窗口更改，请重新打开曲谱');
          }
          let body=null;
          if(data.extra!==null){
            try{body=JSON.stringify(validateExtra(data.extra,sha));}
            catch{fail(400,'扩展数据无效或与原谱不一致');}
          }
          const size=body?Buffer.byteLength(body):0;
          transaction(()=>{
            if(personal&&body){
              const old=one('SELECT size FROM extra_links JOIN extra_data USING(digest) WHERE scope=? AND song=?',scope,item);
              checkCloudGrowth(uid,size-(old?.size??0));
            }
            run('DELETE FROM extra_links WHERE scope=? AND song=?',scope,item);
            if(body){
              const digest=hash(body);
              run('INSERT OR IGNORE INTO extra_data VALUES(?,?,?)',digest,body,size);
              run('INSERT INTO extra_links VALUES(?,?,?,?)',scope,item,sha,digest);
              if(personal){
                const title=typeof data.title==='string'?data.title.replace(/[\x00-\x1f]/g,' ').trim().slice(0,180):'';
                run('INSERT OR REPLACE INTO personal_reviews VALUES(?,?,?,?)',scope,item,title,now);
              }else limitBandReviews(scope);
              if(data.publication)editions.publish(uid,sha,digest,data.publication,now);
            }else if(personal)editions.remove(uid,sha);
            cleanExtras();
          });
          return json({ok:true,digest:body?hash(body):null});
        }
        const found=one('SELECT sha,body,digest FROM extra_links JOIN extra_data USING(digest) WHERE scope=? AND song=?',scope,item);
        if(found && found.sha!==sha)fail(409,'原谱内容已变化，无法套用精校。');
        return json({editable,digest:found?.digest??null,extra:found?JSON.parse(found.body):null});
      }
      if(!uid) fail(401,'请先登录');
      if(['startup-get','startup-publish','startup-withdraw','release-check','release-publish','release-withdraw','release-list','system-send'].includes(action))
        return json(bulletins.handle(action,uid,data,now));
      if(['pick-download','pick-history','pick-grant'].includes(action))return json(picks.handle(action,uid,data));
      if(['marker-list','marker-save','marker-delete','marker-open'].includes(action))return json(markers(action,me,data,now));
      if(action==='room-policy'){
        if(me.role!=='super')fail(403,'仅超级管理员可开关排练室');
        if(data.account!==uid)fail(409,'账号已变化，请刷新');
        check(typeof data.enabled==='boolean'&&Number.isSafeInteger(data.version));
        transaction(()=>{
          if(!run('UPDATE room_policy SET enabled=?,version=version+1 WHERE id=1 AND version=?',Number(data.enabled),data.version).changes)
            fail(409,'排练室设置已变化，请刷新');
          run('INSERT INTO decisions VALUES(?,?,?,?,?,?)',uid,'user',uid,'success',data.enabled?'开放排练室':'关闭排练室',now);
        });
        const wasClosed=!roomPolicy.enabled;
        roomPolicy=one('SELECT enabled,version FROM room_policy WHERE id=1');
        if(!roomPolicy.enabled){
          for(const [pass,issued] of roomPasses)if(!issued.staff)roomPasses.delete(pass);
        }
        // Also retire invalidated staff sessions before reopening public access.
        if(wasClosed||!roomPolicy.enabled)handler.restrictRooms?.();
        return json({enabled:!!roomPolicy.enabled,version:roomPolicy.version});
      }
      if(action==='room-pass'){
        if(!roomPolicy.enabled&&!me.admin)fail(403,'排练室暂未开放');
        check(data.account===uid,'登录账号已变化，请刷新页面');
        for(const [k,v] of roomPasses)if(v.until<=now)roomPasses.delete(k);
        if(roomPasses.size>=1024)fail(429,'请稍后再试');
        const pass=key();
        roomPasses.set(pass,{token,staff:me.admin,until:now+30000});
        return json({pass});
      }
      if(['signup-admin','signup-policy','signup-generate','signup-revoke'].includes(action))return json(access.signupAdmin(action,uid,data,now));
      if(['account-update','quota-update','quota-defaults'].includes(action))return json(access.manage(action,uid,data,now));
      if(action==='organize')return json(access.organize(uid,data));
      const result=mod.act(action,uid,data,now)??teams.act(action,uid,data,now);
      if(action==='admin'&&data.kind==='user'&&me.role==='super'){
        for(const row of result.items)row.picks=picks.balance(row.id);
      }
      if(result)return json(result);
      if(action==='password'){
        check(typeof data.current==='string'&&data.current.length<=128&&typeof data.next==='string'&&data.next.length>=8&&data.next.length<=128&&data.current!==data.next,'新密码需为不同的 8–128 个字符');
        take('password:'+uid,5,5);
        const u=one('SELECT * FROM users WHERE id=?',uid);
        if(!timingSafeEqual(await passwordDigest(data.current,u.salt),u.digest))fail(403,'当前密码不正确');
        const salt=key(),digest=await passwordDigest(data.next,salt);
        transaction(()=>{
          check(one('SELECT 1 FROM sessions WHERE token=? AND uid=?',token,uid)&&
            run('UPDATE users SET salt=?,digest=? WHERE id=? AND salt=?',salt,digest,uid,u.salt).changes,'账号已变化，请重新登录');
          run('DELETE FROM sessions WHERE uid=? AND token<>?',uid,token);
        });
        return json({ok:true});
      }
      if(action==='upload'){
        const meta=data;
        validateScore(raw,meta.ext,check);
        if(meta.account!==undefined&&meta.account!==uid)fail(409,'账号已变化，请刷新');
        const sha=hash(raw),fileId='asset:'+hash(uid+':'+sha);
        const level=meta.ext==='pdf'?0:one('SELECT level FROM ratings WHERE asset=?',fileId)?.level
          ||([1,2,3,4,5].includes(meta.difficulty)?meta.difficulty:await rater.rate(raw,meta.ext,sha));
        guard();
        transaction(()=>{
          cleanup(uid);
          if(!one('SELECT 1 FROM score_assets WHERE id=?',fileId)){
            const title=label(meta.title,150);
            checkCloudGrowth(uid,raw.length);
            const ext=one('SELECT extension FROM score_bytes WHERE sha=?',sha)?.extension??meta.ext;
            library.store(raw,ext,sha);
            run('INSERT INTO score_assets VALUES(?,?,?,?,?,?)',fileId,uid,title,meta.ext,sha,now+3600000);
          }
          if(meta.storeCloud===true){
            check(meta.account===uid,'账号已变化，请重试');
            library.pin(uid,fileId,now);
          }
          if(level)run('INSERT OR IGNORE INTO ratings VALUES(?,?)',fileId,level);
        });
        return json({id:fileId,sha256:sha});
      }
      const ownSong=x=>typeof x==='string' && (library.visible(x) || !!one('SELECT 1 FROM score_assets WHERE id=? AND owner=?',x,uid));
      if(action==='publish'){
        if(data.account!==undefined&&data.account!==uid)fail(409,'账号已变化，请刷新');
        const ids=data.songs;
        check(Array.isArray(ids) && ids.length>0 && ids.length<=100 && new Set(ids).size===ids.length && ids.every(ownSong),'请选择 1–100 首可分享的曲谱');
        for(const songId of ids)if(!library.visible(songId)&&!one('SELECT 1 FROM score_assets a JOIN catalog c USING(sha) WHERE a.id=? AND a.owner=? AND c.active=1',songId,uid))
          fail(403,'公开歌单只能包含已上架的曲谱。请先投稿，审核通过后再公开。');
        const local=label(data.local,100),name=label(data.name,80);
        const list=one('SELECT id FROM lists WHERE owner=? AND local=?',uid,local)?.id??key();
        check(!one("SELECT 1 FROM reviews WHERE kind='list' AND target=? AND state='hidden'",list),'歌单已被下架，请联系管理员');
        transaction(()=>{
          run('INSERT INTO lists VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,updated=excluded.updated',list,uid,local,name,now);
          run('DELETE FROM entries WHERE list=?',list);
          // Ignore legacy clients' extras, including on republication.
          ids.forEach((song,i)=>{
            run('INSERT INTO entries VALUES(?,?,?)',list,song,i);
            run('UPDATE score_assets SET pending=0 WHERE id=?',song);
          });
        });
        cleanup(uid);
      } else if(action==='unpublish'){
        if(!run('DELETE FROM lists WHERE owner=? AND id=?',uid,id).changes) fail(403,'只有发布者可以下架');
        cleanup(uid);
      } else if(action==='like'){
        check(one('SELECT id FROM public_lists WHERE id=?',id),'歌单已下架');
        if(data.like===true) run('INSERT OR IGNORE INTO likes VALUES(?,?)',id,uid);
        else run('DELETE FROM likes WHERE list=? AND uid=?',id,uid);
      } else if(action==='create'){
        const bid=key();
        run('INSERT INTO bands VALUES(?,?,?,?)',bid,label(data.name),uid,key().slice(0,16));
        run('INSERT INTO members VALUES(?,?)',bid,uid);
        return json({id:bid});
      } else if(action==='join'){
        const b=one('SELECT id FROM bands WHERE invite=?',label(data.invite).toLowerCase());
        if(!b) fail(404,'邀请码无效');
        run('INSERT OR IGNORE INTO members VALUES(?,?)',b.id,uid);
        run("UPDATE requests SET status='accepted' WHERE uid=? AND post IN (SELECT id FROM openings WHERE band=?)",uid,b.id);
        return json({id:b.id});
      } else {
        if(typeof band!=='string'||!one('SELECT 1 FROM members WHERE band=? AND uid=?',band,uid)) fail(403,'仅乐队成员可访问');
        if(action==='add'){
          check(ownSong(id),'请先上传曲谱');
          transaction(()=>{
            if(run('INSERT OR IGNORE INTO scores VALUES(?,?,?)',band,id,uid).changes){
              run('UPDATE score_assets SET pending=0 WHERE id=?',id);
              shareWithBand(uid,band,id,data.sha256);
              limitBandReviews('band:'+band);
            }
          });
        } else {
          const score=one('SELECT added FROM scores WHERE band=? AND song=?',band,id);
          if(!score) fail(404,'乐队中没有这份曲谱');
          if(action==='remove'){
            if(score.added!==uid && !one('SELECT 1 FROM bands WHERE id=? AND owner=?',band,uid)) fail(403,'仅添加者或队长可移除');
            transaction(()=>{
              for(const table of ['notes','configs','scores','stems','practice'])run('DELETE FROM '+table+' WHERE band=? AND song=?',band,id);
              run('DELETE FROM extra_links WHERE scope=? AND song=?','band:'+band,id);
            });
            cleanup(score.added);
          } else if(action==='stem'){
            const {track,at,speed,shift}=data;
            check(raw.length && Number.isInteger(track) && track>=0 && track<4096 && Number.isFinite(at) && at>=0 && at<=86400000 &&
              [.5,.75,1,1.25,1.5].includes(speed) && Number.isInteger(shift) && Math.abs(shift)<=12);
            validateAudio(raw);
            const existing=one('SELECT owner FROM stems WHERE band=? AND song=? AND track=?',band,id,track);
            if(existing && existing.owner!==uid)fail(409,'该轨道已有队友的录音');
            check(one('SELECT coalesce(sum(size),0) AS n FROM stems WHERE band=? AND NOT(song=? AND track=?)',band,id,track).n+raw.length<=128*1024*1024,'乐队录音已满');
            transaction(()=>{
              const item=media.put('recordings',raw,recordingExt(raw));
              run('DELETE FROM stems WHERE band=? AND song=? AND track=?',band,id,track);
              run('INSERT INTO stems VALUES(?,?,?,?,?,?,?,?,?,?,?)',band,id,track,uid,key(),at,speed,shift,item.sha,item.size,item.extension);
            });
          } else if(action==='stems'){
            return json(all('SELECT s.id,track,at,speed,shift,u.name AS owner,s.owner=? AS mine, EXISTS(SELECT 1 FROM bands WHERE id=s.band AND owner=?) AS captain FROM stems s JOIN public_users u ON s.owner=u.id WHERE band=? AND song=?',uid,uid,band,id));
          } else if(action==='stem-audio'){
            const clip=one('SELECT sha,size,extension FROM stems WHERE id=? AND band=? AND song=?',data.clip,band,id);
            if(!clip)fail(404,'乐队录音已删除');
            const audio=media.read('recordings',clip);
            res.writeHead(200,{'Content-Type':'application/octet-stream'});return res.end(audio);
          } else if(action==='stem-delete'){
            if(!run('DELETE FROM stems WHERE id=? AND band=? AND song=? AND (owner=? OR EXISTS(SELECT 1 FROM bands WHERE id=? AND owner=?))',data.clip,band,id,uid,band,uid).changes)fail(403,'仅队长或本人可删除录音');
          } else if(action==='note'){
            check(Number.isInteger(data.bar) && data.bar>=1 && data.bar<=100000,'请填写有效小节');
            run('INSERT INTO notes VALUES(?,?,?,?,?,?)',key(),band,id,uid,data.bar,label(data.body,300));
          } else if(action==='erase'){
            if(!run('DELETE FROM notes WHERE band=? AND song=? AND uid=? AND id=?',band,id,uid,data.note).changes) fail(403,'只能删除自己的标注');
          } else if(action==='sheet'){
            return json({config:JSON.parse(one('SELECT config FROM configs WHERE band=? AND song=? AND uid=?',band,id,uid)?.config??'null'),
              notes:all('SELECT n.id,bar,body,name,uid=? AS mine FROM notes n JOIN public_users u ON n.uid=u.id WHERE band=? AND song=? ORDER BY bar,n.rowid',uid,band,id)});
          } else if(action==='config'){
            check(!!data.config && typeof data.config==='object');
            run('INSERT OR REPLACE INTO configs VALUES(?,?,?,?)',band,id,uid,JSON.stringify(data.config));
          } else fail(404,'操作不存在');
        }
      }
      return json({ok:true});
    } catch(e) {
      if(e.retry)res.setHeader('Retry-After',String(e.retry));
      if(e instanceof SyntaxError||e instanceof URIError)return json({error:'参数格式错误'},400);
      if(!e.status)console.error('Hub request failed',path,e.code||e.name);
      json({error:e.status?e.message:'服务暂时不可用'},e.status??500);
    }
    finally{
      if(commit&&sensitive.has(action)&&![429,503].includes(statusCode)&&(actor||['login','register'].includes(action))){
        try{log.run(Date.now(),actor,action,statusCode,target);}catch{console.warn('操作日志暂不可写');}
      }
      if(res.statusCode!==401&&res.statusCode!==403&&['catalog-delete','withdraw-score','judge-score','cloud-remove','upload','publish','unpublish','stem','stem-delete','remove'].includes(path.slice(5))){
        try{media.collect();}catch{console.warn('媒体清理暂缓');}
      }
    }
  };
  handler.monitor=monitor;
  handler.monitorAccess=req=>{
    const row=one('SELECT u.id FROM sessions s JOIN users u ON u.id=s.uid WHERE s.token=? AND s.until>?',sessionToken(req),Date.now());
    if(!row)return 401;
    return access.policy(row.id).role==='super'&&!mod.banned(row.id)?200:403;
  };
  handler.roomsEnabled=()=>!!roomPolicy.enabled;
  handler.redeem=pass=>{
    const issued=roomPasses.get(pass);
    roomPasses.delete(pass);
    const now=Date.now();
    if(!issued||issued.until<=now)return null;
    const user=one('SELECT p.id,p.name FROM sessions s JOIN public_users p ON p.id=s.uid WHERE s.token=? AND s.until>?',issued.token,now);
    if(!user||mod.banned(user.id))return null;
    // The room token alone must not preserve staff access after logout or demotion.
    const staff=issued.staff&&mod.admin(user.id)?()=>!!one(
      'SELECT 1 FROM sessions WHERE token=? AND uid=? AND until>?',issued.token,user.id,Date.now()
    )&&!mod.banned(user.id)&&mod.admin(user.id):null;
    return {name:user.name,staff};
  };
  handler.close=()=>{monitor?.close();library.close();rater.close();db.close();};
  return handler;
}
