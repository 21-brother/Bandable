// Only bundled into the private fnOS frontend. Both modes always use this origin.
const base=globalThis.bandableBase;
const prefix=base==='/app/bandablepersonal'?base:'';
const banner=document.getElementById('connection-notice');
export const lanEntry=true;
document.querySelector('.brand').href=prefix?prefix+'/':'/lan';
document.title+=prefix?' · 飞牛':' · 内网';

function offline(text){
  banner.querySelector('span').textContent=text+'。仍可打开本地谱。';
  banner.hidden=false;
}
export function onReconnect(refresh){
  const button=banner.querySelector('button');
  button.onclick=async()=>{
    button.disabled=true;
    try{await refresh();}catch{offline('服务连接失败，请稍后重试');}
    finally{button.disabled=false;}
  };
}
export async function apiFetch(path,options,{quiet=false}={}){
  if(!/^\/(hub|rooms)\//.test(path)||base!==prefix)throw Error('无效的接口路径');
  const {timeoutMs=20000,...init}=options;
  const headers={...init.headers};
  if(prefix)headers['X-Bandable-Profile']=globalThis.bandableProfile;
  // Older WebViews lack AbortSignal.timeout, even when fetch is present.
  const ctrl=typeof AbortController==='function'?new AbortController():null;
  let timer,timedOut=false;
  const timeout=new Promise((_,reject)=>{
    timer=setTimeout(()=>{
      timedOut=true;
      reject(Error('请求超时'));
      ctrl?.abort();
    },timeoutMs);
  });
  try{
    const res=await Promise.race([timeout,fetch(prefix+'/api/v1'+path,{
      ...init,headers,credentials:'same-origin',redirect:'error',cache:'no-store',
      ...(ctrl?{signal:ctrl.signal}:{})
    })]);
    if(res.ok)banner.hidden=true;
    else if(!quiet&&res.status>=500)offline('服务暂不可用，请稍后重试');
    return res;
  }catch{
    const message=timedOut?'连接超时':'无法连接服务，请检查当前网络和飞牛登录状态';
    if(!quiet)offline(message);
    throw Object.assign(Error(message),{catalogCode:timedOut?'TIMEOUT':'NETWORK'});
  }finally{clearTimeout(timer);}
}
