import {createHub} from '../hub.mjs';
import {DatabaseSync} from 'node:sqlite';
import {Readable} from 'node:stream';
import {createHash} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import assert from 'node:assert/strict';
const dir=mkdtempSync(join(tmpdir(),'rr-regrade-')),file=join(dir,'test.sqlite');
const account='a'.repeat(36),token='b'.repeat(64);
const open=()=>createHub(file,'',{RIFFROOM_ADMIN_IDS:account});
let hub=open();
function sql(fn){
  const db=new DatabaseSync(file);
  try{fn(db);}finally{db.close();}
}
sql(db=>{
  db.prepare("INSERT INTO users VALUES(?,'admin','',X'00')").run(account);
  db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(createHash('sha256').update(token).digest('hex'),account,Date.now()+300000);
});
async function call(path,data={},expected=200,bytes,anon=false){
  const headers={host:'localhost',origin:'http://localhost','x-riffroom':'1',cookie:anon?'':'riff_session='+token,
    'x-score':encodeURIComponent(JSON.stringify(data))};
  const req=Object.assign(Readable.from([bytes??Buffer.from(JSON.stringify(data))]),{headers,method:'POST',socket:{remoteAddress:'localhost'}});
  let result;
  const res={setHeader(){},writeHead(s){this.status=s;},end(x){result=x;}};
  await hub(req,res,'/hub/'+path);
  assert.equal(res.status,expected,path+' '+String(result).slice(0,100));
  return JSON.parse(result);
}
const status=()=>call('catalog-rating-status');
const item=async id=>(await call('catalog-admin',{id})).items[0];
const complete=async()=>{
  for(let i=0;i<80;i++){
    const s=await status();
    if(!s.running){assert.equal(s.total,s.done);return s;}
    await wait(100);
  }
  assert.fail('rating timeout');
};
const exam=readFileSync(new URL('../seed/piano-exercise-1.musicxml',import.meta.url));
const add=(title,i,difficulty=0)=>call('catalog-create',{title,difficulty,author:'测试',instrument:'钢琴',
  source:'test',active:true,confirmed:true,ext:'musicxml'},200,i===4?Buffer.from('<score-partwise version="4.0"><part-list/></score-partwise>'):Buffer.concat([exam,Buffer.from(' '.repeat(i))]));
