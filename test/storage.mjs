import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,readdirSync,rmSync,renameSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {createHub} from '../hub.mjs';
import {initMedia,mediaRoot} from '../media.mjs';
import {createCaptcha} from '../captcha.mjs';

const dir=mkdtempSync(join(tmpdir(),'riffroom-storage-'));
const file=join(dir,'db.sqlite'),root=join(dir,'storage');
const score=Buffer.from('original GP bytes'),audio=Buffer.from('OggSfixture');
const sha=data=>createHash('sha256').update(data).digest('hex');
const path=(kind,bytes,ext)=>join(root,kind,sha(bytes).slice(0,2),sha(bytes)+'.'+ext);
const gp=path('scores',score,'gp'),record=path('recordings',audio,'ogg');
function legacy(file,corrupt=false){
  const db=new DatabaseSync(file);
  db.exec(`
    CREATE TABLE score_bytes(sha TEXT PRIMARY KEY,data BLOB NOT NULL);
    CREATE TABLE score_assets(id TEXT PRIMARY KEY,owner TEXT NOT NULL,title TEXT,ext TEXT,sha TEXT NOT NULL REFERENCES score_bytes(sha),pending INTEGER DEFAULT 0);
    CREATE TABLE stems(band TEXT,song TEXT,track INTEGER,owner TEXT,id TEXT UNIQUE,at REAL,speed REAL,shift INTEGER,bytes BLOB,PRIMARY KEY(band,song,track));`);
  db.prepare('INSERT INTO score_bytes VALUES(?,?)').run(sha(score),corrupt?audio:score);
  for(const id of ['a','b']){
    db.prepare("INSERT INTO score_assets VALUES(?,?,'title','gp',?,0)").run(id,id,sha(score));
    db.prepare("INSERT INTO stems VALUES('band',?,1,'a',?,0,1,0,?)").run(id,id,audio);
  }
  db.close();
}
try{
  legacy(file);
  createHub(file).close();
  const backups=()=>readdirSync(dir).filter(x=>x.endsWith('.bak'));
  assert.equal(backups().length,1);
  const old=new DatabaseSync(join(dir,backups()[0]),{readOnly:true});
  assert.deepEqual(Buffer.from(old.prepare('SELECT data FROM score_bytes').get().data),score);
  old.close();
  assert.deepEqual(readFileSync(gp),score);
  assert.deepEqual(readFileSync(record),audio);
  createHub(file).close();
  assert.equal(backups().length,1);
  const db=new DatabaseSync(file);
  const store=initMedia(db,file);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  assert.equal(db.prepare('SELECT count(*) n FROM score_assets JOIN score_bytes USING(sha)').get().n,2);
  assert(!db.prepare("SELECT 1 FROM pragma_table_info('score_bytes') WHERE name='data'").get());
  assert(!db.prepare("SELECT 1 FROM pragma_table_info('stems') WHERE name='bytes'").get());
  const meta=db.prepare("SELECT * FROM stems WHERE id='a'").get();
  assert.deepEqual(store.read('recordings',meta),audio);
  db.exec("DELETE FROM stems WHERE id='a'");
  store.collect();assert(existsSync(record));
  db.exec('DELETE FROM stems');store.collect();assert(!existsSync(record));
  writeFileSync(gp,Buffer.alloc(score.length));
  assert.throws(()=>store.read('scores',db.prepare('SELECT * FROM score_bytes').get()),e=>e.status===503);
  writeFileSync(gp,score);
  db.close();
  renameSync(gp,gp+'.offline');
  assert.throws(()=>createHub(file));
  renameSync(gp+'.offline',gp);
  renameSync(root,join(dir,'offline'));
  assert.throws(()=>createHub(file));assert(!existsSync(root));
  renameSync(join(dir,'offline'),root);
  assert.throws(()=>createHub(file,'',{RIFFROOM_STORAGE:dir}));
  createHub(file).close();
  const bad=join(dir,'bad');
  mkdirSync(bad);
  const damaged=join(bad,'legacy.db');
  legacy(damaged,true);
  assert.throws(()=>createHub(damaged),/校验失败/);
  const retained=new DatabaseSync(damaged);
  assert.equal(retained.prepare('SELECT count(bytes) n FROM stems').get().n,2);
  assert.equal(retained.prepare('SELECT count(data) n FROM score_bytes').get().n,1);
  retained.prepare('UPDATE score_bytes SET data=?').run(score);
  retained.close();
  createHub(damaged).close();
  const custom={RIFFROOM_LOCATION:'custom',RIFFROOM_FOLDER:bad,TRIM_DATA_ACCESSIBLE_PATHS:bad};
  assert.equal(mediaRoot(file,custom),join(bad,'Riffroom'));
  assert.throws(()=>mediaRoot(file,{...custom,RIFFROOM_FOLDER:dir}));
  assert.equal(mediaRoot(file,{RIFFROOM_LOCATION:'share',TRIM_DATA_SHARE_PATHS:bad}),join(bad,'Riffroom'));
  console.log('Legacy migration, rollback, backup, deduplication, integrity, GC and location checks passed.');
}finally{rmSync(dir,{recursive:true,force:true});}

let now=1;
const local=createCaptcha({},{clock:()=>now,generate:()=> '01234'});
const answer={captchaId:local.issue('loopback').id,captchaCode:'01234'};
now+=180001;
await assert.rejects(local.verify(answer),e=>e.status===400);
for(let i=0;i<40;i++)local.issue('loopback');
assert.throws(()=>local.issue('loopback'),e=>e.status===429);
const env={RIFFROOM_TURNSTILE_SITE:'site',RIFFROOM_TURNSTILE_SECRET:'private'};
const hostname='music.example.com';
let result={success:true,hostname,action:'register'};
const turn=createCaptcha(env,{request:async(url,options)=>{
  assert.equal(url,'https://challenges.cloudflare.com/turnstile/v0/siteverify');
  assert.equal(options.body.get('secret'),'private');
  assert.match(options.body.get('response'),/^sample/);
  return Response.json(result);
}});
assert.deepEqual(turn.issue('peer'),{type:'turnstile',siteKey:'site'});
await assert.rejects(turn.verify(answer,hostname));
const data={turnstileToken:'sample'};
await turn.verify(data,hostname);
await assert.rejects(turn.verify(data,hostname),/重新完成/);
await assert.rejects(turn.verify({turnstileToken:'sample2'},'other.example.com'),/验证失败/);
result.action='login';await assert.rejects(turn.verify({turnstileToken:'sample3'},hostname),/验证失败/);
result={success:false};await assert.rejects(turn.verify({turnstileToken:'sample4'},hostname),/验证失败/);
assert.throws(()=>createCaptcha({RIFFROOM_TURNSTILE_SITE:'site'}).issue('peer'));
console.log('Expiry, rate limits and Turnstile host, action and token validation passed.');
