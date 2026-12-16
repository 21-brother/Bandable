import http from 'node:http';
import https from 'node:https';
import {pipeline} from 'node:stream';
import {randomBytes} from 'node:crypto';

const readOnly=new Set(['home','catalog','file','public-lists','public-list','official','board','edition-list','edition-read','artist','work','startup-get','release-check']);
const route=/^\/api\/v1\/(?:hub\/([a-z-]+)|rooms\/(?:[A-Z2-9]{8}\/)?[a-z-]+)$/;
const privateIP=ip=>/^(127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(ip);

export function personalGateway({nas,publicOrigin,lanAPI,secureSite}){
  // In NAS mode only the local HTTPS terminator is trusted. Plain LAN
  // connections cannot carry account cookies or issue any authenticated commands.
  const secure=nas&&secureSite?new URL(secureSite):null;
  if(secure&&(secure.protocol!=='https:'||secure.origin!==secureSite))throw Error('请填写完整 HTTPS 来源，不含路径');
  const dest=nas?new URL('http://127.0.0.1:18377'):new URL(lanAPI);
  if(!nas&&(dest.protocol!=='https:'||dest.origin!==lanAPI))throw Error('需要内网 HTTPS 后端');
  const endpoint=nas?http:https;
  const agent=new endpoint.Agent({keepAlive:true,maxSockets:32,maxFreeSockets:8});
  const sessions=new Map();
  const cookie='bandable_self_session';
  function identify(req){
    const {localAddress:ip,remoteAddress:peer,localPort:port}=req.socket;
    const host=req.headers.host;
    if(!privateIP(peer))return null;
    if(secure&&peer==='127.0.0.1'&&req.headers['x-forwarded-proto']==='https'&&host===secure.host)
      return {origin:secure.origin,guest:false};
    if(host!==ip+':'+port||(!nas&&ip!=='127.0.0.1')||req.headers.forwarded||req.headers['x-forwarded-for'])return null;
    return {origin:'http://'+host,guest:nas};
  }
  async function forward(req,res,client){
    function fail(status,error){
      if(res.destroyed)return;
      if(res.headersSent)return res.destroy();
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});
      res.end(JSON.stringify({error}));
    }
    const match=route.exec(req.url);
    if(!match)return fail(404,'接口不存在');
    if(req.method!=='POST'||req.headers.origin!==client.origin||req.headers['x-riffroom']!=='1'||
       (req.headers['sec-fetch-site']&&req.headers['sec-fetch-site']!=='same-origin'))
      return fail(403,'请从自用前端操作');
    if(client.guest&&!readOnly.has(match[1]))return fail(403,'内网 HTTP 为访客模式，请使用本机入口或 HTTPS 登录');
    const limit=client.guest?32768:17*1024*1024;
    let size=Number(req.headers['content-length']),payload;
    // Some mobile clients and proxies stream small JSON requests without
    // Content-Length. Read at most 32 KiB after checking the caller and route.
    if(req.headers['content-length']===undefined&&req.headers['transfer-encoding']==='chunked'
      &&readOnly.has(match[1])){
      const chunks=[];
      size=0;
      try{
        for await(const chunk of req.iterator({destroyOnReturn:false})){
          size+=chunk.length;
          if(size>32768){req.resume();return fail(413,'请求过大');}
          chunks.push(chunk);
        }
      }catch{return fail(400,'请求传输中断');}
      payload=Buffer.concat(chunks,size);
    }
    if(!Number.isSafeInteger(size)||size<0)return fail(411,'缺少请求长度');
    if(size>limit)return fail(413,'文件或请求过大');
    // Reuse the app's trusted backend origin only after checking the incoming
    // Host and Origin. Never forward arbitrary URLs, cookies or proxy headers.
    const headers={origin:publicOrigin,'x-riffroom':'1','content-length':size};
    for(const k of ['content-type','x-score'])if(req.headers[k])headers[k]=req.headers[k];
    if(!match[1]&&req.headers.authorization)headers.authorization=req.headers.authorization;
    const id=!client.guest&&match[1]&&/(?:^|;\s*)bandable_self_session=([0-9a-f]{48})(?:;|$)/.exec(req.headers.cookie||'')?.[1];
    const old=id&&sessions.get(id);
    if(old&&old.until>Date.now()&&old.origin===client.origin&&old.profile===client.profile)headers.cookie='riff_session='+old.token;
    const out=endpoint.request({hostname:dest.hostname,port:dest.port||undefined,path:req.url,agent,
      method:'POST',headers,timeout:match[1]==='catalog-import'?125000:24000},up=>{
      const type=up.headers['content-type']||'';
      if(!/^(application\/(json|octet-stream)|audio\/)/.test(type)||up.statusCode>=300&&up.statusCode<400){
        up.resume();return fail(502,'后端返回异常，请确认地址');
      }
      if(match[1]&&!client.guest){
        const auth=up.headers['set-cookie']?.find(x=>x.startsWith('riff_session='));
        if(auth){
          if(id&&headers.cookie)sessions.delete(id);
          const token=/^riff_session=([a-f0-9]{36});/.exec(auth)?.[1];
          const age=token?Math.min(Number(/Max-Age=(\d+)/i.exec(auth)?.[1]||0),604800):0;
          const key=age?randomBytes(24).toString('hex'):'';
          if(key){
            for(const [k,v] of sessions)if(v.until<=Date.now())sessions.delete(k);
            if(sessions.size>=64)sessions.delete(sessions.keys().next().value);
            sessions.set(key,{token,until:Date.now()+age*1000,profile:client.profile,origin:client.origin});
          }
          res.setHeader('Set-Cookie',cookie+'='+key+'; Path='+(client.prefix||'')+'/api/v1/hub/; HttpOnly; SameSite=Strict; Secure; Max-Age='+age);
        }
      }
      for(const name of ['content-type','content-length','content-disposition','retry-after'])
        if(up.headers[name])res.setHeader(name,up.headers[name]);
      res.writeHead(up.statusCode);
      pipeline(up,res,()=>{});
    });
    out.on('timeout',()=>out.destroy());
    out.on('error',()=>fail(502,'飞牛后端未连接，请检查内网连接和后端状态'));
    req.on('error',()=>out.destroy());
    res.once('close',()=>{if(!res.writableFinished)out.destroy();});
    if(payload)out.end(payload);else req.pipe(out);
  }
  return {identify,forward,close(){agent.destroy();sessions.clear();}};
}