const refs=(...rows)=>rows.map(({id,revision})=>({id,revision}));
const all={account,scope:'all',confirmed:true};
const selected=(...items)=>({scope:'selected',account,items:refs(...items)});
try{
  const a=await add('Auto',1),m=await add('Manual',2,4),h=await add('Unknown',3,3),bad=await add('Unavailable',4,2);
  assert.equal(a.rating.mode,'auto');assert.equal(m.rating.mode,'manual');
  assert.equal((await call('catalog',{id:a.id})).items[0].rating,undefined);
  assert.equal((await call('catalog-admin',{rating:'manual'})).total,3);
  await call('catalog-rating-status',{},403,null,true);
  await call('catalog-regrade',all,403,null,true);
  await call('catalog-accept-ratings',all,403,null,true);
  await call('catalog-regrade',{...all,confirmed:false},400);
  await call('catalog-regrade',selected(m),400);
  await call('catalog-regrade',selected(a,a),400);
  await call('catalog-regrade',selected({...a,revision:0}),409);
  const edit=await call('catalog-edit',{...a,active:true,title:'Renamed'});
  assert.equal(edit.rating.mode,'auto');
  // Simulate pre-migration rows, an older algorithm and a score with no playable notes.
  hub.close();hub=null;
  sql(db=>{
    db.prepare('DELETE FROM catalog_rating WHERE song IN (?,?)').run(h.id,bad.id);
    db.prepare("UPDATE catalog_rating SET attempt='old',version='old' WHERE song=?").run(a.id);
    db.prepare('UPDATE catalog SET difficulty=5 WHERE id=?').run(a.id);
  });
  hub=open();
  assert.equal((await status()).total,3);
  await call('catalog-regrade',all,409);
  hub.close();hub=null;hub=open();
  const done=await complete();
  assert.deepEqual([done.total,done.changed,done.failed,done.suggested],[3,1,1,1]);
  assert.equal((await item(a.id)).difficulty,1);
  assert.equal((await item(m.id)).difficulty,4);
  assert.equal((await item(bad.id)).difficulty,2);
  assert.equal((await call('catalog-admin',{rating:'failed'})).items[0].id,bad.id);
  const legacy=await item(h.id);
  assert.equal(legacy.difficulty,3);assert.equal(legacy.rating.suggestion,1);
  hub.close();hub=null;hub=open();
  assert.deepEqual(await status(),done,'unchanged version stays idle');
  const accept={account,confirmed:true,items:[{...refs(legacy)[0],suggestion:1}]};
  await call('catalog-accept-ratings',{...accept,confirmed:false},400);
  await call('catalog-accept-ratings',{...accept,items:[{...refs(legacy)[0],suggestion:3}]},409);
  await call('catalog-accept-ratings',accept);
  await call('catalog-accept-ratings',accept,409);
  assert.equal((await item(h.id)).rating.mode,'auto');
  assert.equal((await item(h.id)).difficulty,1);
  const fresh=await item(a.id);
  assert.equal((await call('catalog-regrade',selected(fresh))).total,1);
  const lock=await call('catalog-edit',{...fresh,difficulty:5,active:true});
  assert.equal(lock.rating.mode,'manual');
  assert.equal((await complete()).skipped,1);
  assert.equal((await item(a.id)).difficulty,5);
  const patch=(row,patch)=>call('catalog-batch',{account,items:refs(row),patch,confirmed:true});
  await patch(lock,{difficulty:0});
  await complete();
  const auto=await item(a.id);
  assert.equal(auto.rating.mode,'auto');assert.equal(auto.difficulty,1);
  await patch(auto,{difficulty:1});
  assert.equal((await item(a.id)).rating.mode,'manual','same-level manual override');
  const two=await add('Another',7);
  assert.equal((await call('catalog-regrade',selected(await item(h.id),two,m))).total,2);
  await complete();
  await patch(two,{state:'trash'});
  assert.equal((await call('catalog-regrade',all)).total,2);
  assert.equal((await complete()).failed,1);
  assert.equal((await item(m.id)).difficulty,4);
  // Paused queues survive restarts. Requests from another tab must not
  // control a later job or a different state of this job.
  for(let i=15;i<23;i++)await add('Grade '+i,i);
  const control=(op,s,code=200)=>call('catalog-regrade',{account,token:s.token,op,confirmed:op==='cancel'},code);
  const run=await call('catalog-regrade',all);
  await control('invalid',run,400);
  await call('catalog-regrade',{account,token:run.token,op:'pause'},403,null,true);
  await call('catalog-regrade',{account,token:run.token,op:'cancel'},400);
  const paused=await control('pause',run);
  assert.ok(paused.paused&&paused.running);
  await control('cancel',run,409);
  hub.close();hub=null;hub=open();
  await wait(300);
  assert.deepEqual(await status(),paused);
  const resumed=await control('resume',paused);
  assert.ok(!resumed.paused);
  let live=await status();
  for(let i=0;i<500&&live.done<4;i++){await wait(10);live=await status();}
  assert.ok(live.done>=4&&live.etaSeconds>0);
  const again=await control('pause',live);
  await wait(200);
  assert.deepEqual(await status(),again);
  const cancelled=await control('cancel',again);
  assert.equal(cancelled.cancelled,run.total-again.done);
  assert.equal(cancelled.done,again.done);
  assert.ok(!cancelled.running&&!cancelled.paused);
  await control('cancel',again,409);
  hub.close();hub=null;hub=open();
  assert.deepEqual(await status(),cancelled);
  const next=await call('catalog-regrade',all);
  await control('pause',resumed,409);
  hub.close();hub=null;
  sql(db=>db.exec("DROP TABLE rating_control; UPDATE catalog_rating SET attempt='old' WHERE song IN (SELECT song FROM rating_queue)"));
  hub=open();
  const migrated=await status();
  assert.ok(migrated.paused&&migrated.total===next.total);
  const stopped=await control('cancel',migrated);
  hub.close();hub=null;hub=open();
  assert.deepEqual(await status(),stopped);
  assert.equal((await item(m.id)).difficulty,4);
  await call('catalog-regrade',selected(await item(h.id)));
  assert.equal((await complete()).done,1);
  console.log('Pause, resume, estimate, stale requests, cancellation and upgrade passed');
  console.log('Upgrade, legacy suggestions, consent, auto refresh, locks, queue restart, failures and permissions passed');
}finally{hub?.close();rmSync(dir,{recursive:true,force:true});}
