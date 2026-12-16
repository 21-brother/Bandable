import {fnClient,gatewayPage,startSocket} from './gateway.mjs';
import {personalGateway} from './proxy.mjs';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:http';
import {readFileSync,readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {extname} from 'node:path';


const root=new URL('./public/',import.meta.url);
const defaults=JSON.parse(readFileSync(new URL('./defaults.json',import.meta.url)));
const version=JSON.parse(readFileSync(new URL('release.json',root))).tag.slice(1);
const types={'.html':'text/html; charset=utf-8','.txt':'text/plain; charset=utf-8',
  '.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.woff2':'font/woff2',
  '.ttf':'font/ttf','.woff':'font/woff','.otf':'font/otf','.json':'application/json'};
const files=new Map();
function load(folder,prefix){
  for(const file of readdirSync(folder,{withFileTypes:true})){
    if(file.name.startsWith('.')||file.isSymbolicLink())continue;
    const path=prefix+file.name,url=new URL(encodeURIComponent(file.name),folder);
    if(file.isDirectory()){load(new URL(url.href+'/'),path+'/');continue;}
    if(!file.isFile())continue;
    const body=readFileSync(url),ext=extname(path);
    const gz=body.length>1024&&['.html','.js','.css','.mjs','.svg','.txt','.sf2'].includes(ext)?gzipSync(body,{level:4}):null;
    const etag='W/"'+createHash('sha256').update(body).digest('base64url')+'"';
    files.set(path,{body,gz:gz?.length<body.length?gz:null,etag,type:types[ext]||'application/octet-stream'});
  }
}
load(root,'/');
if(!files.has('/index.html')||!files.has('/key-worker.js'))throw Error('网页资源不完整');
export function createPersonalServer({nas=false,fnGate=false,lanAPI=defaults.LAN_BACKEND_ORIGIN,secureSite=''}={}){
 if(fnGate&&!nas)throw Error('Gateway requires NAS mode');
 const gateway=personalGateway({nas,lanAPI,secureSite,publicOrigin:defaults.FRONTEND_ORIGIN});
 const server=createServer((req,res)=>{
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','same-origin');
  res.setHeader('Permissions-Policy','microphone=(self), camera=()');
  res.setHeader('X-Frame-Options',fnGate?'SAMEORIGIN':'DENY');
  if(fnGate)res.setHeader('Content-Security-Policy',"frame-ancestors 'self'; object-src 'none'; base-uri 'none'; form-action 'self'");
  res.setHeader('Cache-Control','no-store');
  const empty=code=>{res.writeHead(code);res.end();};
  const send=(body,type)=>{
    res.writeHead(200,{'Content-Type':type,'Content-Length':body.length});
    res.end(req.method==='HEAD'?undefined:body);
  };
  const client=fnGate?fnClient(req):gateway.identify(req);
  if(!client){
    if(fnGate){
      res.statusCode=403;
      res.setHeader('Content-Type','text/plain; charset=utf-8');
      return res.end('未获取到当前飞牛会话，请登录飞牛后从应用图标重新打开。');
    }
    return empty(403);
  }
  const path=req.url.split('?',1)[0];
  if(req.url.startsWith('/api/v1/'))return gateway.forward(req,res,client);
  if(req.method!=='GET'&&req.method!=='HEAD'){
    res.setHeader('Allow','GET, HEAD');return empty(405);
  }
  const json='application/json; charset=utf-8';
  if(req.url==='/healthz')return send(Buffer.from(JSON.stringify({service:'bandable-personal',version,mode:fnGate?'gateway':client.guest?'guest':'private',ready:true})),json);
  if(req.url==='/api/config'||req.url==='/api/config?backend=lan')
    return send(Buffer.from(JSON.stringify({apiVersion:1,apiBase:fnGate?client.prefix+'/api/v1':client.origin+'/api/v1',mode:'direct',
      ...(req.url.includes('?')?{backend:'lan'}:{})})),json);
  if(fnGate&&['/','/lan','/lan/','/lan.html','/index.html'].includes(path)){
    const doc=files.get('/index.html');
    return send(gatewayPage(doc.body.toString(),client.profile),doc.type);
  }
  if(req.url==='/'||req.url==='/index.html'){
    res.writeHead(302,{Location:'/lan'});return res.end();
  }
  const asset=files.get(['/','/lan','/lan/','/lan.html'].includes(path)?'/index.html':path);
  if(!asset)return empty(404);
  res.setHeader('Cache-Control',path.startsWith('/static/')?'public, max-age=31536000, immutable':'no-cache');
  res.setHeader('ETag',asset.etag);
  if(asset.gz)res.setHeader('Vary','Accept-Encoding');
  if(req.headers['if-none-match']===asset.etag)return empty(304);
  if(asset.gz&&/(?:^|,)\s*gzip\s*(?:,|$)/i.test(req.headers['accept-encoding']||'')){
    res.setHeader('Content-Encoding','gzip');
    return send(asset.gz,asset.type);
  }
  send(asset.body,asset.type);
});
 server.once('close',()=>gateway.close());
 return server;
}
if(import.meta.main){
  const nas=process.argv.includes('--nas');
  if(nas&&process.platform==='linux')startSocket(createPersonalServer({nas:true,fnGate:true}));
  const server=createPersonalServer({nas,secureSite:process.env.BANDABLE_PRIVATE_SITE||''});
  server.listen(nas?18379:18486,nas?'0.0.0.0':'127.0.0.1',()=>{
    console.log('Bandable Personal',version,'listening',server.address().port);
  });
}
