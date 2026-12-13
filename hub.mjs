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
const originals=new Set(['coast','train','sunset','tide','pine','Canon_in_D','Fur_Elise_Easy_Piano','Erik_Satie_-_Gymnopedie_No.1']);
async function read(req,max) {
  const chunks=[];
  let size=0;
  for await(const chunk of req) {
    size+=chunk.length;
    if(size>max) fail(413,'文件或请求过大');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
export function createHub(file,publicOrigin='',env={},captcha=createCaptcha(env)){
  if(file!==':memory:') mkdirSync(dirname(file),{recursive:true});
  const db=new DatabaseSync(file);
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
  const attempts=new Map();
  const transaction=fn=>{
    db.exec('BEGIN IMMEDIATE');
    try { fn();db.exec('COMMIT'); } catch(e) {db.exec('ROLLBACK');throw e;}
  };
  const teams=createTeams({db,one,all,run,transaction,fail,check,label,key,cleanup,media});
  let nextPurge=0;
  function song(id,scope) {
    const meta=originals.has(id)?{id}:one('SELECT id,title,ext,level AS difficulty FROM score_assets LEFT JOIN ratings ON asset=id WHERE id=?',id);
    if(!meta)return null;
    return {...meta,reviewed:!!one('SELECT 1 FROM extra_links WHERE scope=? AND song=?',scope,id)};
  }
  function checkSource(id,sha){
    check(validHash(sha),'曲谱标识无效');
    if(!originals.has(id))check(!!one("SELECT 1 FROM score_assets WHERE id=? AND sha=? AND ext!='pdf'",id,sha),'原谱不匹配');
  }
  function cleanExtras(){
    run('DELETE FROM extra_data WHERE NOT EXISTS(SELECT 1 FROM extra_links l WHERE l.digest=extra_data.digest)');
  }
  function cleanup(owner){
    run('DELETE FROM score_assets WHERE owner=? AND pending<? AND id NOT IN (SELECT song FROM entries UNION SELECT song FROM scores)',owner,Date.now());
    run('DELETE FROM score_bytes WHERE NOT EXISTS(SELECT 1 FROM score_assets a WHERE a.sha=score_bytes.sha)');
    cleanExtras();
  }
  function limitScope(scope){
    check(one('SELECT COALESCE(SUM(size),0) AS n FROM extra_links JOIN extra_data USING(digest) WHERE scope=?',scope).n<=64*1024*1024,'当前精校数据超过 64 MB');
  }
  // Explicit publication keeps a reference to the approved data. Editing a
  // private annotation cannot transparently change what other people see.
  function share(uid,scope,id,sha){
    if(!sha)return;
    checkSource(id,sha);
    run('INSERT INTO extra_links SELECT ?,?,?,digest FROM extra_links WHERE scope=? AND song=?',
        scope,id,sha,'user:'+uid,sha);
  }
  const handler=async (req,res,path)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    const json=(data,status=200)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(data));};
    try {
      const origin=publicOrigin||((req.socket.encrypted?'https://':'http://')+req.headers.host);
      const allowed=req.headers.origin===origin;
      if(req.method!=='POST' || req.headers['x-riffroom']!=='1' || !allowed) fail(403,'请从乐队有谱页面操作');
      const secure=req.headers.origin.startsWith('https://');
      const action=path.slice(5);
      const raw=await read(req,action==='upload'?12*1024*1024:action==='stem'?16*1024*1024:action==='extra-save'?maxExtra+2048:32768);
      const data=action==='upload'|| action==='stem'?JSON.parse(decodeURIComponent(req.headers['x-score']||'{}')):JSON.parse(raw.toString()||'{}');
      const now=Date.now();
      if(now>=nextPurge){teams.purge(now);nextPurge=now+3600000;}
      const token=hash(/(?:^|;\s*)riff_session=([a-f0-9]+)/.exec(req.headers.cookie??'')?.[1]??'');
      const me=one('SELECT id,name FROM users JOIN sessions ON uid=id WHERE token=? AND until>?',token,now);
      const uid=me?.id??'';
      const cookie=(t,age)=>res.setHeader('Set-Cookie','riff_session='+t+'; Path=/api/v1/hub/; Max-Age='+age+'; HttpOnly; SameSite=Strict'+(secure?'; Secure':''));
      if(action==='captcha')return json(captcha.issue(req.socket.remoteAddress));
      if(action==='register'||action==='login'){
        const host=new URL(origin).hostname;
        if(!secure && (!['127.0.0.1','localhost','[::1]'].includes(host) || !['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)))
          fail(403,'登录需使用 HTTPS 或本机地址，访客仍可排练');
        const name=label(data.name,24);
        check(typeof data.password==='string' && data.password.length>=8 && data.password.length<=128,'密码需为 8–128 个字符');
        for(const [k,v] of attempts) if(v.until<now) attempts.delete(k);
        const ip=req.socket.remoteAddress;
        const a=attempts.get(ip)??{until:now+60000,count:0};
        attempts.set(ip,a);
        if(++a.count>20) fail(429,'请稍后再试');
        if(action==='register')await captcha.verify(data,new URL(origin).hostname);
        const user=one('SELECT * FROM users WHERE name=?',name);
        const salt=user?.salt??key();
        const digest=await derive(data.password,salt,64,{N:32768,r:8,p:3,maxmem:64*1024*1024});
        let id=user?.id;
        if(action==='register'){
          id=key();
          if(!run('INSERT OR IGNORE INTO users VALUES(?,?,?,?)',id,name,salt,digest).changes) fail(409,'该昵称已被注册');
        } else if(!user || !timingSafeEqual(digest,user.digest)) fail(401,'昵称或密码错误');
        const t=key();
        run('DELETE FROM sessions WHERE until<=? OR token=?',now,token);
        run('INSERT INTO sessions VALUES(?,?,?)',hash(t),id,now+604800000);
        cookie(t,604800);
        return json({ok:true});
      }
      if(action==='logout'){run('DELETE FROM sessions WHERE token=?',token);cookie('',0);return json({ok:true});}
      if(action==='board')return json(teams.board(uid,data));
      if(action==='home'){
        const lists=all(`SELECT l.id,l.name,u.name AS author,l.owner=? AS mine,
          CASE WHEN l.owner=? THEN l.local END AS local,
          (SELECT count(*) FROM likes WHERE list=l.id) AS stars,
          EXISTS(SELECT 1 FROM likes WHERE list=l.id AND uid=?) AS liked
          FROM lists l JOIN users u ON l.owner=u.id ORDER BY stars DESC,updated DESC LIMIT 60`,uid,uid,uid);
        for(const l of lists) l.songs=all('SELECT song FROM entries WHERE list=? ORDER BY pos',l.id).map(x=>song(x.song,'list:'+l.id));
        const bands=all('SELECT b.id,b.name,b.owner=? AS mine FROM bands b JOIN members m ON m.band=b.id WHERE m.uid=?',uid,uid);
        for(const b of bands){
          b.songs=all('SELECT song,added FROM scores WHERE band=? ORDER BY rowid DESC',b.id).map(x=>({...song(x.song,'band:'+b.id),removable:!!b.mine || x.added===uid}));
          b.people=all('SELECT name FROM members JOIN users ON users.id=uid WHERE band=?',b.id).map(x=>x.name);
          if(b.mine) b.invite=one('SELECT invite FROM bands WHERE id=?',b.id).invite;
        }
        const publications=all('SELECT local,id,name FROM lists WHERE owner=?',uid);
        return json({me:me??null,bands,lists,publications,...teams.details(me,bands),teams:true});
      }
      const {band,id}=data;
      if(action==='file'){
        const f=one(`SELECT sha,size,extension FROM score_assets JOIN score_bytes USING(sha) WHERE id=? AND (owner=? OR EXISTS(SELECT 1 FROM entries WHERE song=score_assets.id)
          OR EXISTS(SELECT 1 FROM scores JOIN members USING(band) WHERE song=score_assets.id AND uid=?))`,id,uid,uid);
        if(!f) fail(404,'无法读取这份曲谱');
        const content=media.read('scores',f);
        res.writeHead(200,{'Content-Type':'application/octet-stream'});return res.end(content);
      }
      if(action==='extra' || action==='extra-save'){
        const writing=action==='extra-save',sha=data.sha256;
        check(validHash(sha),'曲谱标识无效');
        let scope,item,editable=false;
        if(data.list){
          if(!one('SELECT 1 FROM entries WHERE list=? AND song=?',data.list,id))fail(404,'歌单里没有此谱');
          scope='list:'+data.list;item=id;
        }else if(band){
          const access=one('SELECT b.owner,s.added FROM scores s JOIN bands b ON b.id=s.band JOIN members m ON m.band=b.id WHERE b.id=? AND s.song=? AND m.uid=?',band,id,uid);
          if(!access)fail(403,'无权查看该乐队曲谱');
          scope='band:'+band;item=id;
          editable=access.owner===uid || access.added===uid;
        }else{
          if(!uid)fail(401,'请先登录');
          if(data.account!==uid)fail(409,'账号已变化，请重新打开曲谱');
          scope='user:'+uid;item=sha;editable=true;
        }
        if(data.list || band)checkSource(id,sha);
        if(writing){
          if(!editable)fail(403,'无权更改该精校数据');
          let body=null;
          if(data.extra!==null){
            try{body=JSON.stringify(validateExtra(data.extra,sha));}
            catch{fail(400,'扩展数据无效或与原谱不一致');}
          }
          transaction(()=>{
            run('DELETE FROM extra_links WHERE scope=? AND song=?',scope,item);
            if(body){
              const digest=hash(body);
              run('INSERT OR IGNORE INTO extra_data VALUES(?,?,?)',digest,body,Buffer.byteLength(body));
              run('INSERT INTO extra_links VALUES(?,?,?,?)',scope,item,sha,digest);
              limitScope(scope);
            }
            cleanExtras();
          });
          return json({ok:true});
        }
        const found=one('SELECT sha,body FROM extra_links JOIN extra_data USING(digest) WHERE scope=? AND song=?',scope,item);
        if(found && found.sha!==sha)fail(409,'原谱内容已变化，无法套用精校。');
        return json({editable,extra:found?JSON.parse(found.body):null});
      }
      if(!uid) fail(401,'请先登录');
      const result=teams.act(action,uid,data,now);
      if(result)return json(result);
      if(action==='password'){
        check(typeof data.current==='string'&&data.current.length<=128&&typeof data.next==='string'&&data.next.length>=8&&data.next.length<=128&&data.current!==data.next,'新密码需为不同的 8–128 个字符');
        const counter=attempts.get(uid)??{count:0,until:now+60000};
        if(counter.until<now){counter.count=0;counter.until=now+60000;}
        attempts.set(uid,counter);
        if(++counter.count>5)fail(429,'请稍后重试');
        const u=one('SELECT * FROM users WHERE id=?',uid);
        const opts={N:32768,r:8,p:3,maxmem:64*1024*1024};
        if(!timingSafeEqual(await derive(data.current,u.salt,64,opts),u.digest))fail(403,'当前密码不正确');
        const salt=key(),digest=await derive(data.next,salt,64,opts);
        transaction(()=>{
          check(one('SELECT 1 FROM sessions WHERE token=? AND uid=?',token,uid)&&
            run('UPDATE users SET salt=?,digest=? WHERE id=? AND salt=?',salt,digest,uid,u.salt).changes,'账号已变化，请重新登录');
          run('DELETE FROM sessions WHERE uid=? AND token<>?',uid,token);
        });
        return json({ok:true});
      }
      if(action==='upload'){
        const meta=data;
        check(raw.length && ['gp','gp3','gp4','gp5','gpx','mxl','xml','musicxml','pdf'].includes(meta.ext),'曲谱格式无效');
        const sha=hash(raw),fileId='asset:'+hash(uid+':'+sha);
        transaction(()=>{
          cleanup(uid);
          if(!one('SELECT 1 FROM score_assets WHERE id=?',fileId)){
            const title=label(meta.title,150);
            check(one('SELECT coalesce(sum(size),0) AS n FROM score_assets JOIN score_bytes USING(sha) WHERE owner=?',uid).n+raw.length<=128*1024*1024,'已达到 128 MB 账号曲谱空间上限');
            const ext=one('SELECT extension FROM score_bytes WHERE sha=?',sha)?.extension??meta.ext;
            media.put('scores',raw,ext,sha);
            run('INSERT OR IGNORE INTO score_bytes VALUES(?,?,?)',sha,raw.length,ext);
            run('INSERT INTO score_assets VALUES(?,?,?,?,?,?)',fileId,uid,title,meta.ext,sha,now+3600000);
          }
          if(meta.ext!=='pdf'&&[1,2,3,4,5].includes(meta.difficulty))run('INSERT OR IGNORE INTO ratings VALUES(?,?)',fileId,meta.difficulty);
        });
        return json({id:fileId,sha256:sha});
      }
      const ownSong=x=>typeof x==='string' && (originals.has(x) || !!one('SELECT 1 FROM score_assets WHERE id=? AND owner=?',x,uid));
      if(action==='publish'){
        const ids=data.songs;
        check(Array.isArray(ids) && ids.length>0 && ids.length<=100 && new Set(ids).size===ids.length && ids.every(ownSong),'请选择 1–100 首可分享的曲谱');
        const local=label(data.local,100),name=label(data.name,80);
        const list=one('SELECT id FROM lists WHERE owner=? AND local=?',uid,local)?.id??key();
        transaction(()=>{
          run('INSERT INTO lists VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,updated=excluded.updated',list,uid,local,name,now);
          run('DELETE FROM entries WHERE list=?',list);
          const scope='list:'+list;
          run('DELETE FROM extra_links WHERE scope=?',scope);
          ids.forEach((song,i)=>{
            run('INSERT INTO entries VALUES(?,?,?)',list,song,i);
            run('UPDATE score_assets SET pending=0 WHERE id=?',song);
            share(uid,scope,song,data.extras?.[song]);
          });
          limitScope(scope);
        });
        cleanup(uid);
      } else if(action==='unpublish'){
        if(!run('DELETE FROM lists WHERE owner=? AND id=?',uid,id).changes) fail(403,'只有发布者可以下架');
        run('DELETE FROM extra_links WHERE scope=?','list:'+id);
        cleanup(uid);
      } else if(action==='like'){
        check(one('SELECT id FROM lists WHERE id=?',id),'歌单已下架');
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
              share(uid,'band:'+band,id,data.sha256);
              limitScope('band:'+band);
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
            const existing=one('SELECT owner FROM stems WHERE band=? AND song=? AND track=?',band,id,track);
            if(existing && existing.owner!==uid)fail(409,'该轨道已有队友的录音');
            check(one('SELECT coalesce(sum(size),0) AS n FROM stems WHERE band=? AND NOT(song=? AND track=?)',band,id,track).n+raw.length<=128*1024*1024,'乐队录音已满');
            transaction(()=>{
              const item=media.put('recordings',raw,recordingExt(raw));
              run('DELETE FROM stems WHERE band=? AND song=? AND track=?',band,id,track);
              run('INSERT INTO stems VALUES(?,?,?,?,?,?,?,?,?,?,?)',band,id,track,uid,key(),at,speed,shift,item.sha,item.size,item.extension);
            });
          } else if(action==='stems'){
            return json(all('SELECT s.id,track,at,speed,shift,u.name AS owner,s.owner=? AS mine, EXISTS(SELECT 1 FROM bands WHERE id=s.band AND owner=?) AS captain FROM stems s JOIN users u ON s.owner=u.id WHERE band=? AND song=?',uid,uid,band,id));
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
              notes:all('SELECT n.id,bar,body,name,uid=? AS mine FROM notes n JOIN users u ON n.uid=u.id WHERE band=? AND song=? ORDER BY bar,n.rowid',uid,band,id)});
          } else if(action==='config'){
            check(!!data.config && typeof data.config==='object');
            run('INSERT OR REPLACE INTO configs VALUES(?,?,?,?)',band,id,uid,JSON.stringify(data.config));
          } else fail(404,'操作不存在');
        }
      }
      return json({ok:true});
    } catch(e) {json({error:e.status?e.message:'请求失败，请检查输入'},e.status??400);}
    finally{
      if(['upload','publish','unpublish','stem','stem-delete','remove'].includes(path.slice(5))){
        try{media.collect();}catch{console.warn('媒体清理暂缓');}
      }
    }
  };
  handler.close=()=>db.close();
  return handler;
}
