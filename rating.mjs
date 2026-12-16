import {Worker} from 'node:worker_threads';

// One bounded parser per backend. Never hold a SQLite transaction while parsing.
export function createRater(){
  const cache=new Map(),pending=new Map();
  let worker,idle,active,closed=false;
  function retire(){
    clearTimeout(idle);
    const old=worker;
    worker=null;
    if(old)void old.terminate();
  }
  function complete(level){
    const current=active;
    if(!current)return;
    active=null;
    clearTimeout(current.timeout);
    pending.delete(current.sha);
    if(level&&!current.measure){
      if(cache.size>=256)cache.delete(cache.keys().next().value);
      cache.set(current.sha,level);
    }
    current.resolve(level);
    if(pending.size)pump();
    else idle=setTimeout(retire,15000).unref();
  }
  function pump(){
    if(closed||active||!pending.size)return;
    clearTimeout(idle);
    active=pending.values().next().value;
    const job=active;
    function abort(){
      if(active!==job)return;
      retire();
      complete(0);
    }
    try{
      if(!worker){
        const w=worker=new Worker(new URL('./rating-worker.mjs',import.meta.url),{
          execArgv:[],resourceLimits:{maxOldGenerationSizeMb:192,maxYoungGenerationSizeMb:24},
          stdout:true,stderr:true
        });
        w.stdout.resume();w.stderr.resume();
        w.on('message',value=>{
          if(worker!==w)return;
          const valid=active?.measure?Array.isArray(value)&&value.length>0&&value.length<=25000:
            Number.isInteger(value)&&value>=1&&value<=5;
          complete(valid?value:0);
        });
        const failed=()=>{if(worker===w){retire();complete(0);}};
        w.on('error',failed);w.on('exit',failed);
      }
      job.timeout=setTimeout(abort,4500);
      const bytes=Uint8Array.from(job.bytes);
      job.bytes=null; // The pending job only needs its key and promise after transfer.
      worker.postMessage({bytes,measure:job.measure},[bytes.buffer]);
    }catch{abort();}
  }
  function rate(bytes,ext,sha,fresh=false){
    if(closed||ext==='pdf')return 0;
    if(!fresh&&cache.has(sha))return cache.get(sha);
    return enqueue(bytes,sha,false);
  }
  function enqueue(bytes,sha,measure){
    if(closed)return 0;
    if(pending.has(sha))return pending.get(sha).promise;
    if(pending.size>=6)throw Object.assign(Error('评级繁忙，请稍后重试'),{status:503});
    const {promise,resolve}=Promise.withResolvers();
    pending.set(sha,{sha,bytes,promise,resolve,measure});
    pump();
    return promise;
  }
  function close(){
    closed=true;
    retire();
    for(const p of pending.values()){clearTimeout(p.timeout);p.resolve(0);}
    pending.clear();active=null;cache.clear();
  }
  const durations=(bytes,sha)=>enqueue(bytes,'bars:'+sha,true);
  return {rate,durations,close,busy:()=>pending.size>0};
}
