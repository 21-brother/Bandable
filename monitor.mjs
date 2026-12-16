import {monitorEventLoopDelay,performance} from 'node:perf_hooks';

// Only known operation names are stored. Never persist a raw request path, room code or identity.
const hubOps=new Set(`account-update add admin band-songs board captcha catalog catalog-accept-ratings catalog-admin
  catalog-aliases catalog-batch catalog-bulk catalog-create catalog-credits catalog-delete catalog-edit catalog-feature
  catalog-import catalog-rating-status catalog-regrade catalog-work chat cloud cloud-remove cloud-save config create
  dissolve edition-list edition-publish edition-read edition-vote edition-withdraw erase extra extra-save file home
  join judge-score like list list-pin login logout marker-delete marker-list marker-open marker-save moderate
  music-match my-submissions note notifications notifications-read official official-save organize password
  pick-download pick-grant pick-history practice profile public-list public-lists publish quota-defaults quota-update
  register release-check release-list release-publish release-withdraw remove review-file room-pass room-policy
  score-open sheet signup-admin signup-generate signup-policy signup-revoke startup-get startup-publish startup-withdraw
  stem stem-audio stem-delete stems submit-score system-send transfer unpublish upload withdraw-score
  apply withdraw band-edit role rotate kick leave archive restore setlist post close-post review-request chat-send notice my-feedback feedback`.split(/\s+/));
