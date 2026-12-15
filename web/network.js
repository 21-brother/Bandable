// Use the native signal where available. Older WebViews support AbortController first.
export function signalAfter(ms){
  if(typeof globalThis.AbortSignal?.timeout==='function')return AbortSignal.timeout(ms);
  if(typeof AbortController!=='function')return undefined;
  const controller=new AbortController();
  setTimeout(()=>controller.abort(new DOMException('请求超时','TimeoutError')),ms);
  return controller.signal;
}

export function catalogFailure(error){
  const prefix=globalThis.bandableBase;
  const status=error?.status;
  let text;
  if(status===401)text='登录已过期，请重新登录';
  else if(status===403)text=prefix?'飞牛未授权本次请求，请从飞牛桌面重新打开':'访问被拒绝，请从原 HTTPS 入口重新打开';
  else if(status===404)text='未找到曲库接口，请检查访问地址';
  else if(status===411)text='代理未传递请求长度';
  else if(status===429)text='访问过于频繁，请稍后刷新';
  else if(status>=500)text='后端或代理暂时不可用，请检查飞牛服务';
  else if(status)text='曲库请求失败';
  else if(error?.catalogCode==='TIMEOUT')text='曲库请求超时，请刷新重试';
  else if(error?.catalogCode==='NETWORK')text='连接中断，请检查网络后刷新';
  else if(error?.catalogCode==='HTML')text='收到网页而非曲谱数据，请重新登录后再打开';
  else if(error?.name==='SyntaxError'||error?.catalogCode==='DATA')text='曲库返回的数据格式异常';
  else text='加载曲库时出错，请刷新重试';
  const code=status||error?.catalogCode||(error?.name==='SyntaxError'?'JSON':'CLIENT');
  return text+'（'+(prefix?'网关':prefix===''?'直连':'网页')+' '+code+'）';
}
