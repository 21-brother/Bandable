import {workEditor} from './work-editor.js';
import {importLibrary} from './import-library.js';
const el=id=>document.getElementById(id);
function node(tag,text,style){
  const n=document.createElement(tag);
  if(text!=null)n.textContent=text;
  if(style)n.className=style;
  return n;
}
export function catalogAdmin({request,button,open,run,saveFile,updated}){
  const box=el('catalog-box'),form=el('entry-form'),fields=form.elements,search=el('catalog-search');
  const rows=el('catalog-items'),nav=el('catalog-nav'),notice=el('catalog-notice');
  const batch=el('batch-form'),all=el('catalog-all'),selected=new Map(),tabs=el('catalog-states').children;
  let account=null,current=null,generation=0,offset=0,page=[],state='',mode='',params={},epoch=0;
  let musicEnabled=false,inspection=0,splitStates=false;
  const profiles=workEditor({request,open,account:()=>account,saved});
  el('catalog-work').onclick=()=>profiles.edit([...selected.values()],musicEnabled);
  let sourceRequest=null,sourceKey='',timer;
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
    el('rate-selection').disabled=!!ratingStatus?.running||!items.some(eligible);
    const count=items.filter(suggested).length;
    el('accept-ratings').hidden=!count;
    el('accept-ratings').disabled=!!ratingStatus?.running;
    el('accept-ratings').textContent='采用建议 · '+count;
    for(const button of rows.querySelectorAll('.rate-one'))button.disabled=!!ratingStatus?.running;
  }
  function stopPoll(){pollId++;clearTimeout(pollTimer);}
  box.addEventListener('close',stopPoll);
  function showRating(s){
    stopPoll();
    ratingStatus=s;
    el('rate-all').hidden=ratingFilter.hidden=!s;
    el('rate-all').disabled=!!s?.running;
    ratingActions();
    progress.hidden=!s?.total;
    if(!s?.total)return;
    const {running,done,total,changed,suggested:count,failed,skipped}=s;
    const meter=el('rating-meter');
    meter.max=total;meter.value=done;meter.hidden=!running;
    el('rating-summary').textContent=[(running?'正在评级 ':'上次评级 ')+done+' / '+total,
      '更新 '+changed+' 份',count?'历史建议 '+count+' 份':'',failed?'失败 '+failed+' 份，保留原值':'',
      skipped?'跳过 '+skipped+' 份':''].filter(Boolean).join('　');
    el('rating-hint').hidden=!count||s.unreviewed===false;
    if(!running)return;
    const token=pollId;
    pollTimer=setTimeout(async()=>{
      try{
        const next=await request('catalog-rating-status');
        if(token!==pollId||!box.open)return;
        showRating(next);
        if(!next.running){
          sourceRequest=null;
          if(!selected.size)await load(offset);
          else message('评级完成。请刷新并重新选择需要操作的曲谱。');
          if(next.changed)await updated();
        }
      }catch{
        if(token===pollId&&box.open)message('暂时无法获取评级进度，点击刷新重试。');
      }
    },1200);
  }
  async function regrade(items){
    const session=epoch,scope=items?'selected':'all';
    const targets=items?.filter(eligible).map(({id,revision})=>({id,revision}));
    if(!items&&!confirm('重新评估回收站以外的全部曲谱？人工锁定、PDF 和回收站将跳过。历史评级只生成建议。'))return;
    const status=await request('catalog-regrade',{account,scope,items:targets,confirmed:!items});
    if(session!==epoch||!box.open)return;
    selected.clear();syncSelection();message();showRating(status);
  }
  el('rate-all').onclick=run(()=>regrade());
  el('rate-selection').onclick=run(()=>regrade([...selected.values()]));
  el('accept-ratings').onclick=run(async()=>{
    const session=epoch;
    const items=[...selected.values()].filter(suggested).map(({id,revision,rating})=>({id,revision,suggestion:rating.suggestion}));
    if(!items.length||!confirm('将这 '+items.length+' 份历史评级替换为建议值，并改为自动评级？旧版未记录来源，请先确认没有需要保留的人工评级。'))return;
    await request('catalog-accept-ratings',{account,items,confirmed:true});
    if(session===epoch)await saved('已采用 '+items.length+' 份建议，后续按算法版本自动更新');
  });
  ratingFilter.onchange=()=>query();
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
    open('entry-box');
  }
  fields.file.onchange=()=>{
    const file=fields.file.files[0];
    if(file&&!fields.namedItem('title').value)fields.namedItem('title').value=file.name.replace(/\.[^.]+$/,'');
  };
  // Keep staff data out of public song objects, personal collections and local history.
  function render(uid){
    const online=[...document.querySelectorAll('#list [data-catalog-id]')];
    el('manage-scores').hidden=!uid;
    if(uid!==account){
      clear();account=uid;
      for(const row of online){
        row.querySelector('.staff-source')?.remove();
        row.querySelector('.staff-edit')?.remove();
        row.querySelector('.toolbar button').hidden=false;
      }
    }
    if(!uid||!online.length)return;
    const ids=online.map(r=>r.dataset.catalogId);
    const key=JSON.stringify(online.map(r=>[r.dataset.catalogId,r.dataset.catalogRevision]));
    if(key!==sourceKey||!sourceRequest){
      sourceKey=key;
      sourceRequest=request('catalog-admin',{ids,limit:ids.length});
    }
    const pending=sourceRequest;
    pending.then(({items})=>{
      if(account!==uid||pending!==sourceRequest)return;
      const map=new Map(items.map(s=>[s.id,s]));
      for(const row of online){
        const item=map.get(row.dataset.catalogId);
        if(!row.isConnected||!item||row.querySelector('.staff-source'))continue;
        const source=node('small','来源 · '+item.source,'staff-source');
        source.title=item.source;row.querySelector('.piece>span').append(source);
        const action=button('编辑',()=>edit(item));
        action.className='staff-edit';
        action.title='编辑曲谱 · '+item.title;action.setAttribute('aria-label',action.title);
        const bar=row.querySelector('.toolbar');
        bar.prepend(action);
      }
    }).catch(()=>{if(sourceRequest===pending)sourceRequest=null;});
  }
  function syncSelection(){
    ratingActions();
    const n=selected.size,here=page.filter(s=>selected.has(s.id)).length;
    all.disabled=!page.length;
    all.checked=!!here&&here===page.length;all.indeterminate=!!here&&here<page.length;
    el('catalog-selection').hidden=!n;
    el('catalog-count').textContent='已选 '+n+' 份';
    const items=[...selected.values()],bin=items.some(x=>x.state==='trash');
    for(const key of ['work','batch','live','draft','trash'])el('catalog-'+key).disabled=bin;
    el('catalog-live').disabled=bin||!items.some(r=>!r.active);
    el('catalog-draft').disabled=bin||!items.some(r=>r.active);
    el('catalog-restore').hidden=!bin;
    el('catalog-restore').disabled=el('catalog-delete').disabled=!n||items.some(x=>x.state!=='trash');
    for(const input of rows.querySelectorAll('input')){
      input.checked=selected.has(input.value);
      input.closest('.catalog-line').classList.toggle('picked',input.checked);
    }
  }
  function select(items,checked){
    if(checked&&selected.size+items.filter(r=>!selected.has(r.id)).length>100)message('最多选择 100 首，请分批处理。');
    else{
      message();
      for(const item of items)if(checked)selected.set(item.id,item);else selected.delete(item.id);
    }
    syncSelection();
  }
  all.onchange=()=>select(page,all.checked);
  el('catalog-clear').onclick=()=>{selected.clear();message();syncSelection();};
  function row(item){
    const line=node('div',null,'catalog-line');
    const input=node('input');input.type='checkbox';input.value=item.id;
    input.setAttribute('aria-label','选择 '+item.title);
    input.onchange=()=>select([item],input.checked);
    const title=button(item.title,()=>edit(item));
    title.className='catalog-name';title.title=item.title;
    const name=node('div',null,'catalog-main');
    name.append(title,node('small',item.author+' · '+item.ext.toUpperCase()+(item.tracks?' · '+item.tracks+' 轨':'')));
    if(item.work){
      const entry=button('歌曲 · '+item.work.title+' · '+item.work.versions+' 版',()=>profiles.edit([item],musicEnabled));
      entry.className='work-admin';entry.title='编辑歌曲资料与版本归属';
      name.append(entry);
      if(item.work.searchTags?.length){
        const tags=node('small','关联 · '+item.work.searchTags.join('、'),'work-tag-summary');
        tags.title=tags.textContent;name.append(tags);
      }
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
    const tags=node('div',item.tags||'未加标签','catalog-keywords');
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
    }else ops.append(button('编辑',()=>edit(item)),download);
    if(eligible(item)){
      const again=button('重评',()=>regrade([item]));
      again.className='rate-one';again.disabled=!!ratingStatus?.running;
      again.setAttribute('aria-label','重评 '+item.title);
      ops.append(again);
    }
    line.append(input,name,instrument,source,tags,status,ops);
    return line;
  }
  async function load(start=0,success=''){
    if(!account||!box.open)return;
    stopPoll();
    const id=++generation,limit=params.rating==='legacy'?100:20;
    rows.replaceChildren();nav.replaceChildren();page=[];syncSelection();
    el('catalog-total').textContent='正在查询…';message();
    for(const tab of tabs)tab.setAttribute('aria-pressed',tab.dataset.state===state);
    try{
      const {items,total,stats,canDelete,ratingStatus:progressState,musicEnabled:enabled}=await request('catalog-admin',{...params,state,offset:start,limit,stats:true});
      if(id!==generation)return;
      showRating(progressState);
      batch.elements.difficulty.options[1].textContent=progressState?'改用自动评级':'待评估';
      musicEnabled=!!enabled;
      el('catalog-delete').hidden=!canDelete;
      el('catalog-work').hidden=!items[0]?.work;
      if(!stats)throw Error('曲谱管理需要飞牛后端 0.11.1 或更新版本。');
      if(start&&start>=total)return load(Math.max(0,Math.ceil(total/limit)-1)*limit,success);
      page=items;offset=start;
      splitStates=Object.hasOwn(stats,'unlisted');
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
      for(const item of items)rows.append(row(item));
      if(!total)rows.append(node('p',stats.total?'没有匹配的曲谱，请重置或调整筛选条件。':'曲库为空，可新增曲谱或批量导入原谱。'));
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
    clearTimeout(timer);selected.clear();
    params=Object.fromEntries([...new FormData(search)].map(([k,v])=>[k,v.trim()]).filter(([,v])=>v));
    if('difficulty' in params)params.difficulty=Number(params.difficulty);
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
    generation++;page=[];selected.clear();syncSelection();
    rows.replaceChildren();nav.replaceChildren();message();
    el('catalog-total').textContent='等待查询…';
    if(!e.isComposing)timer=setTimeout(query,350);
  };
  el('catalog-reset').onclick=reset;
  el('catalog-refresh').onclick=query;
  el('manage-scores').onclick=el('catalog-manage').onclick=()=>{open('catalog-box');reset();};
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
  box.onclose=()=>{clearTimeout(timer);generation++;selected.clear();page=[];rows.replaceChildren();};
  async function saved(text,resetFilters=false){
    selected.clear();sourceRequest=null;
    if(resetFilters){search.reset();params={};state='';offset=0;}
    try{await Promise.all([load(offset,text),updated()]);}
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
    if(!items.length)return;
    batch.reset();error(batch);delete batch.dataset.impact;
    const editing=mode==='edit',publish=mode==='live',deleting=mode==='delete';
    const trash=mode==='trash',restore=mode==='restore';
    const submit=batch.querySelector('button');
    submit.disabled=deleting;
    el('batch-heading').textContent=trash?'移入回收站':restore?'从回收站恢复':deleting?'永久删除曲谱':editing?'批量编辑':publish?'批量上架':'批量下架';
    el('batch-fields').hidden=!editing;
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
      for(const k of ['author','source','instrument','difficulty','tags']){
        const v=batch.elements[k].value.trim();
        if(v)patch[k]=k==='difficulty'?Number(v):v;
      }
      if(!Object.keys(patch).length)return error(batch,'请填写至少一项。');
      if(patch.difficulty===0&&ratingStatus&&!confirm('所选曲谱将改为自动评级，解除其中的人工锁定。继续吗？'))return;
    }else if(mode==='restore')patch.state=splitStates?'restore':'draft';
    else patch.state=mode==='draft'&&splitStates?'unlisted':mode;
    try{
      const confirmed=batch.elements.confirmed.checked;
      const {changed}=deleting?await request('catalog-delete',{account,items,preview:false,confirmed,impactKey:batch.dataset.impact}):
        await request('catalog-batch',{account,items,patch,confirmed});
      if(session!==epoch)return;
      el('batch-box').close();
      await saved((deleting?'已永久删除 ':'已更新 ')+changed+' 首曲谱');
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
      await saved(creating?'已新增曲谱':'已保存修改',creating);
    }catch(e){if(session===epoch)error(form,e.message);}
  });
  function clear(){
    stopPoll();ratingStatus=null;progress.hidden=true;
    epoch++;generation++;current=sourceRequest=null;
    clearTimeout(timer);clearImport();profiles.clear();
    selected.clear();page=[];params={};sourceKey='';
    rows.replaceChildren();nav.replaceChildren();el('batch-titles').replaceChildren();
    message();error(batch);error(form);
    form.reset();search.reset();batch.reset();
    for(const id of ['picks-box','batch-box','entry-box','catalog-box'])el(id).close();
  }
  return {render};
}
