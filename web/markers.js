const el=id=>document.getElementById(id);
const palette=['#2563eb','#7c3aed','#db2777','#dc394a','#d97706','#16834d','#00847c','#0879a6'];
const text=(tag,value,cls)=>{
  const n=document.createElement(tag);
  n.textContent=value;
  if(cls)n.className=cls;
  return n;
};
export function createMarkers({request,owner,position,seek,go,refresh,message,login,button,clock}){
  const add=el('mark-add'),strip=el('mark-strip'),box=el('mark-box'),form=el('mark-form');
  const name=el('mark-name'),color=el('mark-color'),remove=el('mark-remove'),error=el('mark-error');
  let user,items=[],load=0,failure='',editing=null,saving=false;
  const span=r=>r.from===r.to?String(r.from):r.from+'–'+r.to;
  const describe=m=>(m.loop?(m.loop.exact?'选区循环 ':'循环 ')+span(m.loop):'第 '+m.bar)+' 小节 · '+clock(m.ms);
  function sync(){
    const here=position();
    strip.replaceChildren();
    const current=here?items.filter(m=>m.sha===here.sha).sort((a,b)=>a.tick-b.tick):[];
    strip.hidden=!current.length;
    add.disabled=saving||!here;
    if(!current.length)return;
    for(const m of current){
      const chip=text('div','','mark-chip');
      chip.style.setProperty('--mark',m.color);
      const jump=text('button','','mark-jump');
      jump.append(text('i','','mark-dot'),text('b',m.name),text('span',(m.loop?'↻ ':'')+clock(m.ms)));
      jump.title=m.name+' · '+describe(m);
      jump.onclick=()=>seek(m);
      chip.append(jump,button('pencil','编辑标签 · '+m.name,()=>edit(m)));
      strip.append(chip);
    }
    lucide.createIcons();
  }
  async function reload(){
    const account=owner(),id=++load;
    if(account!==user){
      user=account;items=[];failure='';box.close();editing=null;sync();
    }
    if(!account){refresh();return;}
    try{
      const result=await request('marker-list',{account});
      if(id!==load||account!==owner())return;
      items=result.items;failure='';
    }catch(e){
      if(id!==load||account!==owner())return;
      failure=e.status===404?'当前后端尚未支持播放标签，请先升级后端。':'云标签读取失败，请重试。';
    }
    sync();refresh();
  }
  function commit(mark,deleted=false){
    ++load;
    items=items.filter(m=>m.id!==mark.id);
    if(!deleted)items.unshift(mark);
    failure='';sync();refresh();
  }
  add.onclick=async()=>{
    const account=owner(),here=position();
    if(!account)return login();
    if(!here||saving)return;
    const previous=items.find(m=>m.sha===here.sha&&m.tick===here.tick&&JSON.stringify(m.loop)===JSON.stringify(here.loop));
    if(previous)return edit(previous);
    const choices=palette.filter(c=>c!==items.find(m=>m.sha===here.sha)?.color);
    const shade=choices[Math.floor(Math.random()*choices.length)];
    saving=true;add.disabled=true;
    try{
      const {mark}=await request('marker-save',{account,...here,name:here.loop?'循环 '+span(here.loop):'第 '+here.bar+' 小节',color:shade});
      if(owner()!==account)return;
      commit(mark);
      if(position()?.sha===mark.sha){
        const i=items.filter(m=>m.sha===mark.sha&&m.tick<mark.tick).length;
        const chip=strip.children[i];
        if(chip)strip.scrollLeft=chip.offsetLeft-(strip.clientWidth-chip.offsetWidth)/2;
        message('标签已保存到云端 · '+describe(mark));
      }
    }catch(e){
      if(owner()===account){
        message(e.status===404?'请升级后端后再添加播放标签。':e.message);
        if(e.status===409)reload();
      }
    }finally{saving=false;add.disabled=!position();}
  };
  const swatches=el('mark-swatches');
  function paint(){
    for(const b of swatches.children)b.setAttribute('aria-pressed',b.dataset.color===color.value);
    name.style.setProperty('--mark',color.value);
  }
  for(const [i,c] of palette.entries()){
    const b=text('button','','mark-swatch');
    b.type='button';b.dataset.color=c;b.style.setProperty('--mark',c);
    b.setAttribute('aria-label',['蓝色','紫色','粉色','红色','橙色','绿色','青色','海蓝'][i]);
    b.onclick=()=>{color.value=c;paint();};
    swatches.append(b);
  }
  color.oninput=paint;
  function edit(m){
    if(!user||user!==owner()||saving)return;
    editing=m;error.hidden=true;
    name.value=m.name;color.value=m.color;paint();
    el('mark-detail').textContent=m.title+' · '+describe(m);
    box.showModal();name.select();
  }
  async function change(deleting){
    const m=editing,account=user;
    if(!m||!account||owner()!==account||saving)return;
    if(deleting&&!confirm('删除标签「'+m.name+'」？原谱不会受到影响。'))return;
    if(!deleting&&!name.value.trim()){error.textContent='请填写标签名称';error.hidden=false;return;}
    saving=true;form.inert=true;
    try{
      const result=await request(deleting?'marker-delete':'marker-save',{
        account,id:m.id,revision:m.revision,name:name.value.trim(),color:color.value
      });
      if(account!==owner())return;
      commit(deleting?m:result.mark,deleting);
      if(editing===m)box.close();
      message(deleting?'标签已删除':'标签已更新');
    }catch(e){
      if(account!==owner())return;
      error.textContent=e.message;error.hidden=false;
      if([409,404].includes(e.status))reload();
    }finally{saving=false;form.inert=false;add.disabled=!position();}
  }
  form.onsubmit=e=>{e.preventDefault();change(false);};
  remove.onclick=()=>change(true);
  function row(m){
    const entry=text('div','','mark-row');
    entry.style.setProperty('--mark',m.color);
    const jump=text('button','','mark-target');
    const labels=text('span','','mark-labels');
    labels.append(text('strong',m.name),text('small',m.title+' · '+m.ext.toUpperCase()));
    jump.append(text('i','','mark-dot'),labels,text('span',describe(m),'mark-when'));
    jump.title='打开《'+m.title+'》并跳到'+describe(m);
    jump.onclick=async()=>{
      jump.disabled=true;
      try{await go(m);}
      catch(e){if(user===owner())message(e.message);}
      finally{jump.disabled=false;}
    };
    entry.append(jump,button('pencil','编辑标签 · '+m.name,()=>edit(m)));
    return entry;
  }
  return {sync,reload,row,get items(){return items;},get failure(){return failure;}};
}
