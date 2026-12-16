// Standalone origin. No static files or frontend dependencies.
import pkg from './package.json' with {type:'json'};
import {createServer} from 'node:http';
import {fileURLToPath} from 'node:url';
import {createRooms} from './rooms.mjs';
import {createHub} from './hub.mjs';
import {createMonitor} from './monitor.mjs';
import {dashboard,loginPage,monitorPath} from './monitor-page.mjs';

const privateIP=ip=>/^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
export function createBackend({env=process.env,local=false,inviteHost='',lan=false,captcha}={}){
  const origin=(env.RIFFROOM_ORIGIN||'').replace(/\/$/,'');
  if(origin && (!/^https:\/\/[a-z0-9.-]+(:[0-9]{1,5})?$/i.test(origin)||new URL(origin).origin!==origin))
    throw Error('RIFFROOM_ORIGIN 应为规范 HTTPS 前端源，不含路径和末尾斜杠');
  const turn=env.RIFFROOM_TURN_URL && env.RIFFROOM_TURN_SECRET ?
    {urls:env.RIFFROOM_TURN_URL.split(',').map(s=>s.trim()),secret:env.RIFFROOM_TURN_SECRET}:null;
  if(turn && !turn.urls.every(s=>/^turns?:[^@\s]+$/.test(s)))throw Error('请检查中继地址');
  const hub=createHub(env.RIFFROOM_DB||fileURLToPath(new URL('./work/riffroom.sqlite',import.meta.url)),origin,env,captcha,createMonitor);
  const rooms=createRooms({turn,publicOrigin:origin,inviteHost,lan,redeem:hub.redeem,enabled:hub.roomsEnabled});
  hub.restrictRooms=rooms.restrictToStaff;
  const ready=local || !!origin;
  const server=createServer({requestTimeout:60000},(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
    const json=(status,obj)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(obj));};
    if(!privateIP(req.socket.remoteAddress))return json(403,{error:'仅支持私网接入'});
    if(req.method==='GET' && req.url==='/healthz')return json(200,{service:'riffroom-api',version:1,release:pkg.version,ready,platformControls:true});
    if(req.method==='GET'&&(req.url===monitorPath||req.url.startsWith(monitorPath+'?'))){
      const opts=new URLSearchParams(req.url.slice(monitorPath.length+1));
      const days=Number(opts.get('days')||1);
      const hour=Number(opts.get('hour')||0);
      if(!Number.isInteger(hour)||hour<0||hour>23||![1,7,30].includes(days))return json(400,{error:'统计范围无效'});
      res.setHeader('Referrer-Policy','no-referrer');
      res.setHeader('X-Frame-Options','DENY');
      res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
      try{
        const status=hub.monitorAccess(req);
        const html=status===200?dashboard(hub.monitor.report(days,hour),opts.get('live')!=='0'):loginPage(origin,status===403);
        res.writeHead(status,{'Content-Type':'text/html; charset=utf-8'});
        return res.end(html);
      }catch{return json(503,{error:'监控数据暂不可用'});}
    }
    if(req.method==='GET' && req.url==='/'){
      if(!privateIP(req.headers.host?.split(':')[0]||'')||req.headers['x-forwarded-for']||req.headers.forwarded)
        return json(404,{error:'接口不存在'});
      const address='http://'+req.socket.localAddress+':'+req.socket.localPort;
      const links=`<a href="${monitorPath}">服务监控</a> · 请在已登录的 HTTPS API 域名下访问 ${monitorPath}`;
      res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
      res.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>乐队有谱后端</title>
        <style>body{margin:0;background:#f4f6fc;color:#182242;font:16px/1.7 system-ui,sans-serif}main{background:white;max-width:32rem;margin:10vh auto;padding:clamp(20px,6vw,48px);border-radius:24px;box-shadow:0 6px 32px #23345a0c}h1{font-size:24px;margin:8px 0 24px}b{color:#08765b}small{color:#596581}code{display:block;background:#eef1ff;color:#3544bd;padding:14px;border-radius:10px;user-select:all}a{color:#3544bd}p{font-size:15px}</style>
        <main><small>乐队有谱　/　RiffRoom API　${pkg.version}</small><h1>后端服务运行中</h1>
        <b>●　数据库已连接</b><p>当前连接的内网地址</p><code>${address}</code>
        <p>${ready && origin?'<a href="'+origin+'/">打开乐队有谱网页</a> · 已允许网页直连':'安装已完成。接入网页时，在应用设置中填写允许访问的网页 HTTPS 地址，保存后重启。'}</p>
        <p>${links}<br><small>仅超级管理员 · 用户、曲谱点击、流量和接口性能</small></p>
        <small>请勿直接将服务端口暴露到公网。　<a href="/healthz">检查服务状态</a></small></main></html>`);
      return;
    }
    if(!/^\/api\/v1\/(hub\/[a-z-]+|rooms\/([A-Z2-9]{8}\/)?[a-z-]+)$/.test(req.url))return json(404,{error:'接口不存在'});
    const expected=local?((req.socket.encrypted?'https://':'http://')+req.headers.host):origin;
    res.setHeader('Vary','Origin');
    if(!expected||req.headers.origin!==expected)return json(403,{error:'请核对飞牛设置中的网页地址'});
    res.setHeader('Access-Control-Allow-Origin',expected);
    res.setHeader('Access-Control-Allow-Credentials','true');
    if(req.method==='OPTIONS'){
      if(req.headers['access-control-request-method']!=='POST')return json(405,{error:'仅支持 POST 请求'});
      const allowed=['x-riffroom','content-type','authorization','x-score'];
      const headers=(req.headers['access-control-request-headers']||'').toLowerCase().split(',').map(x=>x.trim()).filter(Boolean);
      if(headers.some(h=>!allowed.includes(h)))return json(403,{error:'请求头未获允许'});
      res.writeHead(204,{'Access-Control-Allow-Methods':'POST','Access-Control-Allow-Headers':allowed.join(', '),'Access-Control-Max-Age':'600'});
      return res.end();
    }
    if(req.method!=='POST')return json(405,{error:'请求方式不支持'});
    if(req.headers['x-riffroom']!=='1')return json(403,{error:'请从乐队有谱网页进入'});
    // Authentication remains in hub and room handlers. Never trust a client-supplied address.
    const path=req.url.slice('/api/v1'.length);
    hub.monitor.track(req,res,path);
    return (path.startsWith('/hub/')?hub:rooms)(req,res,path);
  });
  server.once('close',hub.close);
  return server;
}
if(import.meta.main){
  const port=Number(process.env.RIFFROOM_PORT||18377);
  const host=process.argv.includes('--lan')?'0.0.0.0':'127.0.0.1';
  const data=process.env.RIFFROOM_FNOS_STATE
    ?await (await import('./fnos-data.mjs')).prepareData(process.env)
    :null;
  const server=createBackend({env:data?.env??process.env});
  const stop=()=>{
    server.close(()=>process.exit(0));
    setTimeout(()=>server.closeAllConnections(),5000).unref();
  };
  process.once('SIGTERM',stop);
  process.once('SIGINT',stop);
  server.listen(port,host,()=>{
    // Commit the private pointer after both database startup and port binding succeed,
    // before Node dispatches any requests.
    data?.commit();
    console.log('RiffRoom API',host,port);
  });
}
