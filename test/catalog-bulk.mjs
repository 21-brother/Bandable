import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {setTimeout as wait} from 'node:timers/promises';
import {createHub} from '../hub.mjs';

const dir=mkdtempSync(join(tmpdir(),'bulk-score-')),path=join(dir,'test.sqlite');
const account='a'.repeat(36),other='b'.repeat(36),token='1'.repeat(36);
const hub=createHub(path,'',{RIFFROOM_ADMIN_IDS:account});
const db=new DatabaseSync(path);
const n=process.argv.includes('--large')?50000:640;
const counts=()=>db.prepare("SELECT count(*) n FROM catalog WHERE active=1 AND instrument='木吉他'").get().n;
async function call(action,body,status=200,auth=true){
  const headers={host:'127.0.0.1',origin:'http://127.0.0.1','x-riffroom':'1',cookie:auth?'riff_session='+token:''};
  const req=Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),{headers,method:'POST',socket:{remoteAddress:'127.0.0.1'}});
  let output,result;
  await hub(req,{setHeader(){},writeHead(s){result=s;},end(x){output=x;}},'/hub/'+action);
  assert.equal(result,status,action+' '+String(output).slice(0,120));
  return JSON.parse(output);
}
const bulk=(op,data={},status)=>call('catalog-bulk',{account,op,...data},status);
const filters={state:'draft',genre:'木吉他',source:'测试',difficulty:3,format:'gp',rating:'auto'};
const select=async(filters,total)=>bulk('select',{filters,total});
const start=(s,mode,data={},status)=>bulk('start',{token:s.token,mode,confirmed:true,...data},status);
let polls=0;
async function finish(job){
  for(let i=0;i<240&&job.running;i++){
    await wait(n>1000?200:30);
    const now=performance.now();
    const next=(await bulk('status')).job;
    assert.equal(next.id,job.id);
    assert(next.done>=job.done);
    if(next.running){
      const page=await call('catalog-admin',{limit:20,stats:true});
      assert.equal(page.bulkJob.id,job.id);
      polls++;
      maxQuery=Math.max(maxQuery,performance.now()-now);
    }
    job=next;
  }
  assert.equal(job.running,false);
  assert.equal(job.reason,'');
  assert.equal(job.done,job.total);
  assert.equal(job.changed+job.skipped+job.conflicts+job.failed,job.total);
  return job;
}
let maxQuery=0;
try{
  db.prepare("INSERT INTO users VALUES(?,?,?,?)").run(account,'测试管理员','fixture',Buffer.alloc(64));
  db.prepare("INSERT INTO handles VALUES(?,?,?,?,?)").run(account,'测试','测试','123456','demo');
  db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(createHash('sha256').update(token).digest('hex'),account,Date.now()+300000);
  db.exec(`BEGIN;
    CREATE TEMP TABLE nums AS WITH RECURSIVE seq(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM seq WHERE x<`+(n+2)+`) SELECT x FROM seq;
    INSERT INTO score_bytes SELECT printf('%064x',x),1,'gp' FROM nums;
    INSERT INTO catalog SELECT 't'||x,printf('%064x',x),'gp','曲目'||x,'甲',CASE WHEN x<=`+n+` THEN '木吉他' ELSE '钢琴' END,'测试',3,120,5,'摇滚',0,x,1 FROM nums;
    INSERT INTO catalog_rating(song,mode) SELECT id,'auto' FROM catalog;
    INSERT INTO artists VALUES ('a','甲','甲',NULL);
    INSERT INTO works(id,artist,title) SELECT id,'a',title FROM catalog;
    INSERT INTO editions SELECT id,id,0 FROM catalog;
    DELETE FROM work_pending;
    DELETE FROM catalog_dirty;
    COMMIT;`);
  await call('catalog',{limit:300},400,false);
  await call('catalog-admin',{limit:301},400);
  await call('catalog-bulk',{op:'select',account,filters},403,false);
  await bulk('select',{account:other,filters},409);
  await bulk('select',{filters:{typo:'木吉他'}},400);
  // Place one incomplete and one complete score in each publication state.
  await call('catalog-admin',{missing:'true'},400);
  db.exec(`UPDATE catalog SET tags='' WHERE id IN ('t1','t3','t5','t7');
    UPDATE catalog SET active=1 WHERE id IN ('t1','t2');
    UPDATE catalog_detail SET ever_live=1 WHERE song IN ('t5','t6');
    UPDATE catalog_detail SET trashed=1 WHERE song IN ('t7','t8');`);
  const ids=Array.from({length:8},(_,i)=>'t'+(i+1));
  for(const [state,first] of [['live','t1'],['draft','t3'],['unlisted','t5'],['trash','t7']]){
    const query={...filters,state,ids,stats:true};
    const full=await call('catalog-admin',query);
    assert.equal(full.stats.missingInState,1);
    assert.equal(full.total,2);
    const result=await call('catalog-admin',{...query,missing:true});
    assert.deepEqual(result.items.map(s=>s.id),[first]);
    assert.equal(result.total,1);
    assert.equal(result.stats.total,4);
    for(const key of ['live','draft','unlisted','trash'])assert.equal(result.stats[key],1);
  }
  const missingOnly=await call('catalog-admin',{missing:true,stats:true,limit:2});
  assert.equal(missingOnly.stats.missingInState,4);
  assert.equal(missingOnly.total,4);
  assert.equal(missingOnly.items.length,2);
  const selectedDraft=await select({...filters,missing:true},1);
  assert.equal(selectedDraft.total,1);
  assert.equal(selectedDraft.trash,0);
  assert.equal(selectedDraft.live,0);
  const selectedTrash=await select({...filters,state:'trash',missing:true},1);
  assert.equal(selectedTrash.trash,1);
  db.exec(`UPDATE catalog SET active=0,tags='摇滚' WHERE id IN ('t1','t2','t3','t5','t7');
    UPDATE catalog_detail SET ever_live=0,trashed=0 WHERE song IN ('t1','t2','t5','t6','t7','t8');
    DELETE FROM catalog_dirty;`);
  for(const limit of [20,100,300]){
    const r=await call('catalog-admin',{...filters,limit,stats:true});
    assert.equal(r.items.length,limit);
    assert.equal(r.total,n);
  }
  const t=performance.now();
  const snapshot=await select(filters,n);
  const prep=performance.now()-t;
  assert.equal(snapshot.total,n);
  assert(JSON.stringify(snapshot).length<400);
  await start(snapshot,'live',{confirmed:false},400);
  await start(snapshot,'delete',{},400);
  await start(snapshot,'live',{token:'wrong'},409);
  db.exec("UPDATE catalog SET instrument='木吉他',revision=2 WHERE id='t"+(n+1)+"'");
  const launched=await start(snapshot,'live');
  await start(snapshot,'live',{},409);
  const completed=await finish(launched.job);
  assert.equal(completed.changed,n);
  assert.equal(counts(),n);
  assert.equal(db.prepare("SELECT sum(active) n FROM catalog WHERE priority>?").get(n).n,0);
  assert.equal(db.prepare("SELECT count(*) n FROM catalog_dirty").get().n,1);
  assert.equal(db.prepare("SELECT count(*) n FROM catalog_log WHERE operation='batch'").get().n,n);
  if(n>1000)assert(polls>0);
  console.log('Bulk publish',{n,selectionMs:Math.round(prep),totalMs:Math.round(performance.now()-t),polls,maxQueryMs:Math.round(maxQuery)});
  const live=await select({state:'live'},n);
  const job=(await start(live,'unlisted')).job;
  await wait(10);
  const stopped=(await bulk('cancel',{id:job.id})).job;
  assert(!stopped.running&&stopped.done<n);
  await wait(35);
  assert.equal(counts(),n-stopped.changed);
  const again=await select({state:'live'},counts());
  db.exec("UPDATE catalog SET revision=revision+1 WHERE id='t"+n+"'");
  const result=await finish((await start(again,'trash')).job);
  assert.equal(result.conflicts,1);
  assert.equal(counts(),1);
  const restore=await select({state:'trash'},result.changed);
  assert.equal((await finish((await start(restore,'restore')).job)).changed,result.changed);
  const page=await call('catalog-admin',{state:'unlisted',limit:300});
  const items=page.items.map(({id,revision})=>({id,revision}));
  const edit=await bulk('start',{items,mode:'edit',patch:{difficulty:4},confirmed:true});
  assert.equal((await finish(edit.job)).changed,300);
  db.exec("UPDATE catalog SET author='待补充',revision=revision+1 WHERE id='t"+(n+1)+"'");
  const missing=await select({state:'draft'},2);
  assert.equal(missing.incomplete,1);
  const partial=await finish((await start(missing,'live')).job);
  assert.equal(partial.skipped,1);
  assert.equal(partial.changed,1);
  console.log('Bulk snapshot, isolation, cancel, stale revisions, restore, explicit selection and incomplete credits passed');
}finally{hub.close();db.close();rmSync(dir,{recursive:true,force:true});}
