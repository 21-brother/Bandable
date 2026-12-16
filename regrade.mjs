import {readFileSync} from 'node:fs';

// Grade changes invalidate only the rating, independently of the app release.
export function createRegrading({db,one,run,transaction,hash,media,rater,check,fail}){
  const algorithm=hash(readFileSync(new URL('./grade.mjs',import.meta.url),'utf8').replaceAll('\r\n','\n')).slice(0,16);
  let stopped=false,timer,busy=false;
  const eligible="c.ext!='pdf' AND d.trashed=0 AND r.mode!='manual'";
  const join=' FROM catalog c JOIN catalog_detail d ON d.song=c.id JOIN catalog_rating r ON r.song=c.id ';
  // Keep the speed estimate local to the current uninterrupted run. A restart
  // or a pause must never count as time spent grading.
  let lastFinish=0,averageMs=0,samples=0;
  function resetSpeed(){
    lastFinish=averageMs=samples=0;
  }
  function recordSpeed(){
    const now=performance.now();
    if(lastFinish){
      const elapsed=now-lastFinish;
      averageMs=samples ? averageMs*.85+elapsed*.15 : elapsed;
      samples++;
    }
    lastFinish=now;
  }
  function status(){
    const s=one(`SELECT p.total,p.done,p.changed,p.suggested,p.failed,p.skipped,p.started,
      c.paused,c.cancelled,c.token FROM rating_progress p JOIN rating_control c USING(id) WHERE p.id=1`);
    // 'running' means the queue is occupied, including while suspended.
    const running=s.done<s.total,paused=running&&!!s.paused;
    const etaSeconds=running&&!paused&&samples>=3?Math.ceil(averageMs*(s.total-s.done)/1000):null;
    return {...s,algorithm,running,paused,etaSeconds};
  }
  const summary=()=>({...status(),unreviewed:!!one("SELECT 1 FROM catalog_rating r JOIN catalog_detail d USING(song) WHERE mode='legacy' AND suggestion IS NOT NULL AND failed=0 AND d.trashed=0 LIMIT 1")});
  const info=id=>one('SELECT mode,version,suggestion,failed FROM catalog_rating WHERE song=?',id);
  function schedule(delay=120){
    if(!stopped&&!busy&&!timer&&!status().paused)timer=setTimeout(step,delay).unref();
  }

  // Queue changes and progress are committed together. Unconsumed rows survive
  // a process restart, including an interrupted worker parse.
  function queue(where,args,actor){
    const count=run('INSERT OR IGNORE INTO rating_queue(song) SELECT c.id'+join+
      'WHERE '+eligible+' AND '+where,...args).changes;
    if(!count)return;
    if(!status().running){
      resetSpeed();
      run('UPDATE rating_control SET token=hex(randomblob(16)),paused=0,cancelled=0 WHERE id=1');
      run('UPDATE rating_progress SET total=0,done=0,changed=0,suggested=0,failed=0,skipped=0,started=?,actor=? WHERE id=1',Date.now(),actor);
    }
    run('UPDATE rating_progress SET total=total+? WHERE id=1',count);
    schedule();
    return count;
  }
  function stale(id){
    if(id)queue('c.id=? AND r.attempt<>?',[id,algorithm],'system');
    else queue('r.attempt<>?',[algorithm],'system');
  }
  transaction(()=>{
    db.exec(`CREATE TABLE IF NOT EXISTS catalog_rating(
        song TEXT PRIMARY KEY REFERENCES catalog(id) ON DELETE CASCADE,
        mode TEXT NOT NULL CHECK(mode IN ('manual','auto','legacy')),
        version TEXT NOT NULL DEFAULT '',attempt TEXT NOT NULL DEFAULT '',
        suggestion INTEGER,failed INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS rating_queue(seq INTEGER PRIMARY KEY AUTOINCREMENT,song TEXT UNIQUE NOT NULL);
      CREATE TABLE IF NOT EXISTS rating_progress(id INTEGER PRIMARY KEY,total INTEGER,done INTEGER,
        changed INTEGER,suggested INTEGER,failed INTEGER,skipped INTEGER,started INTEGER,actor TEXT);
      INSERT OR IGNORE INTO rating_progress VALUES(1,0,0,0,0,0,0,0,'');
      CREATE TABLE IF NOT EXISTS rating_control(id INTEGER PRIMARY KEY,token TEXT NOT NULL,paused INTEGER NOT NULL,cancelled INTEGER NOT NULL);
      -- One-time upgrade: let an admin decide whether to resume a previous manual run.
      INSERT OR IGNORE INTO rating_control
        SELECT id,hex(randomblob(16)),done<total AND actor NOT IN ('','system'),0 FROM rating_progress WHERE id=1;
      INSERT OR IGNORE INTO catalog_rating(song,mode)
        SELECT c.id,CASE
          WHEN c.difficulty=0 THEN 'auto'
          WHEN EXISTS(SELECT 1 FROM catalog_log l WHERE l.song=c.id AND l.operation='batch'
            AND json_valid(l.detail) AND json_extract(l.detail,'$.detail.difficulty[1]')=c.difficulty) THEN 'manual'
          ELSE 'legacy' END
        FROM catalog c WHERE NOT EXISTS(SELECT 1 FROM catalog_rating WHERE song=c.id);`);
    stale();
    if(status().running)schedule();
  });
  // Called inside the same transaction as initial import, creation or approval.
  function initial(id,level,manual){
    const version=manual?'':algorithm;
    run("INSERT INTO catalog_rating(song,mode,version,attempt,failed) SELECT id,?,?,?,? AND ext!='pdf' FROM catalog WHERE id=?",
      manual?'manual':'auto',level?version:'',version,+(!manual&&!level),id);
  }
  function setMode(id,mode,actor){
    run("UPDATE catalog_rating SET mode=?,suggestion=NULL,version='',attempt='',failed=0 WHERE song=?",mode,id);
    if(mode==='auto')queue('c.id=?',[id],actor);
  }
  function refs(items){
    check(Array.isArray(items)&&items.length>0&&items.length<=100,'请选择 1 至 100 份曲谱');
    const ids=new Set();
    for(const ref of items){
      check(typeof ref?.id==='string'&&!ids.has(ref.id)&&Number.isSafeInteger(ref.revision));
      const row=one('SELECT revision FROM catalog WHERE id=?',ref.id);
      if(row?.revision!==ref.revision)fail(409,'曲谱已变化，请刷新后重选');
      ids.add(ref.id);
    }
    return [...ids];
  }
  function control(me,data){
    const {op,token}=data;
    check(data.account===me.id,'账号已变化，请刷新');
    check(['pause','resume','cancel'].includes(op),'未知的评级操作');
    if(op==='cancel')check(data.confirmed===true,'请确认取消剩余评级');
    transaction(()=>{
      const s=status();
      if(!s.running||token!==s.token)fail(409,'评级任务已变化，请刷新后重试');
      if(op!=='cancel'&&s.paused!==(op==='resume'))fail(409,'评级状态已变化，请刷新');
      let cancelled=0;
      if(op==='cancel'){
        // Suppress automatic requeue on restart for this algorithm only.
        // Do not change grades, version, recommendations or failure flags.
        run(`UPDATE catalog_rating SET attempt=? WHERE attempt<>? AND mode!='manual'
          AND song IN (SELECT song FROM rating_queue)`,algorithm,algorithm);
        cancelled=run('DELETE FROM rating_queue').changes;
        if(cancelled!==s.total-s.done)fail(409,'队列数量已变化，请刷新');
        run('UPDATE rating_progress SET total=done WHERE id=1');
      }
      run('UPDATE rating_control SET token=hex(randomblob(16)),paused=?,cancelled=? WHERE id=1',+(op==='pause'),cancelled);
    });
    clearTimeout(timer);timer=null;
    resetSpeed();
    if(op==='resume')schedule();
    return status();
  }
  function start(me,data){
    if(data.account!==me.id)fail(409,'账号已变化，请刷新');
    check(data.scope==='all'||data.scope==='selected');
    transaction(()=>{
      if(status().running)fail(409,'正在评级，请稍后重试');
      if(data.scope==='all'){
        check(data.confirmed===true&&!data.items,'请确认重评全部曲谱');
        queue('1',[],me.id);
      }else queue('c.id IN (SELECT value FROM json_each(?))',[JSON.stringify(refs(data.items))],me.id);
      check(status().running,'所选曲谱均为人工锁定、PDF 或回收站曲谱');
    });
    return status();
  }
  function enqueue(items,actor){
    let changed;
    transaction(()=>{changed=queue('c.id IN (SELECT value FROM json_each(?))',[JSON.stringify(refs(items))],actor);});
    return {changed:changed||0};
  }
  function applyLegacy(me,data){
    check(data.account===me.id&&data.confirmed===true,'请确认采用所选历史评级建议');
    transaction(()=>{
      for(const id of refs(data.items)){
        const row=one('SELECT c.difficulty,r.suggestion'+join+'WHERE c.id=? AND '+eligible+
          " AND r.mode='legacy' AND r.version=? AND r.failed=0 AND NOT EXISTS(SELECT 1 FROM rating_queue WHERE song=c.id)",id,algorithm);
        if(!row?.suggestion||data.items.find(i=>i.id===id).suggestion!==row.suggestion)
          fail(409,'建议已变化或不可用，请刷新后重新选择');
        run("UPDATE catalog_rating SET mode='auto',suggestion=NULL WHERE song=?",id);
        update(id,row.difficulty,row.suggestion,me.id,'accept-rating');
      }
    });
    return {changed:data.items.length};
  }
  function update(id,from,to,actor,operation){
    run('UPDATE catalog SET difficulty=?,revision=revision+1 WHERE id=?',to,id);
    run('INSERT INTO catalog_log VALUES(?,?,?,?,?)',actor,id,operation,Date.now(),JSON.stringify({from,to,algorithm}));
  }
  async function step(){
    timer=null;
    if(stopped)return;
    const task=status();
    if(!task.running||task.paused)return;
    busy=true;
    let delay=120;
    try{
      const entry=one('SELECT seq,song FROM rating_queue ORDER BY seq LIMIT 1');
      if(!entry)return;
      const {seq,song}=entry;
      const get=()=>one('SELECT c.sha,c.ext,c.difficulty,r.mode'+join+'WHERE c.id=? AND '+eligible,song);
      const old=get();
      let level=0;
      if(old){
        if(rater.busy()){delay=400;return;}
        try{
          const bytes=media.read('scores',one('SELECT * FROM score_bytes WHERE sha=?',old.sha));
          level=await rater.rate(bytes,old.ext,old.sha,true);
        }catch{level=0;}
      }
      // A control request may have arrived during the worker await. Discard
      // that result, leaving the entry for resume or the next run untouched.
      if(stopped||status().token!==task.token)return;
      transaction(()=>{
        if(!run('DELETE FROM rating_queue WHERE seq=?',seq).changes)return;
        const row=get();
        let outcome='skipped';
        if(row&&old&&old.sha===row.sha&&row.mode===old.mode){
          if(!level){
            run('UPDATE catalog_rating SET failed=1,attempt=? WHERE song=?',algorithm,song);
            outcome='failed';
          }else{
            const legacy=row.mode==='legacy';
            run('UPDATE catalog_rating SET version=?,attempt=?,failed=0,suggestion=? WHERE song=?',
              algorithm,algorithm,legacy?level:null,song);
            if(legacy)outcome='suggested';
            else if(level!==row.difficulty){
              update(song,row.difficulty,level,one('SELECT actor FROM rating_progress WHERE id=1').actor,'regrade');
              outcome='changed';
            }else outcome='';
          }
        }else if(row){
          // An administrator changed the source or mode during parsing.
          queue('c.id=?',[song],'system');
        }
        run('UPDATE rating_progress SET done=done+1'+(outcome?','+outcome+'='+outcome+'+1':'')+' WHERE id=1');
      });
      recordSpeed();
    }catch{
      delay=5000;
      console.warn('曲库评级暂缓，将自动重试');
    }finally{
      busy=false;
      if(!stopped&&(delay===5000||status().running))schedule(delay);
    }
  }
  return {initial,info,setMode,start,control,enqueue,applyLegacy,status,summary,stale,close(){stopped=true;clearTimeout(timer);}};
}
