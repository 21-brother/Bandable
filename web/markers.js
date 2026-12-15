import {playingPosition} from './keys.js';

// A selection can survive after looping stops. Only a live repeat belongs
// to the bookmark. Keep the cursor inside a loop as a separate seek target.
export function capturePosition(api,{enabled,from,to,exact}){
  const range=enabled&&api.isLooping&&api.playbackRange;
  const loop=range&&range.endTick>range.startTick
    ?{from,to,startTick:Math.round(range.startTick),endTick:Math.round(range.endTick),exact:!!exact}:null;
  // alphaTab reports the current MIDI tick one ahead of the seek target.
  const tick=Math.max(0,Math.round(api.tickPosition)-1);
  const {index}=playingPosition(api.tickCache.masterBars,tick);
  return {tick,bar:index+1,ms:Math.max(0,Math.round(api.timePosition*api.playbackSpeed)),loop};
}

// The API returns newest first. Group before pagination, and never mix
// playback coordinates of different arrangements sharing the same title.
export function groupMarks(items){
  const groups=new Map();
  for(const m of items){
    if(!groups.has(m.sha))groups.set(m.sha,{sha:m.sha,title:m.title,ext:m.ext,marks:[]});
    groups.get(m.sha).marks.push(m);
  }
  for(const group of groups.values())group.marks.sort((a,b)=>a.tick-b.tick);
  return [...groups.values()];
}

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
  let user,limit,items=[],load=0,failure='',editing=null,saving=false;
  const collapsed=new Set();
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
      user=account;limit=undefined;collapsed.clear();items=[];failure='';box.close();editing=null;sync();
    }
    if(!account){refresh();return;}
    try{
      const result=await request('marker-list',{account});
      if(id!==load||account!==owner())return;
      items=result.items;limit=result.limit;failure='';
    }catch(e){
      if(id!==load||account!==owner())return;
      failure='暂时无法读取标签，请重试。';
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
        message(e.status===404?'暂时无法添加标签，请稍后再试。':e.message);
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
  function markerRow(m){
    const entry=text('div','','mark-row');
    entry.style.setProperty('--mark',m.color);
    const jump=text('button','','mark-target');
    const labels=text('span','','mark-labels');
    const location=m.loop?span(m.loop)+' 小节':'第 '+m.bar+' 小节';
    labels.append(text('strong',m.name));
    if(m.name!==(m.loop?'循环 '+span(m.loop):location))labels.append(text('small',location));
    const kind=text('span',m.loop?(m.loop.exact?'选区循环':'循环'):'位置','mark-kind');
    jump.append(text('i','','mark-dot'),labels,kind,text('span',clock(m.ms),'mark-when'));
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
  function row(group,searching){
    const card=text('details','','mark-song');
    const heading=text('summary','','mark-song-head');
    const icon=text('i','');
    icon.dataset.lucide='music-2';
    const title=text('strong',group.title);
    title.title=group.title;
    heading.append(icon,title,text('small',group.ext.toUpperCase()),
      text('span',group.marks.length+' 个标签'));
    card.open=searching||!collapsed.has(group.sha);
    heading.onclick=()=>{
      if(!searching){
        if(card.open)collapsed.add(group.sha);
        else collapsed.delete(group.sha);
      }
    };
    card.append(heading);
    for(const m of group.marks)card.append(markerRow(m));
    return card;
  }
  return {sync,reload,row,get items(){return items;},get limit(){return limit;},get failure(){return failure;}};
}
