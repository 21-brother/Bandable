import {createBackend} from '../../../api.mjs';
import {createCaptcha} from '../../../captcha.mjs';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {request} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {readFileSync,writeFileSync,mkdtempSync,cpSync,rmSync} from 'node:fs';
import assert from 'node:assert/strict';
const dir=mkdtempSync(join(tmpdir(),'bandable-personal-'));
if(!process.argv[2])throw Error('Run python tools/fnos/personal/check_fpk.py');
const win=pathToFileURL(process.argv[2]+'/');
const servers=[];
const secure='https://private.test:16667';
async function listen(s){
  s.listen(0,'127.0.0.1');
  await once(s,'listening');
  servers.push(s);
  return s.address().port;
}
try{
  const cfg=JSON.parse(readFileSync(new URL('defaults.json',win)));
  const backend=createBackend({env:{RIFFROOM_DB:join(dir,'test.sqlite'),RIFFROOM_ORIGIN:cfg.FRONTEND_ORIGIN},captcha:createCaptcha({},{generate:()=> '00829'})});
  const api=await listen(backend);
  cpSync(win,join(dir,'app'),{recursive:true});
  const proxy=join(dir,'app','proxy.mjs');
  const code=readFileSync(proxy,'utf8');
  assert.match(code,/127\.0\.0\.1:18377/);
  writeFileSync(proxy,code.replace('127.0.0.1:18377','127.0.0.1:'+api));
  const {createPersonalServer}=await import(pathToFileURL(join(dir,'app','server.mjs')));
  const port=await listen(createPersonalServer({nas:true,secureSite:secure}));
  const plain='http://127.0.0.1:'+port;
  const trusted={host:new URL(secure).host,origin:secure,'x-forwarded-proto':'https'};
  function post(action,data={},headers=trusted){
    return new Promise((resolve,reject)=>{
      const body=Buffer.from(JSON.stringify(data));
      const req=request({host:'127.0.0.1',port,path:'/api/v1/hub/'+action,method:'POST',
        headers:{origin:plain,'X-Riffroom':'1','Content-Length':body.length,...headers}},res=>{
          let text='';
          res.on('data',c=>text+=c);
          res.on('end',()=>resolve({status:res.statusCode,cookie:res.headers['set-cookie']?.[0],data:text?JSON.parse(text):{}}));
        });
      req.on('error',reject);req.end(body);
    });
  }
  assert.equal((await (await fetch(plain+'/healthz')).json()).mode,'guest');
  const page=await fetch(plain+'/lan');
  assert.equal(page.status,200);
  assert.equal(page.headers.get('content-encoding'),'gzip');
  const html=await page.text();
  assert.match(html,/内网访客/);
  assert.equal((await fetch(plain+'/lan',{headers:{'If-None-Match':page.headers.get('etag')}})).status,304);
  const paths=[...html.matchAll(/(?:href|src)="(\/static\/[^"]+)"/g)].map(m=>m[1]);
  assert.ok(paths.length>1);
  for(const path of [...paths,'/alpha/dist/soundfont/sonivox.sf2','/key-worker.js','/augnet-key.bin']){
    const asset=await fetch(plain+path);
    assert.equal(asset.status,200,path);
    await asset.arrayBuffer();
  }
  for(const path of ['catalog','home','public-lists'])assert.equal((await post(path,{},{ })).status,200,path);
  for(const path of ['register','login','logout','score-open','catalog-import','admin'])assert.equal((await post(path,{},{})).status,403,path);
  for(const headers of [{origin:'https://other.test'},{'x-riffroom':'0'},{'sec-fetch-site':'cross-site'},{host:'other.test'}])
    assert.equal((await post('home',{},{...trusted,...headers})).status,403);
  console.log('guest read, write isolation, static files, cache, origin OK');
  const creds={name:'tester',password:randomBytes(12).toString('hex'),nickname:'自用测试'};
  const image=(await post('captcha')).data;
  const signup=await post('register',{...creds,captchaId:image.id,captchaCode:'00829'});
  assert.equal(signup.status,200,signup.data.error);
  for(const resp of [signup,await post('login',creds)]){
    assert.equal(resp.status,200,resp.data.error);
    assert.match(resp.cookie,/^bandable_self_session=[0-9a-f]{48};.*HttpOnly.*Secure/);
    const cookie=resp.cookie.split(';')[0],auth={...trusted,cookie};
    assert.ok((await post('home',{},auth)).data.me?.id);
    assert.equal((await post('home',{},{cookie})).data.me,null);
    assert.equal((await post('logout',{},auth)).status,200);
    assert.equal((await post('home',{},auth)).data.me,null);
  }
  console.log('isolated signup, login, session, guest separation and logout OK');

  const prefix='/app/bandablepersonal';
  const socketPath=process.platform==='win32'?'\\\\.\\pipe\\bandable-'+randomBytes(10).toString('hex'):join(dir,'test.sock');
  const gate=createPersonalServer({nas:true,fnGate:true});
  gate.listen(socketPath);
  await once(gate,'listening');
  servers.push(gate);
  const user={'x-trim-userid':'1000',host:'nas.test:5667'};
  function via(path,headers=user,data){
    return new Promise((resolve,reject)=>{
      const body=data&&Buffer.from(JSON.stringify(data));
      const req=request({socketPath,path,method:body?'POST':'GET',agent:false,
        headers:body?{origin:'https://nas.test:5667','X-Riffroom':'1',...(headers['transfer-encoding']?{}:{'Content-Length':body.length}),...headers}:headers},res=>{
        const chunks=[];
        res.on('data',c=>chunks.push(c));
        res.on('end',()=>{
          const text=Buffer.concat(chunks).toString();
          resolve({status:res.statusCode,text,headers:res.headers,data:res.headers['content-type']?.startsWith('application/json')?JSON.parse(text):null});
        });
      });
      req.on('error',reject);req.end(body);
    });
  }
  assert.equal((await via(prefix+'/',{})).status,403);
  assert.equal((await via(prefix+'/healthz')).data.mode,'gateway');
  assert.equal((await via('/healthz')).data.mode,'gateway');
  const page2=await via(prefix+'/');
  assert.equal(page2.status,200);
  assert.equal(page2.headers['x-frame-options'],'SAMEORIGIN');
  assert.equal(page2.headers['cache-control'],'no-store');
  const profile=page2.text.match(/bandableProfile='([a-f0-9]+)'/)[1];
  assert.ok(page2.text.includes("bandableBase='"+prefix+"'"));
  const refs=Array.from(page2.text.matchAll(/(?:src|href)="(\/[^"]*)"/g),m=>m[1]);
  assert.ok(refs.length>=6);
  for(const path of refs){
    assert.ok(path.startsWith(prefix+'/'),path);
    assert.equal((await via(path)).status,200,path);
  }
  for(const path of ['/alpha/dist/soundfont/sonivox.sf2','/key-worker.js','/alpha/dist/alphaTab.min.js','/augnet-key.bin']){
    assert.equal((await via(prefix+path)).status,200,path);
  }
  const gw={'x-bandable-profile':profile,...user};
  const call=(action,headers=gw,body={})=>via(prefix+'/api/v1/hub/'+action,headers,body);
  assert.ok(!page2.text.includes('Response.json('));
  assert.ok(!page2.text.includes('AbortSignal.timeout('));
  const chunks={'transfer-encoding':'chunked'};
  assert.equal((await call('catalog',{...gw,...chunks})).status,200);
  assert.equal((await call('catalog',{...gw,...chunks},{q:'a'.repeat(33000)})).status,413);
  assert.equal((await call('catalog')).status,200);
  assert.equal((await call('catalog',{...gw,'sec-fetch-site':'cross-site'})).status,403);
  assert.equal((await call('catalog',{...gw,origin:'https://different.test'})).status,403);
  assert.equal((await call('login',{...gw,origin:'http://nas.test:5667'},creds)).status,403);
  const logged=await call('login',gw,creds);
  assert.equal(logged.status,200,logged.text);
  const set=logged.headers['set-cookie'][0];
  assert.ok(set.includes('Path='+prefix+'/api/v1/hub/; HttpOnly; SameSite=Strict; Secure'));
  const own={...gw,cookie:set.split(';')[0]};
  assert.ok((await call('home',own)).data.me?.id);
  const other={...own,'x-trim-userid':'1001'};
  assert.equal((await call('home',other)).status,403);
  const otherPage=await via(prefix,other);
  other['x-bandable-profile']=otherPage.text.match(/bandableProfile='([a-f0-9]+)'/)[1];
  assert.notEqual(other['x-bandable-profile'],profile);
  assert.equal((await call('home',other)).data.me,null);
  assert.equal((await call('logout',own)).status,200);
  assert.equal((await call('home',own)).data.me,null);
  assert.equal((await post('login',creds,gw)).status,403);
  console.log('Gateway IPC, html + all dependencies, API, account scope, cookie, HTTP read-only OK');
}finally{
  for(const s of servers.reverse()){s.close();s.closeAllConnections();await once(s,'close');}
  rmSync(dir,{recursive:true,force:true});
}
