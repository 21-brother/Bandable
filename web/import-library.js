// A local multi-select is converted to the same format as a standalone library.
// The server always independently verifies the bytes, permissions and duplicate IDs.
const el=id=>document.getElementById(id);
const MiB=1024*1024;
export async function toPackage(files){
  if(!files.length||files.length>100)throw Error('每次请选择 1 至 100 份原谱');
  if(files.some(f=>/\.riffpack$/i.test(f.name))){
    if(files.length!==1||files[0].size>17*MiB)throw Error('请单独选择一份不超过 17 MiB 的曲库包');
    return files[0];
  }
  if(files.reduce((n,f)=>n+f.size,0)>12*MiB)throw Error('原谱总量超过 12 MiB，请分批导入');
  const items=[];
  for(const file of files){
    const ext=file.name.split('.').pop().toLowerCase();
    const bytes=new Uint8Array(await file.arrayBuffer());
    if(!bytes.length||!['gp','gp3','gp4','gp5','gpx','mxl','xml','musicxml','pdf'].includes(ext))throw Error('文件为空或格式不支持 · '+file.name);
    const digest=await crypto.subtle.digest('SHA-256',bytes);
    const sha=Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,'0')).join('');
    let encoded='';
    for(let i=0;i<bytes.length;i+=24576)encoded+=btoa(String.fromCharCode(...bytes.subarray(i,i+24576)));
    items.push({title:file.name.replace(/\.[^.]+$/,'').slice(0,150),ext,sha,file:encoded,
      instrument:'其他',author:'待补充',source:'手动导入',difficulty:0,review:true});
  }
  return new Blob([JSON.stringify({format:'riffroom-library',items})],{type:'application/octet-stream'});
}

export function importLibrary({open,request,account,refresh}){
  const box=el('import-box'),input=el('import-files'),rows=el('import-rows');
  const summary=el('import-summary'),publish=el('import-publish'),submit=el('import-submit');
  const close=box.querySelector('[data-close]');
  const sync=el('import-tags');
  let pack=null,requestId=0,committing=false,preview=null;
  sync.onchange=()=>{submit.disabled=!preview?.added&&!sync.checked;};
  function reset(){
    requestId++;pack=preview=null;
    sync.checked=false;sync.closest('label').hidden=true;
    rows.replaceChildren();
    summary.textContent='';
    publish.checked=false;publish.closest('label').hidden=true;
    submit.disabled=true;
  }
  function clear(){
    reset();input.value='';box.close();
  }
  el('catalog-import').onclick=()=>{clear();open('import-box');};
  box.addEventListener('cancel',e=>{if(committing)e.preventDefault();});
  box.addEventListener('close',()=>{if(!box.open){reset();input.value='';}});
  input.onchange=async()=>{
    reset();
    const id=requestId,files=Array.from(input.files);
    if(!files.length)return;
    summary.textContent='正在核对原谱和重复曲目…';
    try{
      const payload=await toPackage(files);
      if(id!==requestId)return;
      const result=await request('catalog-import',payload,{preview:true,publish:false});
      if(id!==requestId)return;
      if(result.tagSchema!==2)throw Error('批量导入双标签需要飞牛后端 0.13.0，请先升级。');
      pack=payload;preview=result;
      if(result.canRefresh){
        sync.closest('label').hidden=false;
        el('import-tags-note').textContent='同时更新 '+result.canRefresh+' 份重复谱的曲谱标签，并为对应歌曲追加关联标签。只更新原件与旧标签均匹配的曲谱。';
      }
      let ready=0;
      for(const item of result.items){
        const line=document.createElement('div'),title=document.createElement('span'),flag=document.createElement('b');
        title.textContent=item.title+' · '+item.author;
        title.title=item.source;
        if(item.tags||item.searchTags.length){
          const details=document.createElement('small');
          details.textContent=[item.tags&&'曲谱 · '+item.tags,item.searchTags.length?'关联 · '+item.searchTags.join('、'):''].filter(Boolean).join(' ／ ');
          title.append(details);
        }
        flag.textContent=item.canRefresh?'可更新标签':item.skip?'重复，跳过':item.review?'仅存草稿':'可选上架';
        if(!item.skip&&!item.review)ready++;
        line.append(title,flag);rows.append(line);
      }
      summary.textContent='可新增 '+result.added+' 份，重复 '+result.skipped+' 份。关联标签由同一首歌的所有版本共享，仅用于搜索。重复项默认跳过。';
      publish.closest('label').hidden=!ready;
      el('import-ready').textContent='已确认授权，同时上架可发布的 '+ready+' 首';
      submit.disabled=!result.added;
    }catch(e){if(id===requestId)summary.textContent=e.message;}
  };
  submit.onclick=async()=>{
    if(!pack||committing)return;
    const id=requestId;
    committing=submit.disabled=input.disabled=close.disabled=sync.disabled=publish.disabled=true;
    summary.textContent='正在导入，请稍候…';
    try{
      const result=await request('catalog-import',pack,{preview:false,publish:publish.checked,confirmed:publish.checked,refreshTags:sync.checked,refreshKey:preview.refreshKey,account:account()});
      if(id!==requestId)return;
      reset();input.value='';
      summary.textContent='已新增 '+result.added+' 首，其中上架 '+result.published+' 首、草稿 '+(result.added-result.published)+' 首，更新标签 '+result.refreshed+' 份，跳过重复 '+(result.skipped-result.refreshed)+' 份。';
      try{await refresh();}catch{summary.textContent+=' 请重新打开曲库刷新列表。';}
    }catch(e){
      if(id===requestId){summary.textContent=e.message+'。请重新预览或重试，已入库的原件会自动跳过。';submit.disabled=false;}
    }finally{committing=input.disabled=close.disabled=sync.disabled=publish.disabled=false;}
  };
  return clear;
}