const roomOps=new Set('create info join score stage extra publish sync leave signal check probe clip retain discard'.split(' '));
function operation(path){
  const op=path.slice(path.lastIndexOf('/')+1);
  if(path.startsWith('/rooms/'))return 'rooms/'+(roomOps.has(op)?op:'other');
  return 'hub/'+(hubOps.has(op)?op:'other');
}
const DAY=86400000;
export const localDate=ms=>new Date(ms+8*3600000).toISOString().slice(0,10);
const empty=()=>({n:0,ms:0,max:0,input:0,output:0,client:0,server:0,aborted:0,slow:0,bins:{}});
const day=()=>({users:0,clicks:0,total:empty(),routes:{}});
function record(row,r){
  row.n++;
  row.input+=r.input;
  row.output+=r.output;
  row.ms+=r.ms;
  row.max=Math.max(row.max,r.ms);
  if(r.status===0)row.aborted++;
  else if(r.status>=500)row.server++;
  else if(r.status>=400)row.client++;
  if(r.ms>=500)row.slow++;
  // Sparse, fixed logarithmic histogram. Merge buckets across days instead of averaging percentiles.
  const key=Math.max(0,Math.ceil(Math.log(Math.max(0.1,r.ms)*10)/Math.log(1.05)));
  row.bins[key]=(row.bins[key]||0)+1;
}
function merge(a,b){
  for(const k of ['n','ms','input','output','client','server','aborted','slow'])a[k]+=b[k];
  a.max=Math.max(a.max,b.max);
  for(const [k,n] of Object.entries(b.bins))a.bins[k]=(a.bins[k]||0)+n;
}
export function percentile(row,p){
  if(!row.n)return null;
  let target=Math.ceil(row.n*p/100);
  for(const [key,n] of Object.entries(row.bins)){
    target-=n;
    if(target<=0)return Math.min(row.max,1.05**Number(key)/10);
  }
  return row.max;
}
export function createMonitor({one,all,run,transaction,db},clock=Date.now){
  db.exec(`CREATE TABLE IF NOT EXISTS monitor_daily(day TEXT PRIMARY KEY,body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS monitor_samples(at INTEGER PRIMARY KEY,body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS monitor_recent(id INTEGER PRIMARY KEY,body TEXT NOT NULL);`);
  const history=new Map(all('SELECT * FROM monitor_daily WHERE day>=? ORDER BY day',localDate(clock()-29*DAY))
    .map(r=>[r.day,JSON.parse(r.body)]));
  const dirty=new Set();
  const recent=JSON.parse(one('SELECT body FROM monitor_recent WHERE id=1')?.body||'[]');
  let changed=false,minute=empty(),closed=false,failed=false;
  const loop=monitorEventLoopDelay({resolution:20});
  loop.enable();
  let start=performance.now(),cpu=process.cpuUsage();
  function current(now){
    const id=localDate(now);
    if(!history.has(id))history.set(id,day());
    dirty.add(id);
    return history.get(id);
  }
  function event(field){current(clock())[field]++;}
  function finish(path,status,ms,input,output){
    if(closed)return;
    const at=clock(),route=operation(path),r={at,route,status,ms,input,output};
    const d=current(at);
    record(d.total,r);
    record(d.routes[route]??=empty(),r);
    record(minute,r);
    if(!status||status>=500||ms>=500){
      recent.unshift(r);
      if(recent.length>100)recent.pop();
      changed=true;
    }
  }
  function track(req,res,path){
    const began=performance.now();
    let output=0;
    // All API bodies are emitted by write/end. Count payload bytes, never headers or body contents.
    for(const method of ['write','end']){
      const send=res[method];
      res[method]=function(data,encoding){
        if(typeof data==='string')output+=Buffer.byteLength(data,typeof encoding==='string'?encoding:'utf8');
        else if(ArrayBuffer.isView(data))output+=data.byteLength;
        return send.apply(this,arguments);
      };
    }
    res.once('close',()=>finish(path,res.writableFinished?res.statusCode:0,
      performance.now()-began,req.bodyBytes||0,output));
  }
  function sample(){
    const now=performance.now(),elapsed=now-start,usage=process.cpuUsage(cpu);
    const mem=process.memoryUsage();
    return {at:clock(),elapsed,cpu:elapsed>=1000?(usage.user+usage.system)/(10*elapsed):null,
      rss:mem.rss,heap:mem.heapUsed,lag:loop.count?loop.percentile(95)/1e6:null,
      peak:loop.count?loop.max/1e6:null,total:minute};
  }
  function flush(){
    const point=sample(),cutoff=localDate(point.at-29*DAY);
    try{
      transaction(()=>{
        for(const id of dirty)run('INSERT OR REPLACE INTO monitor_daily VALUES(?,?)',id,JSON.stringify(history.get(id)));
        run('DELETE FROM monitor_daily WHERE day<?',cutoff);
        if(point.elapsed>=1000||point.total.n)
          run('INSERT OR REPLACE INTO monitor_samples VALUES(?,?)',point.at,JSON.stringify(point));
        run('DELETE FROM monitor_samples WHERE at<?',point.at-DAY);
        if(changed||recent.at(-1)?.at<point.at-30*DAY)
          run('INSERT OR REPLACE INTO monitor_recent VALUES(1,?)',JSON.stringify(recent.filter(r=>r.at>=point.at-30*DAY)));
      });
      for(const id of history.keys())if(id<cutoff)history.delete(id);
      while(recent.at(-1)?.at<point.at-30*DAY)recent.pop();
      dirty.clear();changed=false;failed=false;
    }catch{
      if(!failed)console.warn('监控数据暂未写入，稍后重试');
      failed=true;
    }
    minute=empty();start=performance.now();cpu=process.cpuUsage();loop.reset();
  }
  const timer=setInterval(flush,60000);
  timer.unref();
  function close(){
    if(closed)return;
    closed=true;clearInterval(timer);flush();loop.disable();
  }
  function report(days,hour=0){
    const now=clock(),sum=day(),daily=[];
    for(let i=days-1;i>=0;i--){
      const date=localDate(now-i*DAY),d=history.get(date);
      daily.push({date,data:d});
      if(!d)continue;
      sum.users+=d.users;sum.clicks+=d.clicks;
      merge(sum.total,d.total);
      for(const [route,row] of Object.entries(d.routes))merge(sum.routes[route]??=empty(),row);
    }
    const points=end=>all('SELECT body FROM monitor_samples WHERE at>? AND at<=? ORDER BY at DESC LIMIT 120',end-3600000,end)
      .map(r=>JSON.parse(r.body));
    const samples=points(now);
    return {now,days,sum,daily,samples,hour,rows:hour?points(now-hour*3600000):samples,live:sample(),failed,uptime:process.uptime(),
      recent:recent.filter(r=>r.at>=now-30*DAY),
      users:one('SELECT count(*) n FROM users').n,
      clicks:one('SELECT coalesce(sum(clicks),0) n FROM catalog_detail').n};
  }
  return {event,track,finish,report,flush,close};
}
