import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {createBackend} from '../api.mjs';
import worker from '../worker/index.mjs';


const site='https://practice.example.org';
const server=createBackend({env:{RIFFROOM_ORIGIN:site,RIFFROOM_DB:':memory:'}});
server.listen(0,'127.0.0.1');
await once(server,'listening');
const origin='http://127.0.0.1:'+server.address().port;
const env={FRONTEND_ORIGIN:site,BACKEND_ORIGIN:'https://api.example.org:16666'};
const hdr={'x-riffroom':'1',origin:site};
const post=(path,body={},headers={})=>fetch(origin+'/api/v1/'+path,
  {method:'POST',headers:{...hdr,...headers},body:body instanceof Uint8Array?body:JSON.stringify(body)});
try{
  const discover=(path,method='GET',config=env)=>worker.fetch(new Request(site+path,{method}),config);
  const discovery=await discover('/api/config');
  assert.deepEqual(await discovery.json(),{apiBase:env.BACKEND_ORIGIN+'/api/v1',mode:'direct',apiVersion:1});
  const dual={...env,LAN_BACKEND_ORIGIN:'https://lan.example.org:16666'};
  const lanPath='/api/config?backend=lan';
  const local=await discover(lanPath,'GET',dual);
  assert.equal(local.headers.get('cache-control'),'no-store');
  assert.deepEqual(await local.json(),{apiBase:dual.LAN_BACKEND_ORIGIN+'/api/v1',mode:'direct',apiVersion:1,backend:'lan'});
  assert.equal((await (await discover('/api/config','GET',dual)).json()).apiBase,env.BACKEND_ORIGIN+'/api/v1');
  for(const query of ['backend=unknown','backend=https://elsewhere.example','backend=lan&backend=lan','backend=lan&url=x'])
    assert.equal((await discover('/api/config?'+query,'GET',dual)).status,404);
  assert.equal((await discover(lanPath,'POST',dual)).status,405);
  assert.equal((await discover(lanPath,'GET',{...dual,FRONTEND_ORIGIN:'https://other.example.org'})).status,403);
  for(const base of [undefined,'http://192.168.1.10:18377',site,'https://u@lan.example.org','https://lan.example.org/api'])
    assert.equal((await discover(lanPath,'GET',{...dual,LAN_BACKEND_ORIGIN:base})).status,503);
  assert.equal((await discover('/api/v1/hub/home','POST')).status,404);
  assert.equal((await discover('/api/config','POST')).status,405);
  for(const base of ['http://api.example.org',site,'https://username@api.example.org','https://api.example.org/test'])
    assert.equal((await discover('/api/config','GET',{...env,BACKEND_ORIGIN:base})).status,503);
  const preflight=async (from,headers)=>fetch(origin+'/api/v1/rooms/create',{method:'OPTIONS',headers:{
    origin:from,'access-control-request-method':'POST','access-control-request-headers':headers}});
  const ack=await preflight(site,'X-Riffroom, Authorization, X-Score, Content-Type');
  assert.equal(ack.status,204);
  assert.equal(ack.headers.get('access-control-allow-origin'),site);
  assert.equal(ack.headers.get('access-control-allow-credentials'),'true');
  assert.equal((await preflight('https://other.example.org','X-Riffroom')).status,403);
  assert.equal((await preflight(site,'X-Riffroom-Key')).status,403);
  assert.equal((await fetch(origin+'/index.html')).status,404);
  assert.equal((await post('hub/home',{},{origin:'https://wrong.example.org'})).status,403);
  assert.equal((await post('hub/home',{},{'x-riffroom':''})).status,403);
  assert.equal((await post('hub/home?target=https://another.example')).status,404);
  const result=await post('hub/register',{name:'test',password:randomBytes(12).toString('hex')});
  assert.equal(result.status,200);
  const cookie=result.headers.get('set-cookie');
  for(const field of ['Path=/api/v1/hub/','HttpOnly','SameSite=Strict','Secure'])assert(cookie.includes(field));
  const auth={cookie:cookie.split(';')[0]};
  assert.equal((await (await post('hub/home',{},auth)).json()).me.name,'test');
  const bytes=new Uint8Array([1,2,3,4,5]);
  const upload=await post('hub/upload',bytes,{...auth,'x-score':encodeURIComponent(JSON.stringify({ext:'gp',title:'私有谱'}))});
  const ref=await upload.json();
  const file=await post('hub/file',ref,auth);
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()),bytes);
  const account=(await (await post('hub/home',{},auth)).json()).me.id;
  const {sha256,id}=ref;
  const extra={sha256,ext:'gp',keys:[{start:0,fifths:0,minor:false}],timeline:[{duration:3840,spans:[]}],
    density:[[0,0,0,0]],sections:[{start:0,name:'开场'}]};
  const save=(scope,extra)=>post('hub/extra-save',{...scope,sha256,extra},auth);
  const get=async(scope,h)=> (await post('hub/extra',{sha256,...scope},h)).json();
  assert.equal((await save({account},extra)).status,200);
  assert.equal((await save({account},{...extra,sha256:'a'.repeat(64)})).status,400);
  assert.equal((await get({account},auth)).extra.sections[0].name,'开场');
  assert.equal((await post('hub/extra',{account,sha256})).status,401);
  const team=await (await post('hub/create',{name:'测试乐队'},auth)).json();
  const band={band:team.id,id};
  assert.equal((await post('hub/add',{...band,sha256},auth)).status,200);
  assert.equal((await post('hub/extra',{...band,sha256})).status,403);
  assert.equal((await post('hub/file',ref)).status,404);
  assert.equal((await post('hub/publish',{local:'review',name:'精校歌单',songs:[id],extras:{[id]:sha256}},auth)).status,200);
  const list=(await (await post('hub/home')).json()).lists[0];
  assert.equal(list.songs[0].reviewed,true);
  const published={list:list.id,id};
  assert.equal((await save(published,null)).status,403);
  assert.equal((await save({account},null)).status,200);
  assert.equal((await get({account},auth)).extra,null);
  assert.equal((await get(band,auth)).extra.sections[0].name,'开场');
  assert.equal((await save(band,{...extra,sections:[{start:0,name:'乐队'}]})).status,200);
  assert.equal((await get(band,auth)).extra.sections[0].name,'乐队');
  assert.equal((await get(published)).extra.sections[0].name,'开场');
  const copy=await post('hub/file',ref);
  assert.deepEqual(new Uint8Array(await copy.arrayBuffer()),bytes);
  const room=await (await post('rooms/create',{name:'测试'})).json();
  assert.equal((await post('rooms/'+room.id+'/sync',{revision:0},{authorization:'Bearer '+room.key})).status,200);
  const host={authorization:'Bearer '+room.key};
  const action=(name,body,h)=>post('rooms/'+room.id+'/'+name,body,{...host,...h});
  const staged=await (await action('stage',extra)).json();
  const meta={'x-score':encodeURIComponent(JSON.stringify({extra:staged.id,ext:'gp',title:'测试',trackCount:2,revision:0}))};
  assert.equal((await action('publish',new Uint8Array([3,4]),meta)).status,409);
  const shared=await (await action('publish',bytes,meta)).json();
  assert.equal(shared.reviewed,true);
  assert.equal((await (await action('extra',{revision:shared.revision})).json()).extra.sha256,sha256);
  const info=await (await post('rooms/info')).json();
  assert.equal(info.publicOrigin,site);
  assert.equal(info.inviteHost,'');
  const logout=await post('hub/logout',{},auth);
  assert.match(logout.headers.get('set-cookie'),/Max-Age=0/);
  assert.equal((await (await post('hub/home',{},auth)).json()).me,null);
  console.log('Discovery only, direct CORS, cookies, clips, binary uploads, rooms and logout passed.');
}finally{server.close();server.closeAllConnections();}
