// A selection is one user operation. Only the individual HTTP transactions
// are bounded by the existing fnOS API. Keep serialized batches as Blobs.
const el=id=>document.getElementById(id);
const MiB=1024*1024;
const prefix='{"format":"riffroom-library","items":[';
const binary={type:'application/octet-stream'};
const digest=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');

async function* entries(files){
  for(const file of files){
    if(/\.riffpack$/i.test(file.name)){
      let pack;
      try{pack=JSON.parse(await file.text());}catch{throw Error('无法读取曲库包 · '+file.name);}
      if(pack?.format!=='riffroom-library'||!Array.isArray(pack.items)||!pack.items.length)throw Error('曲库包格式无效 · '+file.name);
      for(const item of pack.items){
        if(typeof item?.file!=='string'||!item.file.length||item.file.length>16*MiB)throw Error('原件为空或超过 12 MiB · '+file.name);
        const bytes=Uint8Array.from(atob(item.file),c=>c.charCodeAt(0));
        if(!bytes.length||await digest(bytes)!==item.sha)throw Error('原谱校验失败 · '+(item.title||file.name));
        yield [item,bytes.length];
      }
      continue;
    }
    const ext=file.name.split('.').pop().toLowerCase();
    if(!file.size||!['gp','gtp','gp3','gp4','gp5','gpx','mxl','xml','musicxml','pdf'].includes(ext))throw Error('文件为空或格式不支持 · '+file.name);
    if(file.size>12*MiB)throw Error('单份原谱超过 12 MiB · '+file.name);
    const bytes=new Uint8Array(await file.arrayBuffer());
    let encoded='';
    for(let i=0;i<bytes.length;i+=24576)encoded+=btoa(String.fromCharCode(...bytes.subarray(i,i+24576)));
    yield [{title:file.name.replace(/\.[^.]+$/,'').slice(0,150),ext,sha:await digest(bytes),file:encoded,
      instrument:'其他',author:'待补充',source:'手动导入',difficulty:0,review:true},bytes.length];
  }
}

// Single payload helper used by the original raw-file importer and tests.
export async function toPackage(files){
  if(!files.length)throw Error('请选择曲谱');
  if(files.some(f=>/\.riffpack$/i.test(f.name))){
    if(files.length!==1)throw Error('多包请选择批量导入');
    return files[0];
  }
  const items=[];
  for await(const [item] of entries(files))items.push(item);
  return new Blob([JSON.stringify({format:'riffroom-library',items})],binary);
}

export async function planImports(files,progress=()=>{},current=()=>true){
  const batches=[],seen=new Set(),ids=new Map();
  let parts=[],size=0,wire=prefix.length+2,duplicates=0;
  function flush(){
    if(!parts.length)return;
    batches.push({pack:new Blob([prefix,parts.join(','),']}'],binary)});
    parts=[];size=0;wire=prefix.length+2;
  }
  for await(const [item,bytes] of entries(files)){
    if(!current())return null;
    const id=item.id??'import-'+item.sha;
    if(typeof id!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/.test(id))throw Error('曲谱编号无效 · '+item.title);
    if(ids.has(id)&&ids.get(id)!==item.sha)throw Error('曲谱编号冲突 · '+id);
    ids.set(id,item.sha);
    if(seen.has(item.sha)){duplicates++;continue;}
    seen.add(item.sha);
    const line=JSON.stringify(item),length=new Blob([line]).size;
    if(length+prefix.length+2>17*MiB)throw Error('单份曲谱资料过大 · '+item.title);
    if(parts.length>=100||size+bytes>12*MiB||wire+length+1>17*MiB)flush();
    parts.push(line);size+=bytes;wire+=length+1;
    if(seen.size%25===0)progress(seen.size);
  }
  flush();
  if(!batches.length)throw Error('没有可导入的曲谱');
  return {batches,duplicates};
}

