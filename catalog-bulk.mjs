// Each administrator has one server-side selection. Only its token and totals
// go to the browser. Membership and revisions are frozen before confirmation.
export function createCatalogBulk({db,one,all,check,fail,key,query,ratings,batch,validatePatch,refreshIndex}){
  const sessions=new Map();
  const lifetime=30*60*1000;
  const drop=s=>{
    if(s.table){db.exec('DROP TABLE IF EXISTS temp.'+s.table);s.table=null;}
  };
  const expiry=setInterval(()=>{
    for(const [uid,s] of sessions)if(!s.job?.running&&Date.now()-s.touched>lifetime){
      drop(s);sessions.delete(uid);
    }
  },60000).unref();
  const status=uid=>sessions.get(uid)?.job??null;
  function capture(uid,data){
    const old=sessions.get(uid);
    if(old?.job?.running)fail(409,'已有批量任务正在处理');
    if(!old&&sessions.size>=16)fail(429,'当前批量选择过多，请稍后重试');
    const filters=data.filters??{};
    const allowed=['state','missing','q','genre','tag','source','format','rating','difficulty','sort'];
    check(typeof filters==='object'&&!Array.isArray(filters)&&Object.keys(filters).every(k=>allowed.includes(k)),'筛选条件无效');
    const ids=data.items;
    if(ids!==undefined){
      check(Array.isArray(ids)&&ids.length&&ids.length<=300&&ids.every(i=>typeof i?.id==='string'&&Number.isSafeInteger(i.revision)));
      check(new Set(ids.map(x=>x.id)).size===ids.length);
    }
    const token=key(),table='selection_'+token;
    const s={table,touched:Date.now()};
    try{
      query(ids?{ids:ids.map(i=>i.id)}:filters,true,(from,where,args)=>{
        // Only a server-generated hexadecimal identifier is used as a table name.
        db.prepare(`CREATE TEMP TABLE `+table+` AS SELECT c.id,c.revision,c.active,v.trashed,
          (c.author='待补充' OR c.source IN ('手动导入','待补充')) AS incomplete,
          (c.ext!='pdf' AND r.mode!='manual') AS eligible,
          CASE WHEN c.ext!='pdf' AND r.mode='legacy' AND NOT r.failed AND r.version=? THEN r.suggestion END AS suggestion`+
          from+' LEFT JOIN catalog_rating r ON r.song=c.id WHERE '+where).run(ratings.status().algorithm,...args);
      });
      if(ids){
        const expected=new Map(ids.map(r=>[r.id,r]));
        const actual=all('SELECT id,revision,suggestion FROM '+table);
        if(actual.length!==ids.length||actual.some(r=>expected.get(r.id)?.revision!==r.revision||
          (data.mode==='accept'&&expected.get(r.id)?.suggestion!==r.suggestion)))fail(409,'曲谱或评级已变化，请刷新后重选');
      }
      const counts=one(`SELECT count(*) total,count(*) FILTER(WHERE active=1) live,
        count(*) FILTER(WHERE trashed=1) trash,
        count(*) FILTER(WHERE NOT active AND NOT trashed AND incomplete) incomplete,
        count(*) FILTER(WHERE NOT trashed AND eligible) eligible,
        count(*) FILTER(WHERE NOT trashed AND suggestion>0) suggested FROM `+table);
      if(!counts.total)fail(409,'没有匹配曲谱，请刷新');
      if(data.total!==undefined&&counts.total!==data.total)fail(409,'结果数量已变化，请刷新后重新选择');
      s.selection={token,...counts};
    }catch(e){drop(s);throw e;}
    if(old)drop(old);
    sessions.set(uid,s);
    return s;
  }
  function finish(s,reason=''){
    clearTimeout(s.timer);
    s.touched=Date.now();
    s.job.running=false;
    s.job.reason=reason;
    drop(s);
  }
  function handle(me,data,guard){
    if(me.id!==data.account)fail(409,'账号已变化，请刷新');
    const {op,mode,patch,confirmed}=data;
    if(op==='select'){
      check(data.items===undefined);
      return capture(me.id,data).selection;
    }
    let s=sessions.get(me.id);
    if(op==='status')return {job:status(me.id)};
    if(op==='cancel'){
      if(!s?.job||s.job.id!==data.id)fail(409,'任务已变化，请刷新');
      if(s.job.running)finish(s,'已停止，已提交的修改保留');
      return {job:s.job};
    }
    check(op==='start'&&confirmed===true,'请确认批量操作');
    check(['live','unlisted','trash','restore','edit','accept','rate'].includes(mode),'不支持该批量操作');
    if(mode==='edit'){
      validatePatch(patch,false);
      check(!('active' in patch)&&!('state' in patch),'请单独修改上架状态');
    }
    if((mode==='rate'||mode==='accept')&&ratings.status().running)fail(409,'请等待本轮评级结束');
    if(data.items!==undefined)s=capture(me.id,data);
    else if(!s?.table||s.selection.token!==data.token||s.job)fail(409,'选择已失效或任务已提交，请刷新后重选');
    const {selection,table}=s;
    const job=s.job={id:key(),mode,total:selection.total,done:0,changed:0,skipped:0,conflicts:0,failed:0,examples:[],running:true};
    const matches={
      live:r=>!r.trashed&&!r.active&&!r.incomplete,unlisted:r=>!!r.active,
      restore:r=>!!r.trashed,trash:r=>!r.trashed,edit:r=>!r.trashed,
      rate:r=>!r.trashed&&r.eligible,accept:r=>!r.trashed&&r.suggestion
    };
    const read=db.prepare('SELECT t.*,c.revision current FROM '+table+' t LEFT JOIN catalog c ON c.id=t.id WHERE t.rowid>? ORDER BY t.rowid LIMIT ?');
    function apply(items){
      if(!items.length)return;
      try{
        const payload={account:me.id,confirmed:true,items};
        const result=mode==='accept'?ratings.applyLegacy(me,payload):
          mode==='rate'?ratings.enqueue(items,me.id):
          batch(me,{...payload,patch:mode==='edit'?patch:{state:mode}},Date.now());
        job.changed+=result.changed;
        job.skipped+=items.length-result.changed;
      }catch(e){
        if(![400,409].includes(e.status))throw e;
        // A rejected atomic batch has no effects. Isolate the bad entries.
        if(items.length>1){
          const mid=items.length>>1;
          apply(items.slice(0,mid));apply(items.slice(mid));
        }else{
          job.failed++;
          if(job.examples.length<3)job.examples.push(e.message);
        }
      }
    }
    let size=mode==='edit'?16:80;
    function step(){
      if(!job.running)return;
      try{
        guard();
        const before=performance.now();
        const rows=read.all(job.done,size);
        if(!rows.length)throw Error('Selection lost');
        const pending=[];
        for(const r of rows){
          if(!matches[mode](r))job.skipped++;
          else if(r.revision!==r.current)job.conflicts++;
          else pending.push(r);
        }
        apply(pending);
        job.done+=rows.length;
        if(mode==='edit'&&pending.length&&Object.keys(patch).some(k=>k!=='difficulty'))refreshIndex();
        if(job.done===job.total)return finish(s);
        const elapsed=performance.now()-before;
        if(elapsed>16)size=Math.max(4,size>>1);
        else if(elapsed<6)size=Math.min(mode==='edit'?32:100,size+4);
        s.timer=setTimeout(step,3);
      }catch(e){finish(s,e.status===403?'账号或权限已变化，任务已停止':'任务中断，请刷新核对已完成的修改');}
    }
    s.timer=setTimeout(step,5);
    return {job};
  }
  function close(){
    clearInterval(expiry);
    for(const s of sessions.values())clearTimeout(s.timer);
    sessions.clear();
  }
  // A filter-based regrade feeds the shared queue over several event-loop turns.
  function stopRatingJobs(){
    for(const s of sessions.values()){
      if(s.job?.running&&s.job.mode==='rate')finish(s,'评级已取消，停止加入队列');
    }
  }
  return {handle,status,close,stopRatingJobs};
}
