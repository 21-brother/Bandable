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

export function createCollections(render,message) {
  let state={groups:[],tags:{}},selected,editing,draft=[],renaming=false;
  const shelf=()=>state.groups.find(g=>g.id===selected)??state.groups[0];
  const tags=id=>state.tags[id]??[];
  const byId=id=>state.groups.filter(g=>g.ids.includes(id));
  const editor=el('organize'),box=el('list-box'),filter=el('tag-filter');
  function load() {
    try {
      const data=JSON.parse(localStorage.getItem(key));
      if(data?.tags && Array.isArray(data.groups)) state=data;
    } catch { /* Keep session-only changes available. */ }
  }
  load();
  window.addEventListener('storage',event=>{
    if(event.key!==key) return;
    if(editor.open || box.open) {
      box.close();editor.close();
      message('另一窗口更新了歌单，请重新打开编辑。');
    }
    load();
    render();
  });
  function save() {
    try {localStorage.setItem(key,JSON.stringify(state));}
    catch {message('浏览器未能保存歌单和标签，仅本次生效。');}
    render();
  }
  function reset() {filter.value='';el('query').value='';}
  filter.onchange=render;
  function draw(grouped,items) {
    el('create-list').hidden=!grouped;
    el('link').hidden=grouped;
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
      el('shelves').replaceChildren(...state.groups.map(group=>{
        const b=node('button',group.name);
        b.title=group.name;
        b.append(node('small',group.ids.filter(id=>all.has(id)).length));
        b.setAttribute('aria-pressed',group===current);
        b.onclick=()=>{selected=group.id;reset();render();};
        return b;
      }));
    }
    const choices=parseTags(songs.flatMap(s=>tags(s.id)).join(','));
    const last=filter.value;
    filter.replaceChildren(new Option('全部标签',''),...choices.map(t=>new Option('# '+t,t.toLowerCase())));
    filter.hidden=!choices.length;
    if(choices.some(t=>t.toLowerCase()===last)) filter.value=last;
    return songs.filter(s=>!filter.value || tags(s.id).some(t=>t.toLowerCase()===filter.value));
  }
  function addOption(group,checked) {
    const label=node('label','');
    const check=document.createElement('input');
    check.type='checkbox';
    check.value=group.id;
    check.checked=checked;
    label.append(check,node('span',group.name),node('small',group.ids.length+' 首'));
    el('list-options').append(label);
  }
  function addName(rename) {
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
    const group=shelf();
    if(!group || !confirm('删除歌单「'+group.name+'」？曲谱、标签和其他歌单都会保留。')) return;
    state.groups=state.groups.filter(g=>g!==group);
    reset();save();
  };
  function edit(song) {
    editing=song.id;
    draft=[];
    el('organize-song').textContent=song.title;
    el('list-options').replaceChildren();
    if(!state.groups.length) el('list-options').textContent='还没有歌单，可在这里新建。';
    for(const group of state.groups) addOption(group,group.ids.includes(editing));
    const field=el('tags-input');
    field.value=tags(editing).join('，');
    const choices=parseTags(Object.values(state.tags).flat().join(','));
    el('suggestions').replaceChildren(...choices.slice(0,18).map(tag=>{
      const b=node('button','# '+tag);
      b.onclick=()=>{
        const list=parseTags(field.value);
        const i=list.findIndex(t=>t.toLowerCase()===tag.toLowerCase());
        if(i===-1) list.push(tag);else list.splice(i,1);
        field.value=list.join('，');
      };
      return b;
    }));
    editor.showModal();
  }
  editor.onclose=()=>{draft=[];};
  el('organize-close').onclick=el('organize-cancel').onclick=()=>editor.close();
  el('organize-save').onclick=()=>{
    const checked=new Set([...el('list-options').querySelectorAll(':checked')].map(n=>n.value));
    state.groups.push(...draft);
    for(const g of state.groups) {
      if(!checked.has(g.id)) g.ids=g.ids.filter(id=>id!==editing);
      else if(!g.ids.includes(editing)) g.ids.push(editing);
    }
    const values=parseTags(el('tags-input').value);
    if(values.length) state.tags[editing]=values;else delete state.tags[editing];
    editor.close();
    save();
  };
  function move(id,delta) {
    const ids=shelf().ids;
    const from=ids.indexOf(id),to=from+delta;
    if(from<0 || to<0 || to>=ids.length) return;
    [ids[from],ids[to]]=[ids[to],ids[from]];
    save();
  }
  function forget(id) {
    for(const g of state.groups) g.ids=g.ids.filter(item=>item!==id);
    delete state.tags[id];
    save();
  }
  return {draw,reset,edit,tags,byId,shelf,move,forget,select:id=>{selected=id;},groups:()=>state.groups};
}
