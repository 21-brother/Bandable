const el=id=>document.getElementById(id);
const node=(tag,text)=>Object.assign(document.createElement(tag),{textContent:text});
const key='riffroom:collections-v1';

export function parseTags(value) {
  const distinct=new Map();
  for(const raw of value.split(/[,，、;；\n]+/)) {
    const tag=raw.trim().replace(/^#+/,'').trim();
    const id=tag.toLowerCase();
    if(tag && !distinct.has(id)) distinct.set(id,tag);
  }
  return [...distinct.values()];
}

export function readCollections(data){
  const groups=[],tags=Object.create(null),seen=new Set();
  for(const g of Array.isArray(data?.groups)?data.groups:[]){
    if(!g||typeof g.id!=='string'||!g.id||seen.has(g.id)||typeof g.name!=='string'||!Array.isArray(g.ids))continue;
    seen.add(g.id);
    groups.push({id:g.id,name:g.name,ids:[...new Set(g.ids.filter(id=>typeof id==='string'&&id))]});
  }
  for(const [id,values] of Object.entries(data?.tags||{})){
    if(Array.isArray(values))tags[id]=parseTags(values.filter(t=>typeof t==='string').join(','));
  }
  return {groups,tags};
}
// Swap the visible neighbours, leaving filtered-out tracks in their original slots.
export function moveSong(ids,id,other){
  const from=ids.indexOf(id),to=ids.indexOf(other);
  if(from<0||to<0||from===to)return false;
  [ids[from],ids[to]]=[ids[to],ids[from]];
  return true;
}
export function createCollections(render,message,{request,refresh}) {
  let state=readCollections(null),selected,editing,draft=[],renaming=false;
  const created=()=>state.groups.slice(1);
  const shelf=()=>created().find(g=>g.id===selected)??state.groups[1];
  const tags=id=>state.tags[id]??[];
  const byId=id=>state.groups.filter(g=>g.ids.includes(id));
  const editor=el('organize'),box=el('list-box');
  let account,revision=-1,saving=false,previous,sequence=0;
  const channel=typeof BroadcastChannel==='function'?new BroadcastChannel('riffroom-organizers'):null;
  if(channel)channel.onmessage=e=>{if(!saving&&account&&account===e.data)refresh();};
  function bind(id,data){
    if(account!==id){
      account=id;revision=-1;sequence++;saving=false;selected=undefined;
      editor.close();box.close();draft=[];state=readCollections(null);
    }
    if(!data||saving||revision>=data.revision)return;
    if(!data.favoriteId){message('收藏夹需要飞牛 0.14.0，请先升级后端');return;}
    if(editor.open||box.open){editor.close();box.close();message('歌单已更新，请重新打开编辑。');}
    state=readCollections(data);revision=data.revision;previous=JSON.stringify(state);
  }
  function ready(){
    if(!account){el('account').click();return false;}
    if(saving||revision<0){message(saving?'正在同步歌单，请稍候':'歌单未加载，请刷新重试');return false;}
    return true;
  }
  async function save(){
    const n=++sequence;
    saving=true;
    try{
      const result=await request('organize',{account,revision,...state});
      if(n!==sequence)return;
      state=readCollections(result);revision=result.revision;previous=JSON.stringify(state);
      channel?.postMessage(account);
    }catch(e){
      if(n!==sequence)return;
      state=readCollections(JSON.parse(previous));
      message('歌单未保存 · '+e.message);refresh();
    }finally{if(n===sequence){saving=false;render();refresh();}}
  }
  function legacy(){
    try{return readCollections(JSON.parse(localStorage.getItem(key)));}catch{return readCollections(null);}
  }
  async function migrate(cloud,resolve){
    if(!ready())return;
    const old=legacy(),start=account,version=revision;
    const ids=[...new Set(old.groups.flatMap(g=>g.ids))];
    const online=await resolve(ids.filter(id=>!id.startsWith('local:')&&!id.startsWith('asset:')));
    if(start!==account||version!==revision||!ready())return;
    const map=new Map(online.map(s=>[s.id,s.id]));
    for(const s of cloud){map.set(s.id,s.id);if(s.asset)map.set('local:'+s.sha,s.id);}
    const count=ids.filter(id=>!map.has(id)).length;
    if(!confirm('将旧浏览器的 '+old.groups.length+' 张歌单合并到当前账号？旧数据由本机用户共用，请先确认归属。未上传或不可用的 '+count+' 首将跳过，旧记录会保留。'))return;
    for(const g of old.groups){
      const target=state.groups.find(x=>x.id===g.id||x.name.toLowerCase()===g.name.toLowerCase());
      const valid=g.ids.map(id=>map.get(id)).filter(Boolean);
      if(target)target.ids=[...new Set([...target.ids,...valid])];
      else state.groups.push({...g,ids:[...new Set(valid)]});
    }
    await save();
    if(account===start&&revision>version)refresh();
  }
  function reset() {el('query').value='';}

  function draw(grouped,items,recent=false) {
    el('create-list').hidden=!grouped||!account;
    el('restore-lists').hidden=!grouped||!account||(!legacy().groups.length&&!Object.keys(legacy().tags).length);

    el('filters').hidden=grouped;
    el('shelves').hidden=!grouped;
    el('shelf-actions').hidden=!grouped || !shelf();
    let songs=items;
    if(grouped) {
      const all=new Map(items.map(s=>[s.id,s]));
      const current=shelf();
      selected=current?.id;
      songs=(current?.ids??[]).map(id=>all.get(id)).filter(Boolean);
      el('shelf-name').textContent=current?.name??'';
      el('shelves').replaceChildren(...created().map(group=>{
        const b=node('button',group.name);
        b.title=group.name;
        b.append(node('small',group.ids.filter(id=>all.has(id)).length));
        b.setAttribute('aria-pressed',group===current);
        b.onclick=()=>{selected=group.id;reset();render();};
        return b;
      }));
    }
    return songs;
  }
  function addOption(group,checked) {
    const label=node('label','');
    const check=document.createElement('input');
    check.type='checkbox';
    check.value=group.id;
    check.checked=checked;
    const primary=group===state.groups[0];
    if(primary)label.className='default-collection';
    label.append(check,node('span',primary?'默认收藏夹 · 仅自己可见':group.name),node('small',group.ids.length+' 首'));
    el('list-options').append(label);
  }
  function addName(rename) {
    if(!ready())return;
    renaming=rename;
    el('list-heading').textContent=rename?'重命名歌单':'新建歌单';
    el('list-submit').textContent=rename?'保存':'创建';
    el('list-error').textContent='';
    el('list-name').value=rename?shelf().name:'';
    box.showModal();
    el('list-name').select();
  }
  el('list-form').onsubmit=e=>{
    e.preventDefault();
    if(!ready())return;
    const name=el('list-name').value.trim();
    const exists=[...state.groups,...draft].some(g=>(!renaming || g!==shelf()) && g.name.toLowerCase()===name.toLowerCase());
    if(!name || exists) {
      el('list-error').textContent=exists?'已有同名歌单，请换个名字。':'请输入歌单名称。';
      return;
    }
    box.close();
    if(renaming) shelf().name=name;
    else {
      const group={id:Date.now().toString(36)+'-'+Math.random().toString(36).slice(2),name,ids:[]};
      if(editor.open) {
        if(!state.groups.length && !draft.length) el('list-options').replaceChildren();
        draft.push(group);
        addOption(group,true);
        el('list-options').lastChild.scrollIntoView({block:'nearest'});
        return;
      }
      selected=group.id;
      state.groups.push(group);
      reset();
    }
    save();
  };
  el('create-list').onclick=el('organize-create').onclick=()=>addName(false);
  el('list-cancel').onclick=()=>box.close();
  el('rename-list').onclick=()=>addName(true);
  el('delete-list').onclick=()=>{
    if(!ready())return;
    const group=shelf();
    if(!group||!confirm('删除歌单「'+group.name+'」？仅在这张歌单收藏的曲谱也会移出收藏。')) return;
    state.groups=state.groups.filter(g=>g!==group);
    reset();save();
  };
  function edit(song) {
    if(!ready())return;
    editing=song.id;
    draft=[];
    el('organize-song').textContent=song.title;
    el('list-options').replaceChildren();
    const first=!byId(editing).length;
    for(const group of state.groups)addOption(group,group.ids.includes(editing)||(first&&group===state.groups[0]));
    editor.showModal();
  }
  editor.onclose=()=>{draft=[];};
  el('organize-close').onclick=el('organize-cancel').onclick=()=>editor.close();
  el('organize-save').onclick=()=>{
    if(!ready())return;
    const checked=new Set([...el('list-options').querySelectorAll(':checked')].map(n=>n.value));
    state.groups.push(...draft);
    for(const g of state.groups) {
      if(!checked.has(g.id)) g.ids=g.ids.filter(id=>id!==editing);
      else if(!g.ids.includes(editing)) g.ids.push(editing);
    }
    editor.close();
    save();
  };
  function move(id,other) {
    if(!ready())return;
    const current=shelf();
    if(current&&moveSong(current.ids,id,other))save();
  }
  return {draw,reset,edit,tags,byId,shelf,move,bind,migrate,select:id=>{selected=id;},created,groups:()=>state.groups};
}
