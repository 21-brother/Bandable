import {buildLibrary} from '../tools/build-library.mjs';
import assert from 'node:assert/strict';
import {createViewMode} from '../web/support.js';

{
  const store=new Map();
  globalThis.sessionStorage={getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)};
  const manager=Object.freeze({id:'manager',admin:true,role:'admin'});
  const owner=Object.freeze({id:'owner',admin:true,role:'super'});
  const member=Object.freeze({id:'manager',admin:false,role:'member'});
  for(const user of [manager,owner]){
    const v=createViewMode();
    assert.equal(v.staff(user),true);
    assert(v.set(user,true));
    assert(!v.staff(user)&&v.preview(user));
    const reload=createViewMode();
    reload.sync(user);
    assert(reload.preview(user));
    assert(reload.set(user,false)&&reload.staff(user));
    assert(!createViewMode().preview(user));
  }
  const v=createViewMode();
  assert(!v.set(member,true)&&!v.set(null,false)&&!v.staff(member));
  for(const replacement of [owner,null,member]){
    v.set(manager,true);
    v.sync(replacement);
    assert(!v.preview(manager)&&!v.preview(replacement));
    assert(!store.size);
  }
  delete globalThis.sessionStorage;
  const memory=createViewMode();
  assert(memory.set(manager,true)&&memory.preview(manager));
}
import {Readable} from 'node:stream';
import {createHub} from '../hub.mjs';
import {createCaptcha} from '../captcha.mjs';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const dir=mkdtempSync(join(tmpdir(),'rr-mod-'));
const file=join(dir,'test.db');
let hub=createHub(file,'',{},createCaptcha({},{generate:()=> '01734'}));
const origin='http://127.0.0.1:18376';
const cookies={};
async function call(who,path,data={},status=200,blob){
  const raw=blob??Buffer.from(JSON.stringify(data));
  const headers={host:'127.0.0.1:18376',origin,'x-riffroom':'1',cookie:cookies[who]??'',
    'x-score':encodeURIComponent(JSON.stringify(data)),authorization:'Bearer '+who};
  const req=Object.assign(Readable.from([raw]),{headers,method:'POST',socket:{remoteAddress:'127.0.0.1'}});
  let result;
  const res={setHeader(k,v){if(k==='Set-Cookie')cookies[who]=v.split(';')[0];},writeHead(s){this.status=s;},end(x){result=x;}};
  await hub(req,res,'/hub/'+path);
  assert.equal(res.status,status,path+' '+result);
  return typeof result==='string'?JSON.parse(result):Buffer.from(result);
}
const password='example-'+Date.now();
async function signup(name,status){
  const {id:captchaId}=await call(name,'captcha');
  return call(name,'register',{name,password,captchaId,captchaCode:'01734'},status);
}
for(const name of ['A','B','C'])await signup(name,200);

const admin=(await call('A','home')).me.id;
const uid=(await call('B','home')).me.id;
hub.close();
hub=createHub(file,'',{RIFFROOM_ADMIN_IDS:admin});
try{
  assert((await call('A','home')).me.admin);
  await call('A','catalog-import',{preview:false,publish:true,confirmed:true},200,buildLibrary());
  await call('B','admin',{kind:'user'},403);
  await call('B','moderate',{kind:'user'},403);
  const {id:band}=await call('B','create',{name:'夜航'});
  await call('C','join',{invite:(await call('B','home')).bands[0].invite});
  await call('A','chat',{band},403);
  await call('C','notice',{band,body:'x'},403);
  await call('B','notice',{band,body:'周日'});
  for(let i=0;i<5;i++){
    const name='m'+i;
    await call('B','create',{name});
    const other=(await call('B','home')).bands.find(x=>x.name===name);
    await call('B','chat-send',{band:other.id,body:name});
  }
  const clock=Date.now;
  let elapsed=0;
  Date.now=()=>clock()+(elapsed+=2000);
  for(let i=0;i<32;i++)await call(i%2?'B':'C','chat-send',{band,body:String(i)});
  Date.now=clock;
  const chat=await call('C','chat',{band});
  assert.equal(chat.items.length,30);assert.equal(chat.items[0].body,'2');assert.equal(chat.notice,'周日');
  await call('C','leave',{band});await call('C','chat',{band},403);
  await call('B','post',{band,part:'Bass',body:'招募',mode:'线上'});
  await call('B','publish',{name:'test',local:'test',songs:['coast']});
  const decide=(kind,row,decision,status)=>call('A','moderate',{kind,target:row.id,previous:row.state,reason:'已核实',decision,updated:row.updated,name:row.name,detail:row.detail},status);
  for(const kind of ['list','post']){
    const first=async()=> (await call('A','admin',{kind})).items[0];
    const count=async()=>kind==='list'?(await call('C','home')).lists.length:(await call('C','board')).items.length;
    let item=await first();
    if(kind==='post'){
      assert.equal(await count(),0);
      await decide(kind,item,'approved');
      item=await first();
    }
    await call('C','feedback',{kind,target:item.id,body:'请审核'});
    assert.equal(await count(),1);await decide(kind,item,'hidden');assert.equal(await count(),0);
    await decide(kind,item,'approved',409);
    await decide(kind,await first(),'approved');assert.equal(await count(),1);
  }
  await call('B','feedback',{kind:'feedback',body:'建议'});
  const ticket=(await call('A','admin',{kind:'ticket'})).items.find(x=>x.kind==='feedback');
  await decide('ticket',ticket,'resolved');
  assert.equal((await call('B','my-feedback'))[0].reply,'已核实');
  const notifications=await call('B','notifications',{account:uid,extended:true});
  assert(notifications.items.some(r=>r.kind==='system'&&r.title==='反馈已处理'&&r.body.includes('已核实')));
  const read=await call('B','notifications-read',{account:uid,extended:true,through:notifications.through,systemThrough:notifications.systemThrough});
  assert.equal(read.unread,0);
  await decide('user',{id:admin,state:'active'},'banned',403);
  await decide('user',{id:uid,state:'active'},'banned');
  assert.equal((await call('B','home')).me,null);assert.equal((await call('C','home')).lists.length,0);
  await call('B','login',{name:'B',password},403);
  await decide('user',{id:uid,state:'banned'},'active');
  await call('B','login',{name:'B',password});
  assert.equal((await call('A','admin',{kind:'log'})).items.length,8);
  console.log('Chat trimming, membership, tickets, reviews, bans and audit passed');
}finally{hub.close();rmSync(dir,{recursive:true,force:true});}