// The preview is ordered like the package. Never count files that were already
// present, or accept a matching title, total count or ID alone as proof.
export async function verifyImport({pack,preview,request,current,progress,wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))}){
  if(!preview.added)return null;
  const {items}=JSON.parse(await pack.text());
  const targets=new Map();
  for(const [i,row] of preview.items.entries()){
    if(row.skip)continue;
    const {id,sha}=items[i];
    targets.set(id??'import-'+sha,sha);
  }
  if(targets.size!==preview.added)return null;
  const ids=[...targets.keys()];
  for(const delay of [0,1500,3000,5000,8000,12000,15000,15000,15000]){
    if(!current())return null;
    if(delay)await wait(delay);
    if(!current())return null;
    let rows;
    try{
      const page=await request('catalog-admin',{ids,limit:ids.length},undefined,6000,{quiet:true});
      rows=page.items;
    }catch(e){
      if(e.rejected||e.status===429)throw e;
      continue;
    }
    if(!current())return null;
    const found=new Map(rows.filter(r=>targets.has(r.id)&&targets.get(r.id)===r.sha).map(r=>[r.id,r]));
    progress(found.size,targets.size);
    if(found.size===targets.size){
      const verified=[...found.values()];
      return {total:found.size,live:verified.filter(r=>r.state==='live').length,
        draft:verified.filter(r=>r.state==='draft').length,trash:verified.filter(r=>r.state==='trash').length,
        unrated:verified.filter(r=>!r.difficulty).length};
    }
  }
  return null;
}

