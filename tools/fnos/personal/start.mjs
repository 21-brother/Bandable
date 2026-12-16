import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {readFileSync} from 'node:fs';
const here=new URL('.',import.meta.url);
const version=JSON.parse(readFileSync(new URL('public/release.json',here))).tag;
async function ready(){
  let r;
  try{r=await fetch('http://127.0.0.1:18486/healthz',{redirect:'error',signal:AbortSignal.timeout(1000)});}
  catch{return false;}
  const d=await r.json();
  if(d.service!=='bandable-personal'||d.mode!=='private'||'v'+d.version!==version)
    throw Error('18486 已被其他服务或版本占用');
  return d.ready;
}
if(!await ready()){
  spawn(process.execPath,[fileURLToPath(new URL('server.mjs',here))],{
    cwd:fileURLToPath(here),detached:true,windowsHide:true,stdio:'ignore'
  }).unref();
  for(let i=0;i<60&&!await ready();i++)await sleep(150);
  if(!await ready())throw Error('本机入口启动失败，请确认 18486 端口可用');
}
console.log('http://127.0.0.1:18486/lan');
