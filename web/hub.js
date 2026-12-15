import {signalAfter} from './network.js';
import {featureActions} from './featured.js';
import {submissions} from './submissions.js';
import {catalogAdmin} from './catalog.js';
import {originalLevel,difficultyBadge} from './difficulty.js';
import {createSupport,createViewMode} from './support.js';
import {createWorkspace} from './workspace.js';
import {apiFetch} from './api.js';
import {registrationForm} from './registration.js';
const el=id=>document.getElementById(id);
const node=(tag,text)=>Object.assign(document.createElement(tag),{textContent:text});
// Older servers use catalog status labels for unavailable songs and errors.
const publicMessages=new Map([
  ['曲谱已下架','曲谱暂不可用'],['曲谱未上架','曲谱暂不可用'],
  ['原谱已下架或不匹配','原谱暂不可用或与当前曲谱不匹配'],
  ['歌单不存在或已下架','歌单暂不可用'],['歌单已下架','歌单暂不可用'],
  ['公开歌单只能包含已上架的曲谱。请先投稿，审核通过后再公开。','公开歌单只能包含在线谱库中的曲谱，请先投稿或移除相关曲谱。'],
  ['歌单已被下架，请联系管理员','歌单已停止公开，请联系管理员'],
  ['该精校已被管理员下架，暂不能再次发布','此精校暂不能再次发布'],
  ['招募已下架，请联系管理员','招募已停止，请联系管理员'],
  ['接口不存在','此功能暂不可用'],['操作不存在','此功能暂不可用']
]);
export async function hubRequest(action,data={},meta,timeout,options) {
  const headers={'X-Riffroom':'1'};
  if(meta) headers['X-Score']=encodeURIComponent(JSON.stringify(meta));
  const res=await apiFetch('/hub/'+action,{method:'POST',headers,body:meta?data:JSON.stringify(data),
    signal:signalAfter(timeout??(action==='catalog-import'?120000:20000)),keepalive:action==='config'},options);
  if(!res.ok){
    const body=await res.json().catch(()=>null);
    const error=new Error(publicMessages.get(body?.error)||body?.error||'操作未完成，请稍后重试');
    error.status=res.status;
    // A proxy timeout or a missing response does not establish whether the write committed.
    error.rejected=!!body?.error&&[400,401,403,404,409,413,422,429,503].includes(res.status);
    throw error;
  }
  if(action==='catalog'&&res.headers.get('content-type')?.includes('text/html'))
    throw Object.assign(Error('未获取到曲库数据'),{catalogCode:'HTML'});
  return ['file','stem-audio','review-file'].includes(action)?res.blob():res.json();
}
const open=id=>{const d=el(id);d.querySelector('.hub-error')?.remove();if(!d.open)d.showModal();};
export function report(error){
  const d=document.activeElement?.closest('dialog[open]')||[...document.querySelectorAll('dialog[open]')].at(-1);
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
export function drawRecordings(items,remove,save,local=false){
  for(const row of el('parts').querySelectorAll(local?'.recorded.local':'.recorded:not(.local)'))row.remove();
  for(const c of items){
    const card=el('parts').children[c.track];
    if(!card)continue;
    const row=document.createElement('div');
    row.className='recorded'+(local?' local':'');
    const text=document.createElement('span');
    text.textContent='● Recorded · '+c.owner+(c.ref?' · 乐队':'');
    text.title='速度 '+c.speed+'× · 变调 '+c.shift+' · 合练自动使用';
    row.append(text);
    if(local){
      text.title='仅本机回放 · 点击切换 · '+c.speed+'× · 变调 '+c.shift;
      const toggle=button('听',()=>{c.enabled=!c.enabled;toggle.setAttribute('aria-pressed',c.enabled);});
      toggle.title='本机练习时回放';toggle.setAttribute('aria-pressed',c.enabled);row.append(toggle);
    }
    const download=button('保存',()=>save(c));download.disabled=!!c.locked;
    download.title=c.locked?'加入已开启录音回放的合练后可保存':'保存原声或渲染整曲';
    row.append(download);
    if(c.mine||c.captain){
      const del=document.createElement('button');
      del.title='删除录制';del.setAttribute('aria-label','删除录制');
      del.innerHTML='<i data-lucide="trash-2"></i>';
      del.onclick=async()=>{
        if(!confirm(c.local?'删除此浏览器中的录音？':c.ref?'删除乐队空间中的这条录音？全队后续合练将停用它。':'删除房间中的这条录音？'))return;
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
  const view=createViewMode();
  const featureButton=featureActions({
    request:hubRequest,refresh,picks:app.featured,setPicks:app.setFeatured,
    access:list=>view.staff(state.me)&&(!list||state.me.role==='super')?state.me.id:null,
    notify:text=>{if(!app.songs.notify(text))app.message(text);}
  });
  const guest=()=>({lists:[],bands:[],publications:[]});
  let state=guest(),sheet,saveTimer,refreshId=0;
  const base=s=>s.unavailable?{...s,title:'曲谱暂不可用'}:s.catalog?s:{...s,asset:s.id,filename:s.title+'.'+s.ext,source:'社区曲谱'};
  const bandSong=(b,s)=>({...base(s),band:b.id,songId:s.id,id:'band:'+b.id+':'+s.id,team:b.name});
  const loadingBands=new WeakMap();
  async function loadBand(b){
    if(!b||b.songs)return;
    if(!loadingBands.has(b)){
      const task=hubRequest('band-songs',{band:b.id}).then(result=>{
        if(state.bands.includes(b))Object.assign(b,result);
      }).finally(()=>loadingBands.delete(b));
      loadingBands.set(b,task);
    }
    return loadingBands.get(b);
  }
  const groups=()=>state.bands.flatMap(b=>{
    if(!b.songs)return [{id:'band:'+b.id,name:'乐队 · '+b.name,count:b.songCount},
      {id:'set:'+b.id,name:'排练单 · '+b.name,count:b.setCount}].filter(g=>g.count).map(g=>({...g,songs:[],fetch:()=>loadBand(b)}));
    const songs=b.songs.map(s=>bandSong(b,s)).filter(s=>!s.unavailable&&s.ext!=='pdf');
    const ordered=(b.setlist||[]).map(id=>songs.find(s=>s.songId===id)).filter(Boolean);
    return [{name:'乐队 · '+b.name,id:'band:'+b.id,songs},{name:'排练单 · '+b.name,id:'set:'+b.id,songs:ordered}];
  }).filter(g=>g.count||g.songs.length);
  const selected=()=>state.publications.find(x=>x.local===app.collections.shelf()?.id);
  function render(){

    el('publish-list').textContent=selected()?'更新公开歌单':'公开歌单';
    el('hide-list').hidden=!selected();
    el('account').querySelector('span').textContent=state.me?.name||'登录';
    const account=el('account'),avatar=account.querySelector('b');
    account.title=state.me?'账户菜单 · '+state.me.name:'账号登录';
    account.setAttribute('aria-label',account.title);
    avatar.hidden=!state.me;
    avatar.textContent=state.me?.avatar||Array.from(state.me?.name||'')[0]?.toUpperCase()||'';
    account.classList.toggle('signed-in',!!state.me);
    manage.render(view.staff(state.me)?state.me.id:null);
    posts.reset();support.render();
    renderWorkspace();
  }
  async function refresh(){
    const id=++refreshId;
    const result=await hubRequest('home',{summary:true});
    if(id!==refreshId)return;
    if(state.me&&state.me.id!==result.me?.id)clearPrivateSession();
    state=result;
    signup.update(state.registration);
    app.setRoomsEnabled(state.roomsAllowed??(state.roomsEnabled!==false),state.roomsEnabled===false);
    app.setListPicks(state.lists.filter(l=>l.pin));
    view.sync(state.me);
    app.syncAccount(state.me);
    render();
    if(!el('hot').hidden)searchLists();
    if(state.me)el('account-box').close();
  }
  const login=()=>{if(state.me)return true;open('account-box');return false;};
  const authEvents=typeof BroadcastChannel==='function'?new BroadcastChannel('riffroom-auth'):null;
  function resetAccount(){
    refreshId++;
    if(state.me)clearPrivateSession();
    state=guest();
    view.sync(null);
    app.syncAccount();
    listGeneration++;el('playlist-grid').replaceChildren();el('playlist-pages').replaceChildren();likedOnly=false;listPage=0;
    render();
  }
  if(authEvents)authEvents.onmessage=()=>{
    resetAccount();
    refresh().catch(()=>app.message('登录已变化，请重新加载'));
  };
  const signup=registrationForm(hubRequest);
  el('account-form').onsubmit=run(async()=>{
    const registering=signup.active();
    const details={name:el('account-name').value,password:el('account-password').value};
    try{
      if(registering){
        if(!state.handles)throw Error('注册暂不可用，请稍后再试');
        Object.assign(details,signup.answers(),{nickname:el('signup-nickname').value.trim()});
      }
      await hubRequest(registering?'register':'login',details);
    }catch(err){
      if(registering&&signup.active())signup.reload();
      throw err;
    }
    authEvents?.postMessage('change');
    el('account-password').value='';
    await refresh();
    if(!state.me)throw Error('登录状态未保存，请检查浏览器的 Cookie 设置。');
    app.message('已登录 · '+state.me.name);
  });
  function clearPrivateSession(){
    clearTimeout(saveTimer);saveTimer=0;
    sheet=null;
    el('note-list').replaceChildren();
    el('team-hint').textContent=el('team-hint').title='';
    app.signOutReader();
  }
  el('logout').onclick=run(async()=>{
    if(app.inRoom()&&!confirm('退出账号会同时离开排练室。若你是房主，房间将解散。继续退出吗？'))return;
    await hubRequest('logout');
    authEvents?.postMessage('change');
    resetAccount();
    await refresh();
    app.message('已退出账号');
  });
  for(const close of document.querySelectorAll('[data-close]')) close.onclick=()=>close.closest('dialog').close();
  let publicRequest=0;
  async function openPublic(list) {
    const requestId=++publicRequest;
    open('public-box');
    const rows=el('public-items');
    rows.replaceChildren();
    el('public-title').textContent=list?.name||'热门歌单';
    if(!list) {
      for(const l of state.lists) rows.append(button(l.name+' · '+l.author+' · '+l.stars+' 收藏',()=>openPublic(l)));
      return;
    }
    if(!list.songs){
      rows.append(node('p','正在读取歌单…'));
      try{list=await hubRequest('public-list',{id:list.id});}
      catch(e){
        if(publicRequest===requestId)rows.replaceChildren(node('p',e.message));
        return;
      }
      if(requestId!==publicRequest||!el('public-box').open)return;
      el('public-title').textContent=list.name;
      rows.replaceChildren();
    }
    const head=node('div','');head.className='lineup';
    head.append(node('span',list.author+' · '+(list.count??list.songs.length)+' 首'),button((list.liked?'取消收藏':'收藏')+' · '+list.stars,async()=>{
      if(!login())return;
      await hubRequest('like',{id:list.id,like:!list.liked});await refresh();return openPublic({id:list.id,name:list.name});
    }));
    if(!list.mine&&state.support)head.append(button('反馈',()=>support.submit('list',list.id,list.name)));
    rows.append(head);
    for(const s of list.songs){
      const song={...base(s),id:s.catalogId||s.id};
      const entry=button(song.title,()=>{el('public-box').close();return app.show(song);});
      entry.disabled=!!s.unavailable;
      if(!s.unavailable)entry.append(difficultyBadge(song));
      const line=node('div','');line.className='public-song-row';
      line.append(entry);
      if(!s.unavailable)line.append(button('收藏',()=>app.collections.edit(song)));
      rows.append(line);
    }
  }
  let likedOnly=false,listPage=0,listGeneration=0,listTimer;
  async function searchLists(){
    if(el('hot').hidden)return;
    const seq=++listGeneration,grid=el('playlist-grid'),pages=el('playlist-pages');
    el('list-title').textContent=likedOnly?'收藏的歌单':'热门歌单';
    grid.replaceChildren(node('p','正在查询…'));pages.replaceChildren();
    try{
      const {items,total}=await hubRequest('public-lists',{q:el('list-query').value.trim(),liked:likedOnly,offset:listPage*12});
      if(seq!==listGeneration)return;
      if(!items.length&&listPage){listPage=0;return searchLists();}
      grid.replaceChildren();
      if(!items.length){
        const blank=node('div','');blank.className='playlist-empty';
        blank.append(node('strong',el('list-query').value?'没有找到相关歌单':likedOnly?'尚未收藏歌单':'还没有公开歌单'),
          node('p',likedOnly?'在热门歌单中点击收藏，就可以在这里找到它。':'可以在「我创建的歌单」中公开分享曲目。'),
          button(likedOnly?'浏览热门歌单':'我创建的歌单',()=>{
            if(likedOnly){app.selectLibrary(false);el('browse-lists').click();}
            else app.selectLibrary('playlists');
          }));
        grid.append(blank);
      }
      for(const [i,l] of items.entries()){
        const card=node('article',''),openList=button('',()=>openPublic(l)),art=node('i','');
        art.className='cover c'+i%7;art.textContent=Array.from(l.name)[0];
        const info=node('span','');
        info.append(node('strong',l.name),node('small',(l.pin&&!likedOnly?'置顶 · ':'')+l.author+' · '+l.count+' 首'));
        openList.append(art,info);openList.title=l.name;
        const star=button((l.liked?'已收藏':'收藏')+' · '+l.stars,async()=>{
          if(!login())return;
          await hubRequest('like',{id:l.id,like:!l.liked});await searchLists();
        });
        star.setAttribute('aria-pressed',!!l.liked);
        card.append(openList,star);
        const pin=!likedOnly&&featureButton(l,true);
        if(pin)card.append(pin);
        grid.append(card);
      }
      if(total>12){
        const move=n=>{listPage+=n;return searchLists();};
        const prev=button('上一页',()=>move(-1)),next=button('下一页',()=>move(1));
        prev.disabled=!listPage;next.disabled=(listPage+1)*12>=total;
        pages.append(prev,node('span',(listPage+1)+' / '+Math.ceil(total/12)),next);
      }
    }catch(e){if(seq===listGeneration)grid.replaceChildren(node('p',e.message));}
  }
  el('list-query').oninput=()=>{
    listGeneration++;clearTimeout(listTimer);listPage=0;
    listTimer=setTimeout(searchLists,200);
  };
  function openLists(liked){
    clearTimeout(listTimer);likedOnly=liked;listPage=0;
    el('list-query').value='';return searchLists();
  }
  async function upload(song) {
    if(!song) throw Error('缺少曲谱，请重新选择');
    if((song.catalog||song.cloud)&&song.sha)return song.ext==='pdf'?{id:song.id}:{id:song.id,sha256:song.sha};
    const file=await app.getFile(song);
    const sha256=await app.fileKey(file.blob);
    if(song.catalog||song.cloud||app.library.some(s=>s.id===song.id&&s.sha===sha256))return song.ext==='pdf'?{id:song.id}:{id:song.id,sha256};
    const asset=await hubRequest('upload',file.blob,{title:song.title,ext:song.ext,difficulty:originalLevel(song),account:state.me?.id});
    return song.ext==='pdf'?{id:asset.id}:asset;
  }
  el('publish-list').onclick=run(async()=>{
    if(!login()) return;
    const g=app.collections.shelf();
    if(!g?.ids.length) throw Error('请先添加曲谱');
    if(!confirm('公开《'+g.name+'》？仅分享曲谱和曲序，不包含个人精校。'))return;
    const songs=[],account=state.me.id;
    await app.loadChoices();
    const lookup=new Map(app.catalog().map(s=>[s.id,s]));
    for(const id of g.ids){
      if(state.me?.id!==account)throw Error('登录已变化，请重新发布');
      const song=lookup.get(id);
      if(!song||song.unavailable)throw Error('歌单中有暂不可用的曲谱，请移除后重试');
      if(song.catalog){songs.push(song.catalogId||song.id);continue;}
      const sha=song.sha||await app.fileKey((await app.getFile(song)).blob);
      const entry=(await hubRequest('catalog',{sha,limit:1})).items[0];
      if(!entry)throw Error('《'+song.title+'》未收录在在线谱库中，请先投稿或从歌单移除。');
      songs.push(entry.id);
    }
    await hubRequest('publish',{account,local:g.id,name:g.name,songs:[...new Set(songs)]});
    await refresh();app.message('歌单已公开。后续修改请点击「更新公开歌单」。');
  });
  async function hide(list){
    if(!list||!confirm('取消公开这张歌单？本地歌单会保留。'))return;
    await hubRequest('unpublish',{id:list.id});await refresh();app.message('已取消公开');
  }
  el('hide-list').onclick=run(()=>hide(selected()));
  const manage=catalogAdmin({songs:app.songs,request:hubRequest,button,open,run,saveFile:app.saveFile,preview:app.previewCatalog,updated:()=>Promise.all([app.refreshCatalog(),refresh()])});
  const posts=submissions({getFile:app.getFile,request:hubRequest,login,button,open,run,home:()=>state});
  const support=createSupport({app,view,redraw:()=>{
    app.redraw();
    if(!el('hot').hidden)searchLists();
  },home:()=>state,login,button,open,run,refresh,request:hubRequest});
  const renderWorkspace=createWorkspace({app,loadBand,support,button,run,open,home:()=>state,refresh,request:hubRequest,base,bandSong,upload,hide,openPublic});
  function reset(){
    if(saveTimer) save().catch(()=>{});
    sheet=null;
    el('team-bar').hidden=true;el('note-box').close();
  }
  async function load(song) {
    const find=()=>state.bands.find(b=>b.id===song.band);
    if(!find())await refresh();
    const b=find();
    await loadBand(b);
    if(!b?.songs?.some(x=>x.id===song.songId))return;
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
    },item=>app.openTake(item,()=>hubRequest('stem-audio',{...ref,clip:item.id})));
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
  async function runCloud(song){
    try{await posts.fromCloud(song);}catch(e){app.message(e.message);}
  }
  return {staff:()=>view.staff(state.me),featureButton,openPublic,openLists,submitCloud:runCloud,reportEdition:p=>support.submit('edition',p.id,'精校 · '+p.author),reportScore:s=>support.submit('score',s.catalogId||s.id,s.title),nickname:()=>state.me?.name,handles:()=>!!state.handles,account:()=>state.me?.id,render,refresh,groups,load,mount,reset,displayBar,restoreClips,ref:()=>sheet?.ref};
}
