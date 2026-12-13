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
  const r=await fetch(configPath,{cache:'no-store',redirect:'error',credentials:'omit',signal:AbortSignal.timeout(12000)});
  if(!r.ok)throw Error('读取连接配置失败');
  const cfg=await r.json();
  const url=new URL(cfg.apiBase);
  if(cfg.backend!==(lanEntry?'lan':undefined) || cfg.apiVersion!==1 || cfg.mode!=='direct' || cfg.apiBase!==url.origin+'/api/v1' ||
    (url.protocol!=='https:' && !(location.protocol==='http:' && url.protocol==='http:')))
    throw Error('接口配置不匹配，请刷新页面');
  return cfg.apiBase;
}
export async function apiFetch(path,options){
  if(!/^\/(rooms|hub)\//.test(path))throw Error('无效的接口路径');
  try{
    discovery??=discover().catch(e=>{discovery=null;throw e;});
    const base=await discovery;
    const r=await fetch(base+path,{...options,redirect:'error',credentials:path.startsWith('/hub/')?'include':'omit',cache:'no-store'});
    if(r.status===404 && !r.headers.get('content-type')?.includes('application/json')){
      offline(route+'接口不存在，请检查反向代理');
    }else if(r.status>=500){
      const e=await r.clone().json().catch(()=>null);
      offline(e?.error||'服务暂时不可用');
    }else if(r.ok)banner.hidden=true;
    return r;
  }catch(e){
    if(!options?.signal?.aborted)offline(lanEntry?'内网连接失败，请检查局域网连接和浏览器本地网络权限':'公网连接失败，请检查网络');
    throw Error('无法连接乐队有谱服务，请检查网络或重试',{cause:e});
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
