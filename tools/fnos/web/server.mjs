// Public web client only. The browser talks to its selected API over HTTPS.
import {createServer} from 'node:http';
import {readFileSync,readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {extname} from 'node:path';
import {discovery} from './discovery.mjs';

const root=new URL('./public/',import.meta.url);
const defaults=JSON.parse(readFileSync(new URL('./defaults.json',import.meta.url)));
const version=JSON.parse(readFileSync(new URL('release.json',root))).tag.slice(1);
const types={'.html':'text/html; charset=utf-8','.txt':'text/plain; charset=utf-8',
  '.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.woff2':'font/woff2',
  '.ttf':'font/ttf','.woff':'font/woff','.otf':'font/otf','.json':'application/json'};
function configured(key){
  const value=(process.env[key]||'').trim().replace(/\/$/,'')||defaults[key];
  if(!/^https:\/\/[a-z0-9.-]+(:[0-9]{1,5})?$/i.test(value)||new URL(value).origin!==value)
    throw Error(key+' 需填写 HTTPS 域名和可选的端口，不含路径');
  return value;
}
const config={BACKEND_ORIGIN:configured('BACKEND_ORIGIN'),LAN_BACKEND_ORIGIN:configured('LAN_BACKEND_ORIGIN')};
const discoveryReplies=new Map();
for(const path of ['/api/config','/api/config?backend=lan']){
  const reply=discovery(new Request('http://localhost'+path),config,true);
  if(!reply.ok)throw Error('API 配置无效');
  discoveryReplies.set(path,Buffer.from(await reply.arrayBuffer()));
}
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
const server=createServer((req,res)=>{
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','same-origin');
  res.setHeader('Permissions-Policy','microphone=(self), camera=()');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Cache-Control','no-store');
  const empty=code=>{res.writeHead(code);res.end();};
  const send=(body,type)=>{
    res.writeHead(200,{'Content-Type':type,'Content-Length':body.length});
    res.end(req.method==='HEAD'?undefined:body);
  };
  if(!/^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(req.socket.remoteAddress))return empty(403);
  if(req.method!=='GET'&&req.method!=='HEAD'){
    res.setHeader('Allow','GET, HEAD');return empty(405);
  }
  const json='application/json; charset=utf-8';
  if(req.url==='/healthz')return send(Buffer.from(JSON.stringify({service:'bandable-web',version,ready:true})),json);
  if(discoveryReplies.has(req.url))return send(discoveryReplies.get(req.url),json);
  const path=req.url.split('?',1)[0];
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
server.listen(Number(process.env.WEB_PORT||18376),process.argv.includes('--lan')?'0.0.0.0':'127.0.0.1',()=>{
  console.log('Bandable Web',version,'listening',server.address().port);
});
