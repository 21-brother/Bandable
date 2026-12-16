import {artistAliases} from './artist-aliases.js';
import {workEditor} from './work-editor.js';
import {importLibrary} from './import-library.js';
const el=id=>document.getElementById(id);
function node(tag,text,style){
  const n=document.createElement(tag);
  if(text!=null)n.textContent=text;
  if(style)n.className=style;
  return n;
}
export function catalogAdmin({songs,request,button,open,run,saveFile,updated,preview}){
  const box=el('catalog-box'),form=el('entry-form'),fields=form.elements,search=el('catalog-search');
  const rows=el('catalog-items'),nav=el('catalog-nav'),notice=el('catalog-notice');
  const batch=el('batch-form'),all=el('catalog-all'),selected=new Map(),tabs=el('catalog-states').children;
  let account=null,current=null,generation=0,offset=0,page=[],state='',mode='',params={},epoch=0;
  let musicEnabled=false,inspection=0,splitStates=false;
  const pageSize=el('catalog-limit'),selectFilter=el('catalog-select-filter');
  const jobBox=el('catalog-job'),meter=el('job-meter'),stop=el('job-stop');
  const actions={live:'批量上架',unlisted:'批量下架',trash:'移入回收站',restore:'恢复曲谱',edit:'批量编辑',accept:'采用评级建议',rate:'加入重评队列'};
  let totalMatches=0,scope=null,bulkEnabled=false,relatedEnabled=false,job=null,jobTimer,jobGeneration=0,selecting=false;
  const number=n=>n.toLocaleString('zh-CN');
  function clearSelection(){
    selected.clear();scope=null;
  }
  function describe(){
    const filters=[...tabs].filter(t=>t.dataset.state===state&&state).map(t=>t.textContent.split(' ')[0]);
    for(const [k,v] of Object.entries(params)){
      if(k==='sort')continue;
      if(k==='missing'){filters.push('仅看待补资料');continue;}
      const field=search.elements.namedItem(k);
      filters.push(field?.selectedOptions?.[0]?.textContent||(k==='source'?'来源 ':'搜索 ')+v);
    }
    return filters.join(' · ')||'整个在线谱库';
  }
  function stopTracking(){clearTimeout(jobTimer);jobGeneration++;}
  function showJob(next){
    stopTracking();
    job=next;
    jobBox.hidden=!job;
    if(!job)return;
    const {id,mode,total,done,changed,skipped,conflicts,failed,examples,running,reason}=job;
    el('job-label').textContent=actions[mode]+(running?' · 进行中':reason?' · 已停止':' · 已完成');
    meter.hidden=!running;meter.max=total;meter.value=done;
    el('job-count').textContent=number(done)+' / '+number(total)+'　'+(mode==='rate'?'已入队 ':'已修改 ')+number(changed)+
      (skipped?'　跳过 '+number(skipped):'')+(conflicts?'　已变化 '+number(conflicts):'')+(failed?'　失败 '+number(failed):'');
    el('job-note').textContent=running?'关闭窗口后继续处理。停止任务会保留已完成的修改。':
      [reason,conflicts?'已跳过处理期间发生变化的曲谱。':'',...examples].filter(Boolean).join(' ');
    stop.hidden=!running;
    if(!running||!box.open)return;
    const token=jobGeneration;
    async function poll(){
      try{
        const result=await request('catalog-bulk',{op:'status',account});
        if(token!==jobGeneration||!box.open)return;
        if(result.job?.id!==id)return load(offset,'任务状态已变化，请核对曲库。');
        showJob(result.job);
        if(!result.job.running)await saved('');
      }catch{
        if(token!==jobGeneration||!box.open)return;
        el('job-note').textContent='暂时无法获取进度，正在重试…';
        jobTimer=setTimeout(poll,3000);
      }
    }
    jobTimer=setTimeout(poll,900);
  }
  stop.onclick=run(async()=>{
    if(!job?.running||!confirm('停止剩余操作？已经提交的修改会保留。'))return;
    const token=job.id;
    const result=await request('catalog-bulk',{op:'cancel',account,id:token});
    if(job?.id!==token)return;
    showJob(result.job);await saved('');
  });
  async function launch(mode,items,patch){
    const session=epoch;
    const body=scope?{token:scope.token}:{items};
    let result;
    try{
      result=await request('catalog-bulk',{op:'start',account,mode,patch,confirmed:true,...body});
    }catch(e){
      if(!e.rejected&&session===epoch){
        if(el('batch-box').open)el('batch-box').close();
        clearSelection();
        await load(offset,'提交结果暂未确认，请先查看任务进度，避免重复提交。');
        return;
      }
      throw e;
    }
    if(session!==epoch)return;
    if(el('batch-box').open)el('batch-box').close();
    clearSelection();showJob(result.job);syncSelection();message();
  }
  selectFilter.onclick=run(async()=>{
    if(!totalMatches||job?.running||selecting)return;
    const id=generation;
    selecting=true;syncSelection();message('正在确认筛选范围…');
    try{
      const snapshot=await request('catalog-bulk',{op:'select',account,filters:{...params,state},total:totalMatches});
      if(id!==generation||!box.open)return;
      selected.clear();scope={...snapshot,description:describe()};
      message('已选中「'+scope.description+'」全部 '+number(scope.total)+' 份。更改筛选条件会取消选择。');
    }catch(e){if(id===generation)message(e.message);}
    finally{selecting=false;syncSelection();}
  });
  pageSize.onchange=()=>load(0);
  artistAliases({request,open,account:()=>account,saved});
  const profiles=workEditor({request,open,account:()=>account,saved});
  el('catalog-work').onclick=()=>profiles.edit([...selected.values()],musicEnabled);
  let timer;
  for(const key of ['instrument','difficulty']){
    for(const opt of fields[key].options){
      search.elements[key==='instrument'?'genre':key].append(opt.cloneNode(true));
      batch.elements[key].append(opt.cloneNode(true));
    }
  }
  const keepGrade=new Option('保留当前评级','');
  fields.difficulty.append(keepGrade);
  let ratingStatus=null,pollTimer,pollId=0;
  const ratingFilter=el('catalog-rating-filter'),progress=el('rating-progress');
  const missingFilter=search.elements.namedItem('missing'),missingCount=el('catalog-missing-count');
  const gradeName=n=>n?fields.difficulty.options[n]?.text:'待评估';
  function eligible(item){
    return item.state!=='trash'&&item.ext!=='pdf'&&item.rating&&item.rating.mode!=='manual';
  }
  function suggested(item){
    return eligible(item)&&item.rating.mode==='legacy'&&!item.rating.failed&&item.rating.suggestion&&
      item.rating.version===ratingStatus?.algorithm;
  }
  function ratingActions(){
    const items=[...selected.values()];
    el('rate-selection').hidden=!ratingStatus;
    el('rate-selection').disabled=!!ratingStatus?.running||!(scope?scope.eligible:items.some(eligible));
    const count=scope?.suggested??items.filter(suggested).length;
    el('accept-ratings').hidden=!count;
    el('accept-ratings').disabled=!!ratingStatus?.running;
    el('accept-ratings').textContent='采用建议 · '+count;
    for(const button of rows.querySelectorAll('.rate-one'))button.disabled=!!ratingStatus?.running||!!job?.running||!!scope;
  }
  function stopPoll(){pollId++;clearTimeout(pollTimer);}
  const toggleRating=el('rating-toggle'),cancelRating=el('rating-cancel');
  let changingRating=false;
  function remainingTime(seconds){
    if(seconds==null)return '正在估算剩余时间…';
    if(seconds<60)return '预计剩余不到 1 分钟';
    const minutes=Math.ceil(seconds/60),hours=Math.floor(minutes/60);
    return '预计剩余 '+(hours?hours+' 小时 ':'')+(minutes%60?minutes%60+' 分钟':'');
  }
  async function controlRating(op){
    const s=ratingStatus,session=epoch;
    if(changingRating||!s?.running||!s.token)return;
    if(op==='cancel'&&!confirm('取消当前队列中所有剩余评级？已完成的评级将保留。取消后不能继续本轮任务。'))return;
    changingRating=toggleRating.disabled=cancelRating.disabled=true;
    stopPoll();
    try{
      const result=await request('catalog-regrade',{account,token:s.token,op,confirmed:op==='cancel'});
      if(session!==epoch||!box.open)return;
      showRating(result);
      if(op==='cancel')await saved('已取消剩余评级，已完成的结果保留。');
    }catch(e){
      if(session===epoch&&box.open)await load(offset,e.message+' 请核对最新评级状态。');
    }finally{
      changingRating=toggleRating.disabled=cancelRating.disabled=false;
    }
  }
  toggleRating.onclick=run(()=>controlRating(ratingStatus?.paused?'resume':'pause'));
  cancelRating.onclick=run(()=>controlRating('cancel'));
  function showRating(s){
    stopPoll();
    ratingStatus=s;
    el('rate-all').hidden=ratingFilter.hidden=!s;
    el('rate-all').disabled=!!s?.running;
    ratingActions();
    progress.hidden=!s?.total&&!s?.cancelled;
    if(progress.hidden)return;
    const {running,paused,done,total,changed,suggested:count,failed,skipped,cancelled=0}=s;
    const meter=el('rating-meter');
    meter.max=total||1;meter.value=done;meter.hidden=!running;
    el('rating-state').textContent=paused?'评级已暂停':running?'正在评级':cancelled?'评级已取消':'上次评级';
    el('rating-count').textContent=number(done)+' / '+number(total+cancelled);
    el('rating-eta').textContent=running&&s.token?(paused?'剩余 '+number(total-done)+' 份':remainingTime(s.etaSeconds)):'';
    el('rating-actions').hidden=!running||!s.token;
    toggleRating.textContent=paused?'继续评级':'暂停评级';
    el('rating-summary').textContent=['更新 '+number(changed)+' 份',count?'历史建议 '+number(count)+' 份':'',
      failed?'失败 '+number(failed)+' 份，保留原值':'',skipped?'跳过 '+number(skipped)+' 份':'',
      cancelled?'已取消 '+number(cancelled)+' 份':''].filter(Boolean).join('　');
    el('rating-hint').hidden=!count||s.unreviewed===false;
    if(!running)return;
    const token=pollId;
    pollTimer=setTimeout(async()=>{
      try{
        const next=await request('catalog-rating-status');
        if(token!==pollId||!box.open)return;
        showRating(next);
        if(!next.running){
          if(!selected.size&&!scope)await load(offset);
          else message((next.cancelled?'评级已取消。':'评级完成。')+'请刷新并重新选择需要操作的曲谱。');
          if(next.changed)await updated();
        }
      }catch{
        if(token===pollId&&box.open)message('暂时无法获取评级进度，点击刷新重试。');
      }
    },paused?5000:1200);
  }
  async function regrade(items,selection=false){
    const session=epoch;
    const targets=items?.filter(eligible).map(({id,revision})=>({id,revision}));
    if(!items&&!confirm('将重评整个在线谱库，不受当前筛选条件限制。人工锁定、PDF 和回收站将跳过，历史评级只生成建议。确认开始？'))return;
    if(selection&&(scope||targets.length>100)){
      const n=scope?.eligible??targets.length;
      if(confirm('将 '+number(n)+' 份可评级曲谱加入重评队列？人工锁定、PDF 和回收站曲谱将跳过。'))await launch('rate',targets);
      return;
    }
    const status=await request('catalog-regrade',{account,scope:items?'selected':'all',items:targets,confirmed:!items});
    if(session!==epoch||!box.open)return;
    clearSelection();syncSelection();message();showRating(status);
  }
  el('rate-all').onclick=run(()=>regrade());
  el('rate-selection').onclick=run(()=>regrade([...selected.values()],true));
  el('accept-ratings').onclick=run(async()=>{
    const session=epoch;
    const items=[...selected.values()].filter(suggested).map(({id,revision,rating})=>({id,revision,suggestion:rating.suggestion}));
    const count=scope?.suggested??items.length;
    if(!count||!confirm('将这 '+number(count)+' 份历史评级替换为建议值，并改为自动评级？旧版未记录来源，请先确认没有需要保留的人工评级。'))return;
    if(scope||items.length>100)return launch('accept',items);
    await request('catalog-accept-ratings',{account,items,confirmed:true});
    if(session===epoch)await saved('已采用 '+items.length+' 份建议，后续按算法版本自动更新');
  });
  missingFilter.onchange=ratingFilter.onchange=()=>query();
  const error=(f,message='')=>{
    const n=f.querySelector('[role=alert]');
    n.hidden=!message;n.textContent=message;
  };
  function message(text=''){
    notice.hidden=!text;notice.textContent=text;
  }
  function edit(item){
    if(!account)return;
    current=item;
    form.reset();error(form);
    fields.file.required=!item;
    keepGrade.hidden=!item?.rating;
    el('entry-rating-hint').hidden=!item?.rating;
    fields.difficulty.options[0].textContent=item?(item.rating?'改用自动评级':'待评估'):'入库时自动评级';
    fields.file.closest('label').hidden=!!item;
    el('entry-heading').textContent=item?'编辑曲谱':'新增曲谱';
    if(item){
      for(const k of ['title','author','source','tags','instrument','difficulty','version','arranger','transcriber'])fields.namedItem(k).value=item[k]??'';
      fields.active.checked=!!item.active;
      if(item.rating){
        keepGrade.textContent='保留当前评级 · '+gradeName(item.difficulty);
        fields.difficulty.value='';
      }
    }
    el('entry-scope').textContent=item?'仅修改《'+item.work.title+'》的这一份曲谱。若歌曲缺少艺人，补齐后会尝试归入同名同艺人的歌曲。':
      '首次入库将按谱面标题和艺人匹配歌曲，关联标签可在歌曲资料中维护。';
    open('entry-box');
  }
  fields.file.onchange=()=>{
    const file=fields.file.files[0];
    if(file&&!fields.namedItem('title').value)fields.namedItem('title').value=file.name.replace(/\.[^.]+$/,'');
  };
  function render(uid){
    if(uid===account)return;
    clear();account=uid;
    songs.setEditors(uid?{
      song:(item,enabled)=>profiles.edit([item],enabled,true),
      version:edit
    }:null);
  }
  function syncSelection(){
    ratingActions();
    const busy=!!job?.running||selecting;
    const n=scope?.total??selected.size,here=scope?page.length:page.filter(s=>selected.has(s.id)).length;
    selectFilter.hidden=!bulkEnabled||!!scope||!totalMatches;
    selectFilter.textContent=selecting?'正在选择…':'全选筛选结果 · '+number(totalMatches);
    selectFilter.disabled=busy||!page.length;
    all.disabled=!page.length||!!scope||busy;
    el('catalog-selection').inert=busy;
    el('rate-all').disabled=busy||!!ratingStatus?.running;
    all.checked=!!here&&here===page.length;all.indeterminate=!!here&&here<page.length;
    el('catalog-selection').hidden=!n;
    el('catalog-count').textContent=(scope?'已跨页全选 ':'已选 ')+number(n)+' 份';
    const items=[...selected.values()],bin=items.some(x=>x.state==='trash');
    for(const key of ['work','batch','live','draft','trash'])el('catalog-'+key).disabled=bin;
    el('catalog-live').disabled=bin||!items.some(r=>!r.active);
    el('catalog-draft').disabled=bin||!items.some(r=>r.active);
    el('catalog-restore').hidden=!bin;
    el('catalog-restore').disabled=el('catalog-delete').disabled=!n||items.some(x=>x.state!=='trash');
    if(scope){
      const usable=scope.total-scope.trash;
      el('catalog-batch').disabled=el('catalog-trash').disabled=!usable;
      el('catalog-live').disabled=usable===scope.live;
      el('catalog-draft').disabled=!scope.live;
      el('catalog-restore').hidden=!scope.trash;
      el('catalog-restore').disabled=!scope.trash;
    }
    for(const id of ['catalog-work','catalog-delete']){
      const b=el(id);
      b.disabled||=!!scope||n>100;
      b.title=scope||n>100?'请手动勾选最多 100 份，逐项核对后操作。':'';
    }
    for(const input of rows.querySelectorAll('input')){
      input.disabled=!!scope||busy;
      input.checked=!!scope||selected.has(input.value);
      input.closest('.catalog-line').classList.toggle('picked',input.checked);
    }
  }
  function select(items,checked){
    const cap=bulkEnabled?300:100;
    if(checked&&selected.size+items.filter(r=>!selected.has(r.id)).length>cap)message(bulkEnabled?'手动勾选最多 300 份。可直接选择全部筛选结果。':'当前后端每次最多选择 100 份。');
    else{
      message();
      for(const item of items)if(checked)selected.set(item.id,item);else selected.delete(item.id);
    }
    syncSelection();
  }
  all.onchange=()=>select(page,all.checked);
  el('catalog-clear').onclick=()=>{clearSelection();message();syncSelection();};
  let suspended=false,opening=false;
  async function inspect(item,trigger){
    if(!account||opening||item.state==='trash')return;
    const id=generation,owner=epoch,admin=el('admin-box'),nested=admin.open;
    const body=el('catalog-body'),top=body.scrollTop,outer=box.scrollTop;
    const active=()=>owner===epoch&&id===generation;
    const restore=()=>{
      if(!active()||!suspended)return;
      suspended=false;
      if(nested&&!admin.open)open('admin-box');
      if(!box.open)open('catalog-box');
      showJob(job);showRating(ratingStatus);
      syncSelection();
      trigger.focus({preventScroll:true});
      box.scrollTop=outer;
      body.scrollTop=top;
    };
    opening=true;
    message('正在打开《'+item.title+'》…');
    try{
      await preview(item,{
        enter(){
          if(!active()||!box.open||!box.matches(':modal')||document.querySelector('dialog[open]:not(#catalog-box):not(#admin-box)'))return false;
          suspended=true;
          stopTracking();stopPoll();message();
          box.close();
          if(nested)admin.close();
          return true;
        },
        restore
      });
    }catch(e){
      restore();
      if(active()&&box.open)message(e.message);
    }finally{
      opening=false;
      if(active()&&box.open&&notice.textContent.startsWith('正在打开《'))message();
    }
  }
  function row(item){
    const line=node('div',null,'catalog-line');
    const input=node('input');input.type='checkbox';input.value=item.id;
    input.setAttribute('aria-label','选择 '+item.title);
    input.onchange=()=>select([item],input.checked);
    const title=button(item.title,()=>songs.manage(item));
    title.className='catalog-name';title.title=item.state==='trash'?'请先恢复曲谱':'查看歌曲资料和曲谱版本 · '+item.title;
    const name=node('div',null,'catalog-main');
    name.append(title,node('small',item.author+' · '+item.ext.toUpperCase()+(item.tracks?' · '+item.tracks+' 轨':'')));
    if(item.work){
      const artists=item.work.artists?.map(a=>a.name).join('、');
      name.append(node('small','歌曲 · '+item.work.title+' · '+item.work.versions+' 版'));
      if(artists&&artists!==item.author)name.append(node('small','艺人 · '+artists));
    }
    const instrument=node('div',item.instrument,'catalog-kind');
    instrument.append(node('small',gradeName(item.difficulty)));
    if(item.rating&&item.ext!=='pdf'){
      const {mode,failed,suggestion}=item.rating;
      const text=failed?'评级失败':mode==='manual'?'人工锁定':mode==='legacy'?
        (suggested(item)?'历史 · 建议'+gradeName(suggestion):'历史评级'):'自动';
      const hint=node('small',text,failed||mode!=='auto'?'rating-protected':'rating-source');
      if(mode==='legacy')hint.title='旧版未记录来源，保留原值直到管理员采用建议';
      instrument.append(hint);
    }
    const source=node('div',item.source,'catalog-source');
    if(item.author==='待补充')name.querySelector('small').className='catalog-missing';
    if(['手动导入','待补充'].includes(item.source)){
      source.classList.add('catalog-missing');
      source.textContent=item.source==='手动导入'?'手动导入 · 待补来源':'待补来源';
    }
    if(!item.difficulty)instrument.querySelector('small').className='catalog-missing';
    const tags=node('div',item.tags?.split(',').map(tag=>'#'+tag).join(' ')||'未加标签','catalog-keywords');
    const related=node('div',item.work?.searchTags?.join(' · ')||'—','catalog-related');
    if(!item.tags)tags.classList.add('catalog-missing');
    const trash=item.state==='trash';
    if(item.version||item.arranger||item.transcriber)name.append(node('small',[item.version,item.arranger&&'改编 '+item.arranger,item.transcriber&&'制谱 '+item.transcriber].filter(Boolean).join(' · ')));
    const status=trash?node('span','回收站','in-bin'):item.active?node('span','已上架','published'):
      item.state==='unlisted'?node('span','已下架','unlisted'):node('span',splitStates?'未上架':'未公开','never-listed');
    const ops=node('div',null,'catalog-ops');
    const download=button('下载',async()=>{
      const session=epoch;
      try{
        const blob=await request('file',{id:item.id});
        if(session===epoch)saveFile(blob,item.filename);
      }catch(e){if(session===epoch)message(e.message);}
    });
    download.title='下载原谱 · '+item.title;
    if(trash){
      line.classList.add('withdrawn');
      for(const b of name.querySelectorAll('button'))b.disabled=true;
      ops.append(node('small','勾选后恢复'));
    }else{
      const view=button('查看',()=>inspect(item,view));
      view.className='catalog-view';
      view.setAttribute('aria-label','查看曲谱 · '+item.title);
      ops.append(view,download);
    }
    if(eligible(item)){
      const again=button('重评',()=>regrade([item]));
      again.className='rate-one';again.disabled=!!ratingStatus?.running;
      again.setAttribute('aria-label','重评 '+item.title);
      ops.append(again);
    }
    line.append(input,name,instrument,source,tags,related,status,ops);
    return line;
  }
  async function load(start=0,success=''){
    if(!account||!box.open)return;
    stopPoll();
    const id=++generation,limit=Number(pageSize.value);
    totalMatches=0;
    missingCount.textContent='';
    rows.replaceChildren();nav.replaceChildren();page=[];syncSelection();
    el('catalog-total').textContent='正在查询…';message();
    for(const tab of tabs)tab.setAttribute('aria-pressed',tab.dataset.state===state);
    try{
      const {items,total,stats,canDelete,ratingStatus:progressState,musicEnabled:enabled,bulkEnabled:supported,relatedTagsEnabled,artistAliasesEnabled,artistScanEnabled,bulkJob}=await request('catalog-admin',{...params,state,offset:start,limit,stats:true});
      if(id!==generation)return;
      el('artist-manage').hidden=!artistAliasesEnabled;
      el('artist-scan').hidden=!artistScanEnabled;
      bulkEnabled=!!supported;relatedEnabled=!!relatedTagsEnabled;
      pageSize.options[2].disabled=!bulkEnabled;
      totalMatches=total;
      if(bulkJob?.running)clearSelection();
      showJob(bulkJob);showRating(progressState);
      batch.elements.difficulty.options[1].textContent=progressState?'改用自动评级':'待评估';
      musicEnabled=!!enabled;
      el('catalog-delete').hidden=!canDelete;
      el('catalog-work').hidden=!items[0]?.work;
      if(!stats)throw Error('曲谱管理需要飞牛后端 0.11.1 或更新版本。');
      if(start&&start>=total)return load(Math.max(0,Math.ceil(total/limit)-1)*limit,success);
      page=items;offset=start;
      splitStates=Object.hasOwn(stats,'unlisted');
      const supportedMissing=Number.isInteger(stats.missingInState);
      el('catalog-missing-filter').hidden=!supportedMissing;
      if(params.missing&&!supportedMissing){
        totalMatches=0;page=[];clearSelection();syncSelection();
        throw Error('请升级后端后再使用待补资料筛选。');
      }
      if(supportedMissing)missingCount.textContent=number(stats.missingInState);
      for(const tab of tabs){
        const key=tab.dataset.state;
        if(key==='unlisted')tab.hidden=!splitStates;
        if(key==='draft'){
          tab.querySelector('span').textContent=splitStates?'未上架':'未公开';
          tab.title=splitStates?'从未公开发布的曲谱':'当前后端尚未区分未上架与已下架';
        }
        tab.querySelector('b').textContent=stats[key||'total']??'';
      }
      el('catalog-total').textContent='共 '+total+' 份';
      const fragment=document.createDocumentFragment();
      for(let i=0;i<items.length;i++){
        fragment.append(row(items[i]));
        if(i%40===39){
          await new Promise(resolve=>setTimeout(resolve,0));
          if(id!==generation)return;
        }
      }
      rows.append(fragment);
      if(!total)rows.append(node('p',stats.total||state||Object.keys(params).length?'没有匹配的曲谱，请重置或调整筛选条件。':'曲库为空，可新增曲谱或批量导入原谱。'));
      syncSelection();
      el('catalog-body').scrollTop=0;
      const prev=button('上一页',()=>load(offset-limit)),next=button('下一页',()=>load(offset+limit));
      prev.disabled=!offset;next.disabled=offset+items.length>=total;
      if(total>limit)nav.append(prev,node('span',offset/limit+1+' / '+Math.ceil(total/limit)),next);
      message(success);
    }catch(e){
      if(id===generation){el('catalog-total').textContent='查询失败';message(success+' '+e.message);}
    }
  }
  function query(){
    clearTimeout(timer);clearSelection();
    params=Object.fromEntries([...new FormData(search)].map(([k,v])=>[k,v.trim()]).filter(([,v])=>v));
    if('difficulty' in params)params.difficulty=Number(params.difficulty);
    if('missing' in params)params.missing=true;
    return load();
  }
  function reset(){
    search.reset();state='';return query();
  }
  for(const tab of tabs)tab.onclick=()=>{state=tab.dataset.state;query();};
  search.onsubmit=run(query);
  search.onchange=e=>{if(e.target.tagName==='SELECT')query();};
  search.oncompositionend=()=>{clearTimeout(timer);timer=setTimeout(query,350);};
  search.oninput=e=>{
    if(e.target.tagName!=='INPUT')return;
    clearTimeout(timer);
    generation++;page=[];totalMatches=0;clearSelection();syncSelection();
    rows.replaceChildren();nav.replaceChildren();message();
    el('catalog-total').textContent='等待查询…';
    if(!e.isComposing)timer=setTimeout(query,350);
  };
  el('catalog-reset').onclick=reset;
  el('catalog-refresh').onclick=query;
  el('catalog-manage').onclick=()=>{suspended=false;open('catalog-box');reset();};
  el('catalog-add').onclick=()=>edit(null);
  const picker=el('picks-box'),pickSearch=el('pick-query'),pickSave=el('pick-save');
  const note=el('pick-note'),limitPicks=9;
  let draftPicks=[],pickRows=[],featureKey='',pickGeneration=0,pickTimer,writing=false;
  function pickTitle(item){
    const title=node('span');
    title.append(node('strong',item.title),node('small',[item.author,item.instrument,item.version,item.ext.toUpperCase()].filter(Boolean).join(' · ')));
    title.title=title.innerText||item.title;
    return title;
  }
  function drawEditor(){
    const chosen=new Set(draftPicks.map(x=>x.id)),full=chosen.size>=limitPicks;
    el('pick-count').textContent='展示顺序  '+chosen.size+' / '+limitPicks;
    el('pick-order').replaceChildren(...draftPicks.map((item,i)=>{
      const line=node('div',null,'pick-row');
      function move(delta){
        const next=i+delta;
        [draftPicks[i],draftPicks[next]]=[draftPicks[next],draftPicks[i]];
        drawEditor();
      }
      const up=button('↑',()=>move(-1)),down=button('↓',()=>move(1));
      up.disabled=!i;down.disabled=i===chosen.size-1;
      up.setAttribute('aria-label','上移 '+item.title);down.setAttribute('aria-label','下移 '+item.title);
      line.append(node('b',i+1),pickTitle(item),up,down,button('移除',()=>{draftPicks.splice(i,1);drawEditor();}));
      return line;
    }));
    if(!chosen.size)el('pick-order').append(node('p','尚未选择曲谱。保存空列表将隐藏首页精选。'));
    el('pick-results').replaceChildren(...pickRows.map(item=>{
      const line=node('div',null,'pick-row'),included=chosen.has(item.id);
      const add=button(included?'已加入':'加入',()=>{draftPicks.push(item);drawEditor();});
      add.disabled=included||full||!featureKey;
      line.append(pickTitle(item),add);return line;
    }));
    if(!pickRows.length)el('pick-results').append(node('p','没有匹配的上架曲谱'));
    pickSave.disabled=!featureKey||writing;
  }
  async function loadPicks(offset=0){
    const serial=++pickGeneration,initial=!featureKey;
    note.textContent='正在读取曲谱…';
    try{
      const result=await request('catalog-admin',{state:'live',q:pickSearch.value.trim(),limit:9,offset,featured:initial});
      if(serial!==pickGeneration||!picker.open)return;
      if(initial){
        if(!result.featureKey)throw Error('请先将飞牛后端升级到 0.15.0');
        featureKey=result.featureKey;draftPicks=result.featured;
      }
      const pages=el('pick-pages');
      pages.replaceChildren();
      if(result.total>9){
        const prev=button('上一页',()=>loadPicks(offset-9)),next=button('下一页',()=>loadPicks(offset+9));
        prev.disabled=!offset;next.disabled=offset+9>=result.total;
        pages.append(prev,node('small',offset/9+1+' / '+Math.ceil(result.total/9)),next);
      }
      pickRows=result.items;note.textContent='';drawEditor();
    }catch(e){if(serial===pickGeneration)note.textContent=e.message;}
  }
  pickSearch.oninput=()=>{
    ++pickGeneration;clearTimeout(pickTimer);pickTimer=setTimeout(()=>loadPicks(),230);
  };
  el('manage-picks').onclick=()=>{
    if(!account||writing)return;
    pickSave.disabled=true;pickSearch.value='';featureKey='';draftPicks=[];pickRows=[];
    for(const id of ['pick-count','pick-results','pick-order','pick-pages'])el(id).replaceChildren();
    open('picks-box');loadPicks();pickSearch.focus();
  };
  picker.onclose=()=>{++pickGeneration;clearTimeout(pickTimer);};
  pickSave.onclick=async()=>{
    if(writing||!featureKey)return;
    const owner=account,items=draftPicks.map(({id,revision})=>({id,revision}));
    writing=true;pickSave.disabled=true;picker.querySelector('.pick-editor').inert=true;
    note.textContent='正在保存…';
    try{
      await request('catalog-feature',{account,items,featureKey});
      if(owner!==account)return;
      picker.close();await saved(items.length?'首页精选已更新，共 '+items.length+' 份':'首页精选已隐藏');
    }catch(e){if(owner===account)note.textContent=e.message;}
    finally{writing=false;pickSave.disabled=false;picker.querySelector('.pick-editor').inert=false;}
  };
  box.onclose=()=>{
    if(box.open||suspended)return;
    stopPoll();stopTracking();clearTimeout(timer);generation++;clearSelection();page=[];rows.replaceChildren();
  };
  async function saved(text,resetFilters=false){
    clearSelection();
    if(resetFilters){search.reset();params={};state='';offset=0;}
    try{await Promise.all([box.open&&load(offset,text),updated(),songs.refresh(text)]);}
    catch{
      if(!account)return;
      const warning=text+'，列表刷新失败，请重新加载。';
      if(box.open)message(warning);else alert(warning);
    }
  }
  const clearImport=importLibrary({open,request,account:()=>account,refresh:()=>saved('已刷新曲库',true)});
  function targets(){
    return [...selected.values()].filter(r=>!['draft','live'].includes(mode)||!!r.active===(mode==='draft'));
  }
  function prepare(kind){
    mode=kind;
    const token=++inspection;
    const items=targets();
    if(!items.length&&!scope)return;
    if(scope&&['edit','live','draft','restore','trash'].indexOf(kind)<0)return;
    batch.reset();error(batch);delete batch.dataset.impact;
    const editing=mode==='edit',publish=mode==='live',deleting=mode==='delete';
    const trash=mode==='trash',restore=mode==='restore';
    const submit=batch.querySelector('button');
    const summary=el('batch-scope');
    summary.hidden=!scope;
    el('batch-summary').parentElement.hidden=!!scope;
    submit.disabled=deleting;
    if(scope){
      const {total,trash:bin,live,incomplete}=scope;
      const count=publish?total-bin-live-incomplete:restore?bin:mode==='draft'?live:total-bin;
      const skip=total-count;
      summary.textContent='范围 · '+scope.description+'（共 '+number(total)+' 份）。将处理 '+number(count)+' 份。'+
        (skip?'跳过 '+number(skip)+' 份。':'')+(publish&&incomplete?'其中 '+number(incomplete)+' 份需先补齐作者或来源。':'')+
        '仅处理全选时匹配的曲谱，之后新增或修改的会跳过。';
      submit.disabled=!count;
    }
    el('batch-heading').textContent=trash?'移入回收站':restore?'从回收站恢复':deleting?'永久删除曲谱':editing?'批量编辑':publish?'批量上架':'批量下架';
    el('batch-fields').hidden=!editing;
    el('batch-related').hidden=!relatedEnabled;
    el('batch-summary').textContent=(deleting?'将永久删除 ':'将修改 ')+items.length+' 首 · 查看曲目';
    el('batch-summary').parentElement.open=deleting;
    el('batch-titles').replaceChildren(...items.map(r=>node('div',r.title+' · '+r.author)));
    el('batch-confirm').hidden=editing;
    batch.elements.confirmed.required=!editing;
    el('batch-confirm').querySelector('span').textContent=trash?'所有用户将无法打开，已收藏的条目显示为灰色。':restore?(splitStates?'从未发布的曲谱恢复为「未上架」，曾经发布的恢复为「已下架」。均不会自动上架。':'恢复后不会自动上架。'):deleting?'确认永久删除所列曲谱，未共享的原件将一并清理，操作无法撤销。':publish?'已逐首确认公开传播及下载授权。':'从首页与搜索中隐藏，已收藏的用户仍可打开。';
    submit.textContent=trash?'确认移入回收站':restore?'确认恢复':deleting?'正在检查引用…':editing?'保存修改':publish?'确认上架':'确认下架';
    open('batch-box');
    if(deleting){
      const refs=items.map(({id,revision,sha})=>({id,revision,sha}));
      const current=()=>token===inspection&&el('batch-box').open;
      request('catalog-delete',{account,items:refs,preview:true}).then(({blocked,impact,impactKey})=>{
        if(!current())return;
        if(blocked.length){
          submit.textContent='暂不可删除';
          error(batch,blocked.map(x=>'《'+x.title+'》仍有关联 · '+x.reasons.join('、')).join('。'));
        }else{
          batch.dataset.impact=impactKey;
          if(impact.users||impact.lists){
            el('batch-confirm').querySelector('span').textContent='确认永久删除，同时移除 '+impact.users+' 个账号的收藏和 '+impact.lists+' 张公开歌单中的相关曲目。此操作无法撤销。';
            batch.elements.confirmed.checked=false;
          }
          submit.textContent='永久删除 '+refs.length+' 份';
          submit.disabled=false;
        }
      }).catch(e=>{
        if(current()){submit.textContent='检查失败';error(batch,e.message);}
      });
    }
  }
  el('catalog-batch').onclick=()=>prepare('edit');
  el('catalog-live').onclick=()=>prepare('live');
  el('catalog-trash').onclick=()=>prepare('trash');
  el('catalog-restore').onclick=()=>prepare('restore');
  el('catalog-delete').onclick=()=>prepare('delete');
  el('catalog-draft').onclick=()=>prepare('draft');
  // Keep the selection and active editor stable until the server replies.
  for(const f of [form,batch]){
    const dialog=f.closest('dialog');
    for(const event of ['cancel','click'])dialog.addEventListener(event,e=>{
      if(f.dataset.busy&&(event==='cancel'||e.target.closest('[data-close]'))){
        e.preventDefault();e.stopPropagation();
      }
    },true);
  }
  batch.onsubmit=run(async()=>{
    const session=epoch;
    const deleting=mode==='delete';
    const patch={},items=targets().map(({id,revision,sha})=>deleting?{id,revision,sha}:{id,revision});
    if(mode==='edit'){
      for(const k of ['author','source','instrument','difficulty','tags','addSearchTags','removeSearchTags']){
        const v=batch.elements[k].value.trim();
        if(v)patch[k]=k==='difficulty'?Number(v):v;
      }
      if(!Object.keys(patch).length)return error(batch,'请填写至少一项。');
      if(patch.difficulty===0&&ratingStatus&&!confirm('所选曲谱将改为自动评级，解除其中的人工锁定。继续吗？'))return;
    }else if(mode==='restore')patch.state=splitStates?'restore':'draft';
    else patch.state=mode==='draft'&&splitStates?'unlisted':mode;
    try{
      if(!deleting&&(scope||items.length>100)){
        await launch(mode==='draft'?'unlisted':mode,items,mode==='edit'?patch:undefined);
        return;
      }
      const confirmed=batch.elements.confirmed.checked;
      const {changed}=deleting?await request('catalog-delete',{account,items,preview:false,confirmed,impactKey:batch.dataset.impact}):
        await request('catalog-batch',{account,items,patch,confirmed});
      if(session!==epoch)return;
      el('batch-box').close();
      const onlyRelated=mode==='edit'&&Object.keys(patch).every(k=>k==='addSearchTags'||k==='removeSearchTags');
      await saved(onlyRelated?'已更新 '+changed+' 首歌曲的关联标签':(deleting?'已永久删除 ':'已更新 ')+changed+' 首曲谱');
    }catch(e){if(session===epoch)error(batch,e.message);}
  });
  form.onsubmit=run(async()=>{
    const active=fields.active.checked,session=epoch;
    const data={active};
    if(fields.difficulty.value!==''){
      data.difficulty=+fields.difficulty.value;
      data.setRating=true;
      if(current?.rating&&current.rating.mode!=='auto'&&!data.difficulty&&
        !confirm('确认改为自动评级？以后算法升级将自动更新当前难度。'))return;
    }
    for(const k of ['title','author','source','tags','instrument','version','arranger','transcriber'])data[k]=fields.namedItem(k).value.trim();
    if(current)data.workId=current.work.id;
    if(active&&!current?.active){
      if(!confirm('已确认《'+data.title+'》的公开传播及下载授权，立即上架？'))return;
      data.confirmed=true;
    }
    if(!active&&current?.active&&!confirm('确认下架《'+data.title+'》？已有收藏者仍可打开。'))return;
    const creating=!current;
    try{
      if(current)await request('catalog-edit',{...data,id:current.id,revision:current.revision});
      else{
        const file=fields.file.files[0];
        if(!file||!file.size||file.size>12*1024*1024)throw Error('请选择不超过 12 MB 的曲谱');
        await request('catalog-create',file,{...data,ext:file.name.split('.').pop().toLowerCase()});
      }
      if(session!==epoch)return;
      el('entry-box').close();
      await saved(creating?'已新增曲谱':'已保存本版曲谱',creating);
    }catch(e){if(session===epoch)error(form,e.message);}
  });
  function clear(){
    stopPoll();stopTracking();job=null;jobBox.hidden=true;totalMatches=0;ratingStatus=null;progress.hidden=true;
    suspended=false;epoch++;generation++;current=null;
    clearTimeout(timer);clearImport();profiles.clear();
    clearSelection();page=[];params={};
    rows.replaceChildren();nav.replaceChildren();el('batch-titles').replaceChildren();
    message();error(batch);error(form);
    form.reset();search.reset();batch.reset();
    for(const id of ['artist-box','picks-box','batch-box','entry-box','catalog-box'])el(id).close();
  }
  return {render};
}
