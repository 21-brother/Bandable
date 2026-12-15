import {signalAfter} from './network.js';
// One discovery request per page. The API itself is never proxied by the Worker.
let discovery;
const banner=document.getElementById('connection-notice');
export const lanEntry=['/lan','/lan/','/lan.html'].includes(location.pathname);
const route=lanEntry?'内网':'公网';
const configPath=lanEntry?'/api/config?backend=lan':'/api/config';
document.querySelector('.brand').href=lanEntry?'/lan':'/';
document.getElementById('entry-name').textContent='当前线路 · '+route;
if(lanEntry)document.title+=' · 内网';
function updateLinks(){
  for(const link of document.querySelectorAll('.switch-entry')){
    link.href=(lanEntry?'/':'/lan')+location.search+location.hash;
    link.textContent=(link.target?'新窗口打开':'切换到')+(lanEntry?'公网':'内网');
  }
}
updateLinks();
window.addEventListener('hashchange',updateLinks);
document.getElementById('preferences').addEventListener('toggle',updateLinks);
function offline(message){
  updateLinks();
  banner.hidden=false;
  banner.querySelector('span').textContent=message+'。仍可打开本地谱。';
}
async function discover(){
  const pending=window.bandableConfig;
  delete window.bandableConfig;
  const r=(await pending)??await fetch(configPath,{cache:'no-store',redirect:'error',credentials:'omit',signal:signalAfter(12000)});
  if(!r.ok)throw Error('读取连接配置失败');
  if(r.headers.get('X-Riffroom-Preview')==='fnos'&&location.hostname==='127.0.0.1')previewVersion();
  const cfg=await r.json();
  const url=new URL(cfg.apiBase);
  if(cfg.backend!==(lanEntry?'lan':undefined) || cfg.apiVersion!==1 || cfg.mode!=='direct' || cfg.apiBase!==url.origin+'/api/v1' ||
    (url.protocol!=='https:' && !(location.protocol==='http:' && url.protocol==='http:')))
    throw Error('接口配置不匹配，请刷新页面');
  return cfg.apiBase;
}
export async function apiFetch(path,options,{quiet=false}={}){
  if(!/^\/(rooms|hub)\//.test(path))throw Error('无效的接口路径');
  try{
    discovery??=discover().catch(e=>{discovery=null;throw e;});
    const base=await discovery;
    const r=await fetch(base+path,{...options,redirect:'error',credentials:path.startsWith('/hub/')?'include':'omit',cache:'no-store'});
    if(r.status===404 && !r.headers.get('content-type')?.includes('application/json')){
      offline(route+'连接失败，请重试或切换线路');
    }else if(r.status>=500&&!quiet){
      offline('服务暂时不可用，请稍后再试');
    }else if(r.ok)banner.hidden=true;
    return r;
  }catch(e){
    if(!quiet&&!options?.signal?.aborted)offline(lanEntry?'内网连接失败，请检查局域网连接和浏览器本地网络权限':'公网连接失败，请检查网络');
    if(options?.signal?.reason?.name==='TimeoutError')throw Object.assign(Error('请求超时',{cause:e}),{catalogCode:'TIMEOUT'});
    throw Object.assign(Error('无法连接乐队有谱服务，请检查网络或重试',{cause:e}),{catalogCode:'NETWORK'});
  }
}
export function onReconnect(refresh){
  const retry=banner.querySelector('button');
  retry.onclick=async()=>{
    discovery=null;
    retry.disabled=true;
    try{await refresh();}catch{if(banner.hidden)offline(route+'服务未连接');}finally{retry.disabled=false;}
  };
}

let checking=false;
async function previewVersion(){
  if(checking)return;
  checking=true;
  const p=document.createElement('div');
  p.id='preview-version';p.setAttribute('role','status');
  banner.before(p);
  document.title+=' · 本机预览';
  elPreview('本机预览 · 飞牛内网');
  function elPreview(name){
    document.getElementById('entry-name').textContent=name;
    for(const a of document.querySelectorAll('.switch-entry'))a.hidden=true;
  }
  let waiting=false;
  async function check(){
    try{
      const r=await fetch('/api/preview-health',{cache:'no-store',signal:signalAfter(8000)});
      const data=await r.json();
      if(data.service!=='riffroom-api'||!data.ready)throw Error();
      p.textContent='本机预览　·　飞牛 '+data.release+'　·　账号、乐队和社区操作会写入真实后端';
      if(data.platformControls===true){
        p.className='ready';
        if(waiting){
          const b=document.createElement('button');b.textContent='已升级，刷新启用';b.onclick=()=>location.reload();p.append(b);
        }
        return;
      }
      p.textContent+='　·　后端尚不支持平台开关，请升级后刷新页面';
    }catch{p.textContent='本机预览　·　等待内网飞牛连接，仍可打开本机曲谱';}
    waiting=true;setTimeout(check,15000);
  }
  check();
}