export function importLibrary({open,request,account,refresh}){
  const box=el('import-box'),input=el('import-files'),rows=el('import-rows');
  const summary=el('import-summary'),publish=el('import-publish'),submit=el('import-submit');
  const close=box.querySelector('[data-close]'),sync=el('import-tags'),pause=el('import-pause');
  const progress=el('import-progress');
  let task=null,generation=0,running=false,paused=false;
  const current=id=>id===generation&&box.open;
  function controls(){
    const locked=!!task?.started;
    input.disabled=close.disabled=running;
    publish.disabled=sync.disabled=locked;
    submit.disabled=running||!task||(!task.added&&!sync.checked);
    submit.textContent=task?.checking?'再次核对':locked?'继续导入':'确认导入';
    pause.hidden=!running||task.index+1>=task.batches.length;
    pause.disabled=paused;
    pause.textContent=paused?'将在本批完成后暂停':'本批完成后暂停';
  }
  pause.onclick=()=>{paused=true;controls();};
  sync.onchange=controls;
  function reset(){
    generation++;task=null;running=paused=false;
    sync.checked=publish.checked=false;
    sync.closest('label').hidden=publish.closest('label').hidden=true;
    rows.replaceChildren();summary.textContent='';progress.hidden=true;
    controls();
  }
  function clear(){reset();input.value='';box.close();}
  el('catalog-import').onclick=()=>{clear();open('import-box');};
  box.addEventListener('cancel',e=>{if(running)e.preventDefault();});
  box.addEventListener('close',()=>{if(!box.open){reset();input.value='';}});
  function draw(item){
    const line=document.createElement('div'),title=document.createElement('span'),flag=document.createElement('b');
    title.textContent=item.title+' · '+item.author;title.title=item.source;
    if(item.tags||item.searchTags?.length){
      const details=document.createElement('small');
      details.textContent=[item.tags&&'曲谱 · '+item.tags,item.searchTags?.length?'关联 · '+item.searchTags.join('、'):''].filter(Boolean).join(' ／ ');
      title.append(details);
    }
    flag.textContent=item.canRefresh?'可更新标签':item.skip?'重复，跳过':item.review?'仅存草稿':'可选上架';
    line.append(title,flag);rows.append(line);
  }
  input.onchange=async()=>{
    reset();
    const id=generation,files=Array.from(input.files);
    if(!files.length)return;
    summary.textContent='正在校验文件…';
    try{
      const plan=await planImports(files,n=>{summary.textContent='已校验 '+n+' 份曲谱…';},()=>current(id));
      if(!current(id))return;
      let added=0,ready=0,canRefresh=0,skipped=plan.duplicates;
      progress.hidden=false;progress.max=plan.batches.length;progress.value=0;
      for(const [i,batch] of plan.batches.entries()){
        summary.textContent='正在预览第 '+(i+1)+' / '+plan.batches.length+' 批，尚未入库。';
        const result=await request('catalog-import',batch.pack,{preview:true,publish:false});
        if(!current(id))return;
        if(result.tagSchema!==2||!result.preview||result.items.length!==result.added+result.skipped)throw Error('未收到完整预览，请核对后端版本。');
        batch.preview=result;
        added+=result.added;skipped+=result.skipped;canRefresh+=result.canRefresh||0;
        for(const item of result.items){
          draw(item);
          if(!item.skip&&!item.review)ready++;
        }
        progress.value=i+1;
      }
      progress.hidden=true;
      task={...plan,added,index:0,owner:account(),skipped:plan.duplicates,addedNow:0,live:0,refreshed:0,unrated:0,verified:0};
      sync.closest('label').hidden=!canRefresh;
      el('import-tags-note').textContent='同时更新 '+canRefresh+' 份重复谱的曲谱标签，并为对应歌曲追加关联标签。';
      publish.closest('label').hidden=!ready;
      el('import-ready').textContent='已确认授权，同时上架可发布的 '+ready+' 份';
      summary.textContent='可新增 '+added+' 份，重复 '+skipped+' 份。'+(plan.batches.length>1?
        '确认后自动处理 '+plan.batches.length+' 批。每批单独保存，中断后可重新选择同一批文件续传。':'重复项默认跳过。');
      controls();
    }catch(e){if(current(id)){reset();summary.textContent=e.message;input.value='';}}
  };
  const report=t=>'新增 '+t.addedNow+' 份，'+(t.verified?'另核实在库 '+t.verified+' 份，':'')+
    '其中上架 '+t.live+' 份、草稿 '+(t.addedNow+t.verified-t.live)+' 份。更新标签 '+t.refreshed+
    ' 份，跳过重复 '+t.skipped+' 份，待评估 '+t.unrated+' 份。';
  async function runBatch(t,batch,id){
    const {pack,preview}=batch;
    const label='第 '+(t.index+1)+' / '+t.batches.length+' 批 · ';
    const refreshTags=t.tags&&!!preview.canRefresh;
    if(!preview.added&&!refreshTags){t.skipped+=preview.skipped;return;}
    if(!t.checking){
      const start=Date.now();
      const tick=()=>{
        if(current(id))summary.textContent=label+(preview.added?'导入并评级 '+preview.added+' 份':'更新标签')+
          ' · 已等待 '+Math.floor((Date.now()-start)/1000)+' 秒。已完成 '+(t.addedNow+t.verified)+' 份。';
      };
      tick();const timer=setInterval(tick,1000);
      try{
        const r=await request('catalog-import',pack,{preview:false,publish:t.publish,confirmed:t.publish,
          refreshTags,refreshKey:preview.refreshKey,account:t.owner},undefined,{quiet:true});
        if(!current(id))return;
        if(r?.preview!==false||!Number.isInteger(r.added)||r.added+r.skipped!==preview.items.length)throw Error('导入回执不完整');
        t.addedNow+=r.added;t.live+=r.published;t.refreshed+=r.refreshed||0;
        t.skipped+=r.skipped-(r.refreshed||0);t.unrated+=r.unrated||0;
        return;
      }catch(e){
        if(!current(id))return;
        if(e.rejected)throw e;
        t.checking=true;
      }finally{clearInterval(timer);}
    }
    if(refreshTags)throw Error('未收到完整回执，请核对已更新标签后重新选择原文件预览。');
    summary.textContent=label+'未收到回执，可能仍在处理，正在核对入库结果…';
    const r=await verifyImport({pack,preview,request,current:()=>current(id),progress:(n,total)=>{
      summary.textContent=label+'已核对 '+n+' / '+total+' 份，等待整批写入。';
    }});
    if(!current(id))return;
    if(!r||r.trash||r.live+r.draft!==r.total)throw Error('尚未确认本批入库结果。请再次核对或重新选择文件预览。');
    t.verified+=r.total;t.live+=r.live;t.skipped+=preview.skipped;t.unrated+=r.unrated;
    t.checking=false;
  }
  submit.onclick=async()=>{
    if(!task||running||submit.disabled)return;
    const t=task,id=generation;
    if(!t.started)Object.assign(t,{started:true,tags:sync.checked,publish:publish.checked});
    running=true;paused=false;
    progress.hidden=false;progress.value=t.index;
    try{
      while(t.index<t.batches.length){
        if(account()!==t.owner)throw Error('账号已变化，请重新预览。');
        controls();
        await runBatch(t,t.batches[t.index],id);
        if(!current(id))return;
        t.batches[t.index]=null;
        progress.value=++t.index;
        if(paused&&t.index<t.batches.length)break;
      }
      if(t.index===t.batches.length){
        reset();input.value='';
        summary.textContent='导入完成。'+report(t);
      }else summary.textContent='已暂停，完成 '+t.index+' / '+t.batches.length+' 批。'+report(t);
    }catch(e){
      if(!current(id))return;
      summary.textContent='第 '+(t.index+1)+' 批暂停。'+e.message+' 已完成 '+t.index+' 批。'+report(t);
      if(t.checking&&t.tags&&t.batches[t.index].preview.canRefresh){
        task=null;input.value='';
      }
    }finally{
      if(current(id)){running=false;controls();}
    }
    if(t.index||t.checking){
      const epoch=generation;
      try{await refresh();}catch{if(current(epoch))summary.textContent+=' 请重新打开曲库刷新列表。';}
    }
  };
  return clear;
}
