import {createHash} from 'node:crypto';
import {chmodSync,lstatSync,unlinkSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

export const prefix='/app/bandablepersonal';
export const socketPath=fileURLToPath(new URL('./app.sock',import.meta.url));

// Only called on a dedicated Unix listener. No TCP request may select this code path.
export function fnClient(req){
  if(req.socket.remoteAddress!==undefined)return null;
  const uid=req.headers['x-trim-userid'];
  if(!/^\d{1,16}$/.test(uid||''))return null;
  const profile=createHash('sha256').update('bandablepersonal:'+uid).digest('hex').slice(0,24);
  const path=req.url.split('?',1)[0];
  if(path===prefix||path.startsWith(prefix+'/'))req.url=req.url.slice(prefix.length)||'/';
  else if(!path.startsWith('/')||path.startsWith('/app/'))return null;
  if(req.url.startsWith('?'))req.url='/'+req.url;
  const origin=req.headers.origin;
  const headers=req.headers;
  // WebViews and NAS gateways may rewrite Host. In that case require the
  // browser's same-origin signal as well as the account-bound page header.
  if(req.method==='POST'){
    let url;
    try{url=new URL(origin);}catch{return null;}
    if(!['https:','http:'].includes(url.protocol)||url.origin!==origin||
       profile!==headers['x-bandable-profile'])return null;
    const host=headers['x-forwarded-host']?.split(',')[0].trim()||headers.host;
    if(url.host!==host&&headers['sec-fetch-site']!=='same-origin')return null;
  }
  const guest=origin?origin.startsWith('http:'):headers['x-forwarded-proto']==='http';
  return {origin,profile,prefix,guest};
}

export function gatewayPage(html,profile){
  const out=html.replace(/(href|src)="\/(?!\/)/g,'$1="'+prefix+'/')
    .replace("globalThis.bandableBase='';","globalThis.bandableBase='"+prefix+"';")
    .replace("globalThis.bandableProfile='';","globalThis.bandableProfile='"+profile+"';")
    .replace("globalThis.bandableScope='';","globalThis.bandableScope='bandablepersonal:"+profile+":';");
  if(!out.includes("bandableBase='"+prefix+"'")||!out.includes("bandableProfile='"+profile+"'"))
    throw Error('Missing gateway template');
  return Buffer.from(out);
}

export function startSocket(server){
  // Called from fnOS cmd/main after taking the app lifecycle lock.
  const old=lstatSync(socketPath,{throwIfNoEntry:false});
  if(old){
    if(!old.isSocket()||old.uid!==process.getuid())throw Error('Unexpected app.sock');
    unlinkSync(socketPath);
  }
  server.listen(socketPath,()=>{
    chmodSync(socketPath,0o770);
    console.log('fnOS gateway ready',prefix);
  });
}
