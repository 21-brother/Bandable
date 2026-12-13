import {apiFetch} from './api.js';
import {registrationForm} from './registration.js';
const el=id=>document.getElementById(id);
const node=(tag,text)=>Object.assign(document.createElement(tag),{textContent:text});
export async function hubRequest(action,data={},meta) {
  const headers={'X-Riffroom':'1'};
  if(meta) headers['X-Score']=encodeURIComponent(JSON.stringify(meta));
  const res=await apiFetch('/hub/'+action,{method:'POST',headers,body:meta?data:JSON.stringify(data),
    signal:AbortSignal.timeout(20000),keepalive:action==='config'});
  if(!res.ok) throw new Error((await res.json()).error||'请求未完成');
  return ['file','stem-audio'].includes(action)?res.blob():res.json();
}
const open=id=>{const d=el(id);d.querySelector('.hub-error')?.remove();if(!d.open)d.showModal();};
export function report(error){
  const d=[...document.querySelectorAll('dialog[open]')].at(-1);
  if(!d) return alert(error.message);
  d.querySelector('.hub-error')?.remove();
  const p=node('p',error.message);
  p.className='hub-error';p.setAttribute('role','alert');d.append(p);
}
const run=fn=>async e=>{
  const target=e?.currentTarget;
  e?.preventDefault();
  if(target?.dataset.busy) return;
  if(target) target.dataset.busy='1';
  try {await fn(e);} catch(err) {report(err);}
  finally {if(target) delete target.dataset.busy;}
};
function button(text,fn){
  const b=node('button',text);
  b.onclick=run(fn);
  return b;
}
export function drawRecordings(items,remove){
  for(const row of el('parts').querySelectorAll('.recorded'))row.remove();
  for(const c of items){
    const card=el('parts').children[c.track];
    if(!card)continue;
    const row=document.createElement('div');
    row.className='recorded';
    const text=document.createElement('span');
    text.textContent='● Recorded · '+c.owner+(c.ref?' · 乐队':'');
    text.title='速度 '+c.speed+'× · 变调 '+c.shift+' · 合练自动使用';
    row.append(text);
    if(c.mine){
      const del=document.createElement('button');
      del.title='删除录制';del.setAttribute('aria-label','删除录制');
      del.innerHTML='<i data-lucide="trash-2"></i>';
      del.onclick=async()=>{
        if(!confirm(c.ref?'删除乐队空间中的这条录音？全队后续合练将停用它。':'删除房间中的这条录音？'))return;
        try{
          await remove(c);
        }catch(e){report(e);}
      };
      row.append(del);
    }
    card.querySelector('.part-top').after(row);
  }
  if(items.length)lucide.createIcons();
}
export function createCommunity(app) {
  let state={lists:[],bands:[],publications:[]},active='',sheet,saveTimer;
  const band=()=>state.bands.find(b=>b.id===active)??state.bands[0];
  const base=s=>app.library.find(x=>x.id===s.id)??{...s,asset:s.id,filename:s.title+'.'+s.ext,source:'社区曲谱'};
  const bandSong=(b,s)=>({...base(s),band:b.id,songId:s.id,id:'band:'+b.id+':'+s.id,team:b.name});
  const groups=()=>state.bands.map(b=>({name:'乐队 · '+b.name,id:'band:'+b.id,songs:b.songs.map(s=>bandSong(b,s)).filter(s=>s.ext!=='pdf')})).filter(g=>g.songs.length);
  const selected=()=>state.publications.find(x=>x.local===app.collections.shelf()?.id);
  function render(){
    el('hot').hidden=el('online').getAttribute('aria-pressed')!=='true' || !!el('query').value;
    el('publish-list').textContent=selected()?'更新公开歌单':'公开歌单';
    el('hide-list').hidden=!selected();
    el('account').querySelector('span').textContent=state.me?.name||'登录';
    el('account').title=state.me?.name||'账号登录';
  }
  async function refresh(){
    state=await hubRequest('home');
    if(!band()) active='';
    render();
    el('hot-list').replaceChildren();
    el('hot-more').hidden=!state.lists.length;
    if(!state.lists.length){
      el('hot-list').append(node('span','还没有公开歌单。把排练曲目整理成歌单，分享给其他乐手。'),button('去我的歌单',()=>el('playlists').click()));
    }
    for(const [i,list] of state.lists.slice(0,4).entries()){
      const card=button('',()=>openPublic(list));
      card.className='hot-card';
      const art=node('i','');art.className='cover c'+[6,1,2,4][i];
      const info=node('span','');
      info.append(node('b',list.name),node('small',list.author+' · '+list.songs.length+' 首 · '+list.stars+' 收藏'));
      card.append(art,info);
      el('hot-list').append(card);
    }
    el('profile').hidden=!state.me;el('account-form').hidden=!!state.me;
    el('profile-name').textContent=state.me?.name||'';
    el('my-public').replaceChildren(...state.publications.map(p=>{
      const l=state.lists.find(x=>x.id===p.id);
      const row=node('div','');row.append(node('span',l?.name||p.name),button('取消公开',()=>hide(p)));return row;
    }));
    if(!state.publications.length) el('my-public').textContent='还没有公开歌单';
  }
  const login=()=>{if(state.me)return true;open('account-box');return false;};
  el('account').onclick=()=>open('account-box');
  const signup=registrationForm(hubRequest);
  el('account-form').onsubmit=run(async()=>{
    const registering=signup.active();
    const details={name:el('account-name').value,password:el('account-password').value};
    try{
      if(registering)Object.assign(details,signup.answers());
      await hubRequest(registering?'register':'login',details);
    }catch(err){
      if(registering&&signup.active())signup.reload();
      throw err;
    }
    el('account-password').value='';
    await refresh();el('account-box').close();
    app.message('已登录 · '+state.me.name);
  });
  el('logout').onclick=run(async()=>{
    await hubRequest('logout');await refresh();
    el('account-box').close();el('space-box').close();
    app.message('已退出账号');
  });
  for(const close of document.querySelectorAll('[data-close]')) close.onclick=()=>close.closest('dialog').close();
  function openPublic(list) {
    open('public-box');
    const rows=el('public-items');
    rows.replaceChildren();
    el('public-title').textContent=list?.name||'热门歌单';
    if(!list) {
      for(const l of state.lists) rows.append(button(l.name+' · '+l.author+' · '+l.stars+' 收藏',()=>openPublic(l)));
      return;
    }
    const head=node('div','');head.className='lineup';
    head.append(node('span',list.author+' · '+list.songs.length+' 首'),button((list.liked?'取消收藏':'收藏')+' · '+list.stars,async()=>{
      if(!login())return;
      await hubRequest('like',{id:list.id,like:!list.liked});await refresh();openPublic(state.lists.find(l=>l.id===list.id));
    }));
    rows.append(head);
    for(const s of list.songs){
      const song={...base(s),list:list.id,songId:s.id};
      rows.append(button(song.title+(s.reviewed?' · 已精校':''),()=>{el('public-box').close();return app.show(song);}));
    }
  }
  el('hot-more').onclick=()=>openPublic();
  async function upload(song) {
    if(!song) throw Error('缺少曲谱，请重新选择');
    const file=await app.getFile(song);
    if(app.library.some(s=>s.id===song.id))return {id:song.id,sha256:await app.fileKey(file.blob)};
    const asset=await hubRequest('upload',file.blob,{title:song.title,ext:song.ext});
    return song.ext==='pdf'?{id:asset.id}:asset;
  }
  el('publish-list').onclick=run(async()=>{
    if(!login()) return;
    const g=app.collections.shelf();
    if(!g?.ids.length) throw Error('请先添加曲谱');
    if(!confirm('公开《'+g.name+'》的当前版本？本地曲谱将上传，并公开当前账号对应的精校数据，所有访客均可查看和下载。请确认你有分享权限。'))return;
    const songs=[];
    for(const id of g.ids) songs.push(await upload(app.catalog().find(s=>s.id===id)));
    await hubRequest('publish',{local:g.id,name:g.name,songs:[...new Set(songs.map(s=>s.id))],extras:Object.fromEntries(songs.map(s=>[s.id,s.sha256]))});
    await refresh();app.message('歌单已公开。后续修改请点击「更新公开歌单」。');
  });
  async function hide(list){
    if(!list||!confirm('取消公开这张歌单？本地歌单会保留。'))return;
    await hubRequest('unpublish',{id:list.id});await refresh();app.message('已取消公开');
  }
  el('hide-list').onclick=run(()=>hide(selected()));
  function drawSpace(){
    const b=band();
    el('space-content').hidden=!b;
    el('band-new').open=!b;
    if(!b)return;
    active=b.id;
    el('band-select').replaceChildren(...state.bands.map(x=>new Option(x.name,x.id,false,x.id===active)));
    el('people').textContent=b.people.length+' 位成员 · '+b.people.join('、');
    el('band-invite').hidden=!b.mine;
    el('band-invite').querySelector('code').textContent=b.invite??'';
    const rows=el('band-items');
    rows.replaceChildren();
    if(!b.songs.length) rows.append(node('p','添加第一份曲谱，和队友一起标注。'));
    el('band-rehearse').disabled=!b.songs.some(x=>base(x).ext!=='pdf');
    for(const raw of b.songs) {
      const song=bandSong(b,raw);
      const row=node('div','');
      row.append(button(song.title+(raw.reviewed?' · 已精校':''),()=>{el('space-box').close();return app.show(song);}),button('移除',async()=>{
        if(!confirm('从乐队移除《'+song.title+'》及其队内标注、录音和练习设置？'))return;
        await hubRequest('remove',{band:b.id,id:raw.id});await refresh();drawSpace();
      }));
      if(!raw.removable)row.lastChild.remove();
      rows.append(row);
    }
    const options=app.catalog().filter(s=>s.ext!=='pdf');
    el('band-catalog').replaceChildren(...options.map(s=>new Option(s.title,s.id)));
  }
  el('space-open').onclick=run(async()=>{
    await refresh();if(!login())return;
    drawSpace();open('space-box');
  });
  el('band-select').onchange=e=>{active=e.target.value;drawSpace();};
  el('invite-copy').onclick=run(async()=>{
    await navigator.clipboard.writeText(band().invite);
    el('invite-copy').textContent='已复制';setTimeout(()=>el('invite-copy').textContent='复制',1600);
  });
  for(const action of ['create','join']){
    const form=el('band-'+action);
    form.onsubmit=run(async()=>{
      const value=form.querySelector('input').value;
      const result=await hubRequest(action,action==='create'?{name:value}:{invite:value});
      active=result.id;
      form.reset();await refresh();drawSpace();
    });
  }
  el('band-add').onclick=run(async()=>{
    const b=band(),song=app.catalog().find(s=>s.id===el('band-catalog').value);
    if(!song)return;
    if(!confirm('分享《'+song.title+'》和当前账号对应的精校数据给乐队「'+b.name+'」？成员可以查看、下载和排练。'))return;
    const asset=await upload(song);
    await hubRequest('add',{band:b.id,...asset});await refresh();drawSpace();
  });
  el('band-rehearse').onclick=()=>{
    el('space-box').close();
    app.openRoom('band:'+active);
  };
  function reset(){
    if(saveTimer) save().catch(()=>{});
    sheet=null;
    el('team-bar').hidden=true;el('note-box').close();
  }
  async function load(song) {
    const find=()=>state.bands.find(b=>b.id===song.band && b.songs.some(x=>x.id===song.songId));
    if(!find())await refresh();
    const b=find();
    if(!b)return;
    const ref={band:b.id,id:song.songId};
    const data=await hubRequest('sheet',ref);
    return {...data,ref,name:b.name};
  }
  async function standaloneClips(owner){
    const ref=owner.ref;
    const items=await hubRequest('stems',ref);
    if(sheet!==owner)return;
    drawRecordings(items.map(item=>({...item,ref})),async item=>{
      await hubRequest('stem-delete',{...ref,clip:item.id});
      await standaloneClips(owner);
    });
  }
  function mount(data,fromRoom){
    sheet=data;
    if(!sheet)return;
    if(!fromRoom)standaloneClips(sheet).catch(()=>app.message('未能读取乐队录音'));
    el('team-bar').hidden=false;
    el('team-bar').querySelector('b').textContent=sheet.name;
    displayBar((app.band.barIndex??0)+1);
  }
  function displayBar(bar) {
    if(!sheet)return;
    const notes=sheet.notes.filter(n=>n.bar===bar);
    const msg=notes.map(n=>n.name+' · '+n.body).join(' / ') || sheet.notes.length+' 条标注';
    el('team-hint').textContent=msg;el('team-hint').title=msg;
  }
  async function save(){
    clearTimeout(saveTimer);saveTimer=0;
    if(sheet && app.band && !app.following()) await hubRequest('config',{...sheet.ref,config:app.config()});
  }
  const queue=()=>{
    if(!sheet||app.following())return;
    clearTimeout(saveTimer);saveTimer=setTimeout(()=>save().catch(()=>app.message('个人配置未同步')),400);
  };
  el('reader').addEventListener('change',queue);
  el('reader').addEventListener('click',e=>{if(e.target.closest('#band,#practice-options,#structure,#notation'))queue();});
  window.addEventListener('pagehide',()=>{if(saveTimer) save().catch(()=>{});});
  el('config-save').onclick=run(async()=>{
    if(app.following())throw Error('合练结束后可以保存个人配置');
    await save();app.message('已保存个人练习配置');
  });
  async function notes() {
    const owner=sheet;
    const result=await hubRequest('sheet',owner.ref);
    if(sheet!==owner)return;
    sheet.notes=result.notes;
    displayBar((app.band.barIndex??0)+1);
    const rows=el('note-list');
    rows.replaceChildren();
    if(!sheet.notes.length) rows.append(node('p','还没有标注，可按小节写下排练提示。'));
    for(const n of sheet.notes) {
      const row=node('div','');
      const jump=button('第 '+n.bar+' 小节 · '+n.name+'　'+n.body,()=>{
        el('note-box').close();app.jump(n.bar-1);
      });
      jump.disabled=app.following();
      row.append(jump);
      if(n.mine) row.append(button('删除',async()=>{await hubRequest('erase',{...owner.ref,note:n.id});await notes();}));
      rows.append(row);
    }
  }
  el('note-open').onclick=run(async()=>{
    el('note-bar').max=el('loop-to').max;
    el('note-bar').value=(app.band.barIndex??0)+1;
    el('note-body').value='';
    open('note-box');await notes();
  });
  el('note-form').onsubmit=run(async()=>{
    await hubRequest('note',{...sheet.ref,bar:+el('note-bar').value,body:el('note-body').value});
    el('note-body').value='';await notes();
  });
  function restoreClips(){
    if(sheet)standaloneClips(sheet).catch(()=>app.message('未能读取乐队录音'));
  }
  return {account:()=>state.me?.id,render,refresh,groups,load,mount,reset,displayBar,restoreClips,ref:()=>sheet?.ref};
}
