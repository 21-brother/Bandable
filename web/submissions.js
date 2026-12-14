const el=id=>document.getElementById(id);
const node=(tag,text)=>Object.assign(document.createElement(tag),{textContent:text});
const status={approved:'已上架',withdrawn:'已撤回',pending:'等待审核',rejected:'已驳回'};
export function submissions({getFile,request,login,button,open,run,home}){
  const box=el('submission-box'),form=el('submit-form'),rows=el('submission-history');
  let owner,version=0,original;
  const choose=form.elements.file;
  function clearOriginal(){
    original=null;choose.required=true;choose.closest('label').hidden=false;
    el('cloud-original').hidden=true;form.reset();
  }
  async function fromCloud(song){
    if(!login()||song.account!==owner||!song.asset)return;
    const n=++version,record=await getFile(song);
    if(song.account!==owner||n!==version)return;
    clearOriginal();
    original=new File([record.blob],song.title+'.'+song.ext);
    choose.required=false;choose.closest('label').hidden=true;
    el('cloud-original').hidden=false;el('cloud-original').textContent='个人云谱 · '+original.name;
    form.elements.namedItem('title').value=song.title;
    form.elements.difficulty.value=song.difficulty||0;
    tab(true);
  }
  box.addEventListener('close',clearOriginal);
  function reset(){
    if(owner===home().me?.id)return;
    owner=home().me?.id;version++;box.close();form.reset();rows.replaceChildren();
  }
  function tab(write){
    version++;
    form.hidden=!write;rows.hidden=write;
    el('submit-new').setAttribute('aria-pressed',write);
    el('submit-history').setAttribute('aria-pressed',!write);
    open('submission-box');box.scrollTop=0;
  }
  async function history(offset=0){
    if(!login())return;
    tab(false);
    const n=version,account=owner;
    rows.textContent='正在加载…';
    const result=await request('my-submissions',{account,offset});
    if(n!==version)return;
    rows.replaceChildren();
    for(const entry of result.items){
      const row=node('article','');
      const label=entry.state==='approved'&&!entry.active?'已下架':status[entry.state];
      row.append(node('strong',entry.title+' · '+label),node('small',entry.author+' · '+new Date(entry.updated).toLocaleString('zh-CN')));
      if(entry.reason)row.append(node('p',entry.reason));
      if(entry.state==='pending')row.append(button('撤回投稿',async()=>{
        if(!confirm('确认撤回《'+entry.title+'》？'))return;
        await request('withdraw-score',{account,id:entry.id});
        if(n===version)await history(offset);
      }));
      rows.append(row);
    }
    if(!rows.childElementCount)rows.textContent='暂无投稿。提交后可在这里查看审核进度。';
    if(offset)rows.append(button('上一页',()=>history(offset-20)));
    if(result.more)rows.append(button('下一页',()=>history(offset+20)));
  }
  el('submit-new').onclick=()=>{if(login())tab(true);};
  el('my-submissions').onclick=el('submit-history').onclick=run(()=>history());
  form.elements.file.onchange=()=>{
    const title=form.elements.namedItem('title');
    if(!title.value)title.value=form.elements.file.files[0]?.name.replace(/\.[^.]+$/,'')||'';
  };
  form.onsubmit=run(async()=>{
    const {file:picked,...data}=Object.fromEntries(new FormData(form)),account=owner,file=original||picked;
    if(file.size>12*1024*1024)throw Error('原谱超过 12 MiB');
    const send=form.querySelector('button');
    send.disabled=true;send.textContent='正在提交…';
    try{
      await request('submit-score',file,{...data,account,ext:file.name.split('.').pop().toLowerCase(),
        difficulty:Number(data.difficulty),confirmed:data.confirmed==='on'});
      if(account!==owner)return;
      clearOriginal();
      if(box.open)await history();
    }finally{send.disabled=false;send.textContent='提交审核';}
  });
  return {reset,fromCloud};
}
