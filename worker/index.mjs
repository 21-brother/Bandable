// The browser discovers the API once. No requests or credentials are relayed.
const headers={'cache-control':'no-store','x-content-type-options':'nosniff',
  'cross-origin-resource-policy':'same-origin'};
const json=(value,status=200)=>Response.json(value,{status,headers});
export function discovery(request,env,local=false){
  const {pathname,search,origin}=new URL(request.url);
  const lan=search==='?backend=lan';
  if(pathname!=='/api/config'||(search&&!lan))return json({error:'接口不存在'},404);
  if(request.method!=='GET')return json({error:'仅支持 GET'},405);
  if(!local && env.FRONTEND_ORIGIN!==origin)return json({error:'请从正式网页打开'},403);
  const base=lan?env.LAN_BACKEND_ORIGIN:env.BACKEND_ORIGIN;
  let url;
  try{url=new URL(base);}catch{return json({error:'API 地址未配置'},503);}
  if(base!==url.origin || (url.protocol!=='https:' && !(local&&url.protocol==='http:')) ||
    (!local && url.origin===origin))return json({error:'API 地址无效'},503);
  return json({apiVersion:1,apiBase:url.origin+'/api/v1',mode:'direct',...(lan?{backend:'lan'}:{})});
}
export default {fetch(request,env){return discovery(request,env);}};
