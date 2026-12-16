// Local development optionally serves the API in the same process.
import {createServer} from 'node:http';
import {createServer as createSecureServer} from 'node:https';
import {pipeline} from 'node:stream/promises';
import {readFileSync,createReadStream,statSync,existsSync} from 'node:fs';
import {resolve,sep,extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {networkInterfaces} from 'node:os';
import {discovery} from './worker/index.mjs';

const root=fileURLToPath(new URL('./',import.meta.url));
const lan=process.argv.includes('--lan'),tls=process.argv.includes('--https');
const port=Number(process.env.RIFFROOM_PORT||(process.argv.includes('--preview-fnos')?18482:tls?18378:lan?18377:18376));
const allowed=ip=>/^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
const addresses=Object.values(networkInterfaces()).flat().filter(i=>i.family==='IPv4'&&!i.internal&&allowed(i.address)).map(i=>i.address);
const config=JSON.parse(readFileSync(new URL('./worker/wrangler.json',import.meta.url))).vars;
const backend=process.env.RIFFROOM_BACKEND||config.BACKEND_ORIGIN;
const preview=process.argv.includes('--preview-fnos');
if(preview&&(lan||tls||process.argv.includes('--local')))throw Error('本机飞牛预览不能与其他模式混用');
const proxy=preview?(await import('./tools/preview-fnos.mjs')).previewAPI:null;
let api;
if(process.argv.includes('--local')){
  const {createBackend}=await import('./api.mjs');
  api=createBackend({local:true,lan,inviteHost:lan&&addresses.length?addresses[0]+':'+port:'',
    env:{...process.env,RIFFROOM_ORIGIN:''}});
}
const assets=existsSync(resolve(root,'worker/public/index.html')) && !existsSync(resolve(root,'web/index.html'));
const dirs=assets?[['/','worker/public']]:[['/alpha/','node_modules/@coderline/alphatab'],['/icons/','node_modules/lucide'],['/','web']];
const types={'.mjs':'text/javascript','.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.woff2':'font/woff2','.woff':'font/woff','.otf':'font/otf','.ttf':'font/ttf','.txt':'text/plain; charset=utf-8','':'text/plain; charset=utf-8'};
async function serve(req,res){
  res.setHeader('Permissions-Policy','microphone=(self), camera=()');
  res.setHeader('X-Content-Type-Options','nosniff');
  if(!allowed(req.socket.remoteAddress))return res.writeHead(403).end();
  const direct=(tls?'https://':'http://')+req.headers.host;
  const origin=direct;
  const url=new URL(req.url,origin);
  if(url.origin!==origin || (!lan && !['localhost','127.0.0.1'].includes(url.hostname)))
    return res.writeHead(403).end();
  if(proxy&&url.pathname==='/work-title.mjs'&&req.method==='GET'){
    res.writeHead(200,{'content-type':'text/javascript; charset=utf-8','cache-control':'no-store'});
    return res.end(readFileSync(resolve(root,'work-title.mjs')));
  }
  if(proxy&&url.pathname==='/artist-review'&&req.method==='GET'){
    res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','X-Frame-Options':'DENY'});
    return res.end(readFileSync(resolve(root,'tools/artist-review.html')));
  }
  if(url.pathname.startsWith('/api/')){
    if(proxy&&url.pathname!=='/api/config')return proxy(req,res,port,config);
    if(api&&url.pathname.startsWith('/api/v1/'))return api.emit('request',req,res);
    const response=discovery(new Request(url,{method:req.method}),{
      BACKEND_ORIGIN:api||proxy?origin:backend,
      LAN_BACKEND_ORIGIN:proxy?origin:process.env.RIFFROOM_LAN_BACKEND||(api?origin:config.LAN_BACKEND_ORIGIN)
    },true);
    if(proxy)res.setHeader('X-Riffroom-Preview','fnos');
    res.writeHead(response.status,Object.fromEntries(response.headers));
    return res.end(await response.text());
  }
  if(!['GET','HEAD'].includes(req.method))return res.writeHead(405).end();
  const path=['/','/lan','/lan/','/lan.html'].includes(url.pathname)?'/index.html':decodeURIComponent(url.pathname);
  const [prefix,folder]=['/search-text.mjs','/sidecar.mjs','/grade.mjs','/gtp.mjs','/midi.mjs','/midi-score.mjs'].includes(path) && !assets?['/','.']:dirs.find(([p])=>path.startsWith(p));
  const base=resolve(root,folder),file=resolve(base,path.slice(prefix.length));
  if(!file.startsWith(base+sep)||path.includes('\0'))return res.writeHead(404).end();
  if(!assets&&path==='/index.html'){
    const version=JSON.parse(readFileSync(resolve(root,'package.json'))).version;
    const html=readFileSync(file,'utf8').replace('__WEB_VERSION__',version);
    res.writeHead(200,{'content-type':types['.html'],'cache-control':'no-cache'});
    return res.end(req.method==='HEAD'?undefined:html);
  }
  const stat=statSync(file,{throwIfNoEntry:false});
  if(!stat?.isFile())return res.writeHead(404).end();
  res.writeHead(200,{'content-type':types[extname(file)]||'application/octet-stream','content-length':stat.size,'cache-control':'no-cache'});
  if(req.method==='HEAD')return res.end();
  await pipeline(createReadStream(file),res);
}
const handle=(req,res)=>serve(req,res).catch(()=>{if(!res.headersSent)res.writeHead(400);res.end();});
const server=tls?createSecureServer({cert:readFileSync(process.env.RIFFROOM_CERT),key:readFileSync(process.env.RIFFROOM_KEY)},handle):createServer(handle);
server.listen(port,lan?'0.0.0.0':'127.0.0.1',()=>{
  console.log('Bandable',(tls?'https':'http')+'://127.0.0.1:'+port+'/');
  if(lan)for(const ip of addresses)console.log('LAN '+(tls?'https':'http')+'://'+ip+':'+port+'/');
});
