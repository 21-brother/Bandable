import {catalogFailure} from './network.js';
import {publicId,shareScore,watchScores,parseLink} from './score-links.js';
import {localScoreFilter} from '../search-text.mjs';
import {scoreFormats as formats,playableFormats} from '../sidecar.mjs';
import {toneChoices,originalTone,separateChannels,applyTones,readTones} from './tones.js';
import {officialData,validateExtra,fingerprint,localExtra,scoreAnalysis,validateReview,EditionError} from './edition.js';
import {countPlan,drums} from './timing.js';
import {createWallet} from './plectrums.js';
import {editionDialog} from './editions.js';
import {reviewEditor} from './review.js';
import {onReconnect} from './api.js';
import {songPages} from './works.js';
import {createCommunity,hubRequest} from './hub.js';
import {scoreLayout,loopPicker} from './score-layout.js';
import {createMarkers,capturePosition,groupMarks} from './markers.js';
import {personalPanel,tabs} from './personal.js';
import {createCollections} from './collections.js';
import { defaults, generateTab } from './fingering.js';
import {difficultyBadge,rateScore} from './difficulty.js';
import { arrange, grades, role } from './arrangement.js';
import { paintChords, showLegend } from './chord-display.js';
import { annotationMap, hideNativeLabels, progression } from './annotations.js';
import { instrument,validSetup } from './instrument.js';
import { transposeScore } from './transpose.js';
import { keyName, prepareKeys, refineKeys, playingPosition } from './keys.js';
import { keyFeatures } from './key-features.js';
import { melodyAnalysis } from './melody.js';
import { createRehearsal } from './room.js';

const el = id => document.getElementById(id);
let featured=[],listPicks=[],savedLists=false;
const library=[];
const collectedIds=()=>new Set(collections.groups().flatMap(g=>g.ids));
let page=0,catalogRequest=0,catalogStatus='正在读取在线谱库…';
let reviewIndex=[],cloud=[],cloudRequest=0,owner,cloudStatus='',space,personalTab=0;
const uniqueSongs=items=>[...new Map(items.map(s=>[s.id,s])).values()];
let chart='favorites',browseLists=false;
for(const b of el('charts').children)b.onclick=()=>{
  chart=b.dataset.chart;page=0;
  for(const tab of el('charts').children)tab.setAttribute('aria-pressed',tab===b);
  refreshCatalog();
};
function selectColumn(lists){
  browseLists=lists;
  render();
  if(lists)community.openLists(false);
  else refreshCatalog();
}
el('browse-scores').onclick=()=>selectColumn(false);
el('browse-lists').onclick=()=>selectColumn(true);
let highlightedWork;
const songs=songPages({
  featureButton:item=>community.featureButton(item),
  request:hubRequest,download,collect:s=>collections.edit(s),isCollected:id=>collections.byId(id).length,
  show:(item,restore)=>show(item,false,null,null,null,restore),report:s=>community.reportScore(s)
});
function openVersions(song){
  highlightedWork=song.work.id;
  for(const row of el('list').querySelectorAll('[data-work-id]')){
    row.classList.toggle('selected-work',row.dataset.workId===highlightedWork);
  }
  songs.open(song);
}
let onlineRows=[],onlineTotal=0,searchTimer,choiceRequest=0;
const onlineView=()=>!mine&&!grouped;
const currentQuery=()=>el('query').value.toLowerCase().trim();
async function refreshCatalog(){
  clearTimeout(searchTimer);
  const request=++catalogRequest;
  const q=onlineView()?currentQuery():'';
  const offset=onlineView()?page*24:0;
  try{
    const result=await hubRequest('catalog',{q,offset,chart,groupWorks:true,limit:24,featured:!q&&!offset});
    if(request!==catalogRequest)return;
    if(!Array.isArray(result?.items)||!Number.isFinite(result.total))
      throw Object.assign(Error('曲库数据格式异常'),{catalogCode:'DATA'});
    if(!result.items.length&&result.total&&offset){page=0;return refreshCatalog();}
    onlineRows=result.items.map((song,i)=>({...song,index:(i+offset)%7}));
    onlineTotal=result.total;
    if(!q&&!offset)featured=result.featured??[];
    if(!q&&!offset&&onlineView())library.splice(0,library.length,...onlineRows);
    if(grouped)await loadChoices();
    catalogStatus=onlineTotal||q?'':'暂无在线曲谱';
  }catch(error){
    if(request!==catalogRequest)return;
    catalogStatus=catalogFailure(error);
    onlineRows=[];onlineTotal=0;featured=[];
  }
  render();
}
// Resolve only playlist references. Browsing the catalog never downloads a full index.
async function lookupSongs(ids){
  const items=[];
  for(let i=0;i<ids.length;i+=100){
    const result=await hubRequest('catalog',{ids:ids.slice(i,i+100),limit:100});
    items.push(...result.items);
  }
  return items;
}
async function loadChoices(){
  const request=++choiceRequest;
  const ids=[...new Set(collections.groups().flatMap(g=>g.ids))].filter(id=>!id.startsWith('asset:')&&id.length<=120);
  const items=await lookupSongs(ids);
  if(request!==choiceRequest)return;
  library.splice(0,library.length,...uniqueSongs([...onlineRows,...items]));
  if(grouped)render();
}
const searchChoices=(q,offset)=>hubRequest('catalog',{q,offset,limit:24,playable:true});
const personal=()=>uniqueSongs([...cloud].filter(s=>!s.unavailable&&s.ext!=='pdf'));
function scoreTagButton(tag){
  const b=document.createElement('button'),input=el('query');
  const key='#'+(/\s/u.test(tag)?'"'+tag+'"':tag);
  const terms=input.value.match(/#"[^"]+"|\S+/gu)||[];
  const normalize=s=>s.normalize('NFKC').toLowerCase();
  const remaining=terms.filter(t=>normalize(t)!==normalize(key));
  const pressed=remaining.length!==terms.length;
  b.textContent='#'+tag;
  b.setAttribute('aria-label','搜索曲谱标签 '+tag);
  b.setAttribute('aria-pressed',pressed);
  b.onclick=()=>{
    const next=(pressed?remaining:[...terms,key]).join(' ');
    input.value=next.length>input.maxLength?key:next;
    updateFilter();
  };
  return b;
}
function updateFilter(){
  page=0;
  if(onlineView()){
    catalogRequest++;
    clearTimeout(searchTimer);
    searchTimer=setTimeout(refreshCatalog,180);
  }
  render();
}
async function syncAccount(me){
  const request=++cloudRequest;
  if(owner!==me?.id||!me){
    savedLists=false;el('favorite-scope').value='all';
    if(owner!==me?.id){highlightedWork=null;songs.resetSelection();}
    owner=me?.id;cloud=[];reviewIndex=[];cloudStatus='';space=me;choiceRequest++;
    collections.bind(owner);saved=[];syncLibrary().catch(()=>{});render();
  }
  wallet.sync(owner,me?.picks);
  // Loading personal positions must not block opening or reading a score.
  marks.reload();
  if(!owner)return;
  try{
    const result=await hubRequest('cloud',{account:owner});
    if(request!==cloudRequest)return;
    if(!result.space||!result.organizer)throw Error('个人曲库暂不可用，请稍后重试');
    wallet.sync(owner,result.picks);
    space=result.space;
    reviewIndex=result.reviews??[];
    Object.assign(me,space);
    cloud=result.items.map(s=>({...s,cloud:true,account:owner,source:s.catalog?'我的收藏':'个人云谱'}));
    collections.bind(owner,result.organizer);
    cloudStatus='';
    if(grouped)loadChoices().catch(e=>message(e.message));
  }catch(e){
    if(request!==cloudRequest)return;
    cloudStatus=e.message||'个人云谱读取失败，请稍后重试';
  }
  render();
}
async function sendCloud(blob,title,ext,account,difficulty){
  if(!Number.isFinite(space?.quota))throw Error('暂时无法读取云空间，请稍后重试');
  if(!formats.includes(ext))throw Error('不支持的格式');
  if(blob.size>12*1048576)throw Error('单份曲谱最大 12 MB');
  if(!account||account!==owner)throw Error('账号已变化');
  await hubRequest('upload',blob,{account,title,ext,difficulty,storeCloud:true});
}
async function uploadFiles(files,progress){
  const account=owner;
  for(const [i,file] of files.entries()){
    if(account!==owner)return;
    progress(i);
    try{await sendCloud(file,file.name.replace(/\.[^.]+$/,''),file.name.split('.').pop().toLowerCase(),account);}
    catch(e){progress(i+1,file.name+' · '+e.message);}
  }
  if(owner===account){
    if((mine||grouped)&&!el('library-content').hidden)selectPersonal(0,false);
    await syncAccount({id:account});
  }
}
async function pin(song,control){
  const account=owner;
  if(!account)return el('account').click();
  control.disabled=true;
  try{
    if(song.catalog)await hubRequest('cloud-save',{account,id:song.catalogId||song.id});
    else{
      if(!confirm('上传《'+song.title+'》到个人云谱？仅自己可见，除非另行分享。'))return;
      await sendCloud((await getFile(song)).blob,song.title,song.ext,account,song.difficulty);
    }
    if(owner===account){await syncAccount({id:account});message(song.catalog?'已加入我的收藏':'已上传到个人云谱');}
  }catch(e){message(e.message);}
  finally{control.disabled=false;}
}
async function unpin(song){
  if(!confirm(song.catalog?'取消收藏《'+song.title+'》？已有歌单不会受影响。':
    '删除个人云谱《'+song.title+'》并从个人歌单中移除？已分享给乐队的原谱仍会保留并占用空间。'))return;
  const account=owner;
  try{
    await hubRequest('cloud-remove',{account,id:song.id});
    if(owner===account){await syncAccount({id:account});message(song.catalog?'已取消收藏':'已移除个人云谱');}
  }catch(e){message(e.message);}
}

let api, pdfUrl, current, noticeTimer, band;
function readPref(key, fallback) {
  try { return JSON.parse(localStorage.getItem('riffroom:'+key)) ?? fallback; }
  catch { return fallback; }
}
function writePref(key, value) {
  try { localStorage.setItem('riffroom:'+key, JSON.stringify(value)); }
  catch { message('浏览器未能保存偏好，本次仍然生效。'); }
}
const savedTab=readPref('tab',defaults);
let options={
  tuning:['standard','dropD','auto'].includes(savedTab.tuning)?savedTab.tuning:defaults.tuning,
  maxFret:Number.isInteger(savedTab.maxFret)&&savedTab.maxFret>=1&&savedTab.maxFret<=24?savedTab.maxFret:defaults.maxFret
};
let aiKeys=readPref('aiKeys',true);
const annotations={keys:true,labels:true,colors:readPref('chord-colors',false),
  format:'name',simple:false,...readPref('annotations',{})};
let mine = false, grouped=false, saved = [];
const marks=createMarkers({request:hubRequest,owner:()=>owner,clock:clockTime,button,message,
  login:()=>el('account').click(),refresh:()=>{if(mine)render();},
  position:markerPosition,seek:seekMarker,go:openMarker});
function markerPosition(){
  if(!band?.midiReady||!current||!api?.tickCache?.masterBars.length)return null;
  const position=capturePosition(api,{enabled:el('loop').checked,exact:band.exactLoop,
    from:+el('loop-from').value,to:+el('loop-to').value});
  return {sha:band.context.sha256,...position,
    title:(el('title').textContent||current.title).slice(0,200),ext:current.ext};
}
function seekMarker(mark){
  if(!api||!band?.midiReady||band.context.sha256!==mark.sha)return message('请等待原谱载入。');
  if(rehearsal.linked||rehearsal.punch.active)return message('合练同步或录制时暂不能跳转。');
  const {loop}=mark,bars=api.tickCache.masterBars,end=bars.at(-1).end;
  if(mark.tick>end||loop&&(loop.endTick>end||loop.to>api.score.masterBars.length))return message('标签位置超出当前曲谱范围。');
  cancelPrecount();
  el('loop').checked=!!loop;
  el('loop-from').value=loop?.from??1;
  el('loop-to').value=loop?.to??el('loop-to').max;
  const range=applyLoop(loop?.exact?loop:null);
  const tick=range&&(mark.tick<range.startTick||mark.tick>=range.endTick)?range.startTick:mark.tick;
  const {index,offset}=playingPosition(bars,tick);
  api.tickPosition=tick;
  displayKey(index,offset);
  revealMeasure(index);
}
async function openMarker(mark){
  if(rehearsal.active)return message('请先退出排练室，再打开个人标签。');
  const account=owner;
  if(!account)return;
  const local=saved.find(s=>s.blob&&s.id==='local:'+mark.sha);
  if(local)return show({...local,startMark:mark});
  const {song}=await hubRequest('marker-open',{account,id:mark.id});
  if(account!==owner||!mine||personalTab!==4||el('library').hidden||rehearsal.active)return;
  if(song&&song.sha===mark.sha)return show({...song,startMark:mark,...(song.asset?{account,cloud:true}:{})});
  const dialog=el('mark-source'),input=el('mark-original');
  el('mark-source-name').textContent=mark.title+' · '+mark.name;
  input.value='';
  input.onchange=async()=>{
    const file=input.files[0];
    if(!file||account!==owner)return;
    try{
      if(await fileKey(file)!==mark.sha)return el('mark-source-name').textContent='文件不匹配，请选择《'+mark.title+'》的原始版本。';
      if(account!==owner||!dialog.open)return;
      dialog.close();
      await openFile(file,mark);
    }catch{message('读取原谱失败，请重新选择。');}
  };
  dialog.showModal();
}
const reloadPersonal=()=>syncAccount(owner?{id:owner}:null);
const wallet=createWallet({request:hubRequest,owner:()=>owner,saveFile,
  login:()=>el('account').click(),preview:song=>!!returnToCatalog&&current===song});
const editions=editionDialog({request:hubRequest,report:p=>community.reportEdition(p),owner:()=>owner,refresh:reloadPersonal,message});
const collections=createCollections(render,message,{request:hubRequest,refresh:async()=>{
  await reloadPersonal();
  if(onlineView())await refreshCatalog();
  songs.refreshVersions();
}});
const drawPersonal=personalPanel({owner:()=>owner,login:()=>el('account').click(),upload:uploadFiles,select:selectPersonal});
el('restore-lists').onclick=()=>collections.migrate(cloud,lookupSongs).catch(e=>message(e.message));
function selectPersonal(i,refresh=true){
  savedLists=false;browseLists=false;el('favorite-scope').value='all';
  el('review-filter').value='all';
  if(i===4||personalTab===4)el('query').value='';
  personalTab=i;mine=i!==3;grouped=i===3;page=0;
  collections.reset();
  if(refresh)reloadPersonal();
  if(grouped)loadChoices().catch(e=>message(e.message));
  render();
}
el('saved-scores').onclick=()=>selectPersonal(1);
el('saved-lists').onclick=()=>{
  if(!owner)return el('account').click();
  savedLists=true;render();community.openLists(true);
};
el('favorite-scope').onchange=el('review-filter').onchange=()=>{page=0;render();};
function reviewRows(uploads){
  const extras=new Map(reviewIndex.map(r=>[r.sha,r]));
  const rows=uploads.map(s=>({...s,hasEdition:extras.has(s.sha)}));
  const sources=new Map([...cloud,...uploads].map(s=>[s.sha,s]));
  const local=new Map(saved.filter(s=>s.blob&&s.id.startsWith('local:')).map(s=>[s.id.slice(6),s]));
  for(const extra of extras.values()){
    const {sha,ext,catalogId}=extra;
    const title=extra.title||'未命名精校 · '+sha.slice(0,8);
    const src=sources.get(sha)??(!catalogId&&local.has(sha)?{...local.get(sha),cloud:false}:null);
    rows.push({id:catalogId||'extra:'+sha,sha,ext,filename:title+'.'+ext,
      catalog:!!catalogId,reviewOnly:!catalogId&&!src,cloud:true,account:owner,...src,title:extra.title||src?.title||title,personalReview:extra});
  }
  return rows;
}
function matchOriginal(song){
  const input=document.createElement('input');
  input.type='file';input.accept=playableFormats.map(ext=>'.'+ext).join(',');
  input.onchange=async()=>{
    const file=input.files[0];
    if(!file)return;
    try{
      if(file.size>12*1048576||await fileKey(file)!==song.sha)return message('文件内容与这份精校不匹配，请选择对应原谱。');
      if(owner===song.account)await openFile(file);
    }catch{message('无法读取原谱，请重新选择。');}
  };
  input.click();
}
async function reviewAction(song,remove){
  const ref={account:song.account,sha256:song.sha};
  if(!ref.account||ref.account!==owner)return;
  try{
    if(remove){
      if(!confirm('删除《'+song.title+'》的个人云精校？'+(song.personalReview.publicationId?'社区精校将一并撤回，已发布的精校扣回 30 拨片。':'')+'原谱和乐队中的精校副本不变。'))return;
      await hubRequest('extra-save',{...ref,extra:null});
      await reloadPersonal();message('已删除个人精校');
    }else{
      const {extra}=await hubRequest('extra',ref);
      if(!extra||owner!==ref.account)throw Error('请刷新个人云谱');
      saveFile(new Blob([JSON.stringify(extra)],{type:'application/json'}),song.title+'.bandable.json');
    }
  }catch(e){message(e.message);}
}
let session = 0;
const database = new Promise((resolve,reject) => {
  const request = indexedDB.open('riffroom-library',1);
  request.onupgradeneeded = () => request.result.createObjectStore('scores',{keyPath:'id'});
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
async function store(action,mode='readwrite') {
  const db = await database;
  return new Promise((resolve,reject) => {
    const tx = db.transaction('scores',mode);
    const request = action(tx.objectStore('scores'));
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error);
  });
}
let recentRequest=0;
const historyKey=()=>owner||'guest';
async function syncLibrary(){
  const n=++recentRequest,scope=historyKey();
  const all=await store(s=>s.getAll(),'readonly');
  if(n!==recentRequest||scope!==historyKey())return;
  saved=all.filter(s=>formats.includes(s.ext)&&(!s.scopeId||s.scopeId===scope)).map(s=>{
    const {scopeId,itemId,id:cacheKey,...data}=s;
    const id=itemId||cacheKey;
    return {...data,cacheKey,id,localCopy:!!data.blob,recent:true,legacy:!scopeId};
  }).sort((a,b)=>b.time-a.time);
  render();
}
async function remember(song){
  const scopeId=historyKey(),local=!!song.blob&&!song.catalog&&!song.cloud&&!song.band;
  if(!local&&!song.band&&!song.catalog&&!song.cloud)return;
  const {title,author,ext,instrument,difficulty,filename,sha,catalog,asset,band:team,songId}=song;
  const itemId=local&&!song.id.startsWith('local:')?'local:'+await fileKey(song.blob):song.id;
  const id=scopeId+'|'+itemId;
  const record={id,scopeId,itemId,title,author,ext,instrument,difficulty,filename,time:Date.now()};
  if(local)record.blob=song.blob;
  else Object.assign(record,{catalog,catalogId:song.catalogId,sha,asset,band:team,songId,cloud:!!song.cloud,account:owner});
  if(scopeId!==historyKey())return;
  await store(s=>s.put(record));
  await syncLibrary();
}
async function removeRecent(items){
  if(!confirm('移除'+(items.length>1?'全部': '这条')+'打开记录和本机副本？原文件和云谱会保留。'))return;
  try{
    await store(s=>{let req;for(const row of items)req=s.delete(row.cacheKey);return req;});
    await syncLibrary();
  }catch{message('移除记录失败，请检查浏览器存储权限。');}
}
el('clear-recent').onclick=()=>removeRecent(saved);
function message(text) {
  clearTimeout(noticeTimer);
  el('notice').textContent = text;
  el('notice').hidden = !text;
  noticeTimer = setTimeout(()=> el('notice').hidden = true,4400);
}
function button(icon,description,handler) {
  const b = document.createElement('button');
  b.title = description;
  b.setAttribute('aria-label',description);
  b.innerHTML = '<i data-lucide="'+icon+'"></i>';
  b.onclick = () => handler(b);
  return b;
}
function textSpan(text) {
  const span = document.createElement('span');
  span.textContent = text;
  return span;
}
function drawPicks(visible){
  const area=el('feature'),grid=el('pick-grid');
  area.hidden=!visible||!(featured.length||listPicks.length);
  if(area.hidden){grid.replaceChildren();return;}
  const cards=[...listPicks,...featured];
  grid.replaceChildren(...cards.map((song,i)=>{
    const card=document.createElement('article');
    card.className='pick-card tone-'+i%6;
    const open=document.createElement('button');
    open.className='pick-open';
    const unpin=community.featureButton(song,!!song.pin,true);
    if(song.pin){
      card.classList.add('list-pick');
      open.onclick=()=>community.openPublic(song);
      open.title='打开歌单《'+song.name+'》';
      const art=textSpan(''),icon=document.createElement('i'),copy=textSpan(''),title=document.createElement('strong'),info=document.createElement('small');
      icon.dataset.lucide='list-music';art.append(icon);art.className='list-art';
      title.textContent=song.name;
      info.textContent='置顶歌单 · '+song.count+' 首 · '+song.stars+' 收藏';
      copy.append(title,textSpan(song.author),info);open.append(art,copy);card.append(open);
      if(unpin)card.append(unpin);
      return card;
    }
    open.onclick=()=>show(song);
    open.title='打开《'+song.title+'》'+(song.version||'');
    const record=textSpan(''),sleeve=textSpan(''),icon=document.createElement('i');
    record.className='record';record.setAttribute('aria-hidden','true');
    icon.dataset.lucide=({'木吉他':'guitar','电吉他':'guitar','钢琴':'piano','鼓':'drum','贝斯':'guitar','乐队合奏':'audio-lines'})[song.instrument]||'music-2';
    sleeve.append(icon);record.append(sleeve);
    const copy=textSpan(''),title=document.createElement('strong'),artist=textSpan(song.author),info=document.createElement('small');
    title.textContent=song.title;
    info.textContent=[song.instrument,song.version|| (song.tracks?song.tracks+' 轨':''),song.bpm?song.bpm+' BPM':''].filter(Boolean).join(' · ');
    copy.append(title,artist,info);
    open.append(record,copy);
    const fav=button('heart','收藏 · '+song.title,()=>collections.edit(song));
    fav.setAttribute('aria-pressed',!!collections.byId(song.id).length);
    card.append(open,fav,button('download','下载 '+song.title,b=>download(song,b)));
    if(unpin)card.append(unpin);
    return card;
  }));
}
function render() {
  syncReaderFavorite();
  songs.syncFavorites();
  const publicHome=onlineView()&&!el('library-content').hidden;
  el('discover-nav').hidden=!publicHome;
  el('browse-scores').setAttribute('aria-pressed',!browseLists);
  el('browse-lists').setAttribute('aria-pressed',browseLists);
  el('charts').hidden=!publicHome||browseLists;
  const favoritesTab=mine&&personalTab===1;
  const listView=publicHome&&browseLists||favoritesTab&&savedLists;
  el('score-column').hidden=listView;
  el('hot').hidden=!listView;
  el('saved-tabs').hidden=!favoritesTab;
  el('saved-scores').setAttribute('aria-pressed',!savedLists);
  el('saved-lists').setAttribute('aria-pressed',savedLists);
  el('favorite-scope').hidden=!favoritesTab||savedLists;
  el('community-open').setAttribute('aria-pressed',!el('community').hidden);
  el('space-open').setAttribute('aria-pressed',!el('space-box').hidden);
  el('account').classList.toggle('on-profile',!el('profile').hidden);
  el('online').setAttribute('aria-pressed',!el('library-content').hidden && !mine && !grouped);
  el('mine').setAttribute('aria-pressed',mine||grouped);
  drawPicks(publicHome&&!browseLists&&!currentQuery()&&!page);
  const privateSongs=cloud.filter(s=>!s.catalog);
  const cloudTab=mine&&personalTab===0;
  el('review-filter').hidden=!cloudTab;
  const reviewFilter=el('review-filter').value;
  const inventory=reviewRows(privateSongs);
  const personalRows=inventory.filter(s=>reviewFilter==='upload'?!s.personalReview:reviewFilter==='published'?!!s.personalReview?.publicationId&&!s.personalReview.held:
    reviewFilter==='reviewed'?!!s.personalReview:reviewFilter==='only'?s.reviewOnly:true);
  const ids=el('favorite-scope').value==='default'?new Set(collections.groups()[0]?.ids):collectedIds();
  const favorites=cloud.filter(s=>ids.has(s.id));
  const recent=mine&&personalTab===2,marked=mine&&personalTab===4;
  const history=recent?saved.map(s=>s.catalog&&cloud.find(c=>c.id===s.id)?.unavailable?{...s,unavailable:true}:s):saved;
  drawPersonal(mine||grouped?personalTab:-1,[inventory.length,favorites.length,saved.length,collections.created().length,marks.items.length],space,marks.limit);
  el('personal-tip').parentElement.hidden=!!(favoritesTab&&savedLists);
  el('heading').textContent=favoritesTab?'收藏的曲谱':mine||grouped?tabs[personalTab]:currentQuery()?'曲谱搜索':'探索曲谱';
  el('row-type').textContent=recent?'打开时间':mine||grouped?'类型':'歌曲资料';
  el('query').placeholder=marked?'搜索曲名或标签名称':onlineView()?'曲名、艺人、作品或 #电吉他':'曲名、作者或 #标签';
  const query=currentQuery();
  const catalog=grouped?uniqueSongs([...cloud,...library]):marked?marks.items:mine?[personalRows,favorites,history][personalTab]:onlineRows;
  const rows=collections.draw(grouped,catalog,recent);
  const filtered=onlineView()?rows:rows.filter(localScoreFilter(query));
  const items=marked?groupMarks(filtered):filtered;

  const total=onlineView()?onlineTotal:items.length;
  el('item-count').textContent=marked?total+' 首 · '+filtered.length+' 个标签':total+(cloudTab?' 项':' 首');
  el('list').replaceChildren();
  const pages=grouped?1:Math.ceil(total/24);
  page=Math.max(0,Math.min(page,pages-1));
  const pager=el('catalog-page');
  pager.hidden=pages<=1;
  if(pages>1){
    const turn=step=>{page+=step;if(onlineView())refreshCatalog();else render();el('heading').scrollIntoView({block:'center'});};
    const prev=button('chevron-left','上一页',()=>turn(-1)),next=button('chevron-right','下一页',()=>turn(1));
    prev.disabled=!page;next.disabled=page===pages-1;
    pager.replaceChildren(prev,textSpan((page+1)+' / '+pages),next);
  }
  const visible=grouped||onlineView()?items:items.slice(page*24,page*24+24);

  const uploaded=new Set(privateSongs.map(s=>'local:'+s.sha));
  for (const [index,song] of visible.entries()) {
    if(marked){el('list').append(marks.row(song,!!query));continue;}
    const row = document.createElement('div');
    row.className = 'row';
    const name = document.createElement('button');
    name.className = 'piece';
    const cover = document.createElement('i');
    cover.className = 'cover c'+(song.index ?? 1);
    cover.setAttribute('aria-hidden','true');
    const work=onlineView()?song.work:null;
    if(work){
      row.dataset.workId=work.id;
      row.classList.toggle('selected-work',highlightedWork===work.id);
    }
    const label = textSpan(work?.title||song.title);
    const by = document.createElement('small');
    by.textContent = work?.artists?.map(a=>a.name).join('、') || work?.artist || song.author || song.filename || '';
    if(work)by.textContent+=[song.title!==work.title?song.title:'',song.tracks?song.tracks+' 轨':'',work.versions>1?work.versions+' 版':''].filter(Boolean).map(v=>' · '+v).join('');
    if(song.version)by.textContent+=' · '+song.version;
    if(song.arranger)by.textContent+=' · 改编 '+song.arranger;
    if(onlineView()){
      const rank=document.createElement('em');
      rank.className='chart-position';
      rank.textContent=String(page*24+index+1).padStart(2,'0');
      cover.append(rank);
      if(chart==='latest'&&song.added)by.textContent+=' · '+new Date(song.added).toLocaleDateString('zh-CN');
      if(chart!=='latest')by.textContent+=' · '+(song[chart]??0)+(chart==='favorites'?' 收藏':' 次打开');
    }
    if(song.unavailable){row.classList.add('withdrawn');name.disabled=true;by.textContent=[by.textContent,'暂不可用'].filter(Boolean).join(' · ');}
    if(cloudTab&&song.personalReview){
      const r=song.personalReview;
      row.classList.add('edition-row');
      cover.replaceChildren(Object.assign(document.createElement('span'),{textContent:'校'}));
      by.textContent=(song.reviewOnly?'选择对应原谱':song.localCopy?'匹配本机原谱':'打开并应用')+(r.updated?' · '+new Date(r.updated).toLocaleDateString('zh-CN'):'');
      const tag=textSpan(r.held?'精校 · 已停止公开':r.publicationId?(r.publishedCurrent?'精校 · 已发布':'精校 · 有改动'):'精校 · 私人');
      tag.className='review-flag';by.prepend(tag);
    }else{
      if(onlineView()&&song.editionCount){
        const tag=textSpan('社区精校 '+song.editionCount);
        tag.className='review-flag';by.prepend(tag);
      }
      by.prepend(difficultyBadge(song));
      if(cloudTab)by.prepend(textSpan(song.hasEdition?'原谱 · 有精校　':'原谱　'));
    }
    label.append(by);
    const tags=[...new Set([...(song.tags||'').split(/[,，、;；]/).map(s=>s.trim()).filter(Boolean)])];
    let firstCell=name;
    if(tags.length) {
      const line=document.createElement('small');
      line.className='song-tags';
      line.title=tags.join(' · ');
      if(onlineView()){
        firstCell=document.createElement('div');firstCell.className='tagged-piece';
        firstCell.append(name,line);
        for(const tag of tags)line.append(scoreTagButton(tag));
      }else{
        for(const tag of tags)line.append(textSpan('#'+tag));
        label.append(line);
      }
    }
    name.append(cover,label);
    name.onclick = () => song.reviewOnly?matchOriginal(song):work?openVersions(song):show(song);
    if(song.reviewOnly)name.title='选择对应的本地原谱，按文件内容匹配精校';
    const actions = textSpan('');
    actions.className = 'toolbar';
    if (grouped) {
      const up=button('chevron-up','上移 '+song.title,()=>collections.move(song.id,items[index-1]?.id));
      const down=button('chevron-down','下移 '+song.title,()=>collections.move(song.id,items[index+1]?.id));
      up.disabled=index===0;
      down.disabled=index===items.length-1;
      actions.append(up,down);
    } else if (!mine) {
      const pin=community.featureButton(song);
      if(pin)actions.append(pin);
      actions.append(button('message-square-text','反馈 · '+song.title,()=>community.reportScore(song)));
    }
    if(recent){
      if(song.localCopy){
        const done=uploaded.has(song.id);
        const b=button(done?'cloud-check':'cloud-upload',done?'已上传':'上传到个人云谱',control=>pin(song,control));
        b.disabled=done;actions.append(b);
      }
      actions.append(button('trash-2','移除记录 · '+song.title,()=>removeRecent([song])));
    }else if(cloudTab&&song.personalReview){
      const publish=document.createElement('button');
      publish.className='edition-manage';
      publish.textContent=song.personalReview.held?'查看原因':song.personalReview.publicationId?'管理发布':'发布精校';
      publish.onclick=()=>editions({write:true,sha:song.sha,account:song.account,title:song.title,digest:song.personalReview.digest});
      actions.append(publish);
    }else{
      const memberships=collections.byId(song.id);
      const liked=!!memberships.length;
      const organize=button('heart',(liked?'管理收藏':'收藏')+' · '+song.title,()=>collections.edit(song));
      organize.className='organize-song';
      organize.classList.toggle('favorite',liked);
      organize.setAttribute('aria-pressed',liked);
      if(liked)organize.title='已加入 '+memberships.map(g=>g===collections.groups()[0]?'默认收藏夹':g.name).join('、')+' · 管理收藏';
      actions.append(organize);
      if(!song.unavailable)actions.append(button('download','下载 '+song.title,b=>download(song,b)));
      if(mine&&personalTab===0&&song.cloud&&!song.catalog){
        actions.append(button('send','投稿 · '+song.title,()=>community.submitCloud(song)));
        actions.append(button('trash-2','删除云谱 · '+song.title,()=>unpin(song)));
      }
    }
    if(cloudTab&&song.personalReview){
      actions.append(button('file-json','下载精校文件',()=>reviewAction(song,false)),
        button('book-x','删除个人精校',()=>reviewAction(song,true)));
    }
    const format = (song.ext.startsWith('gp')||song.ext==='gtp') ? 'Guitar Pro' : song.ext==='mid'?'MIDI':song.ext.toUpperCase();
    const instrument=textSpan(song.instrument || '—');
    const kind=({'乐队合奏':'audio-lines','木吉他':'guitar','电吉他':'guitar','钢琴':'piano','文档':'file-text'})[song.instrument];
    if(kind) {
      const icon=document.createElement('i');
      icon.dataset.lucide=kind;
      instrument.prepend(icon);
    }
    const formatCell=textSpan('');
    formatCell.append(textSpan(format));
    const type=recent?new Date(song.time).toLocaleDateString('zh-CN'):mine||grouped?song.personalReview?'精校':song.catalog?'在线谱':'个人云谱':song.tracks?song.tracks+' 轨':'—';
    const version=textSpan(type);
    if(work){
      const peek=document.createElement('button');
      peek.className='work-open';
      peek.textContent=work.versions>1?work.versions+' 个版本':'歌曲资料';
      peek.onclick=()=>openVersions(song);
      version.replaceChildren(peek);
      name.title='查看歌曲资料与全部版本';
    }
    row.append(firstCell,instrument,formatCell,version,actions);
    el('list').append(row);
  }
  const empty=!items.length;
  el('empty-state').hidden=!empty;
  document.querySelector('.row.legend').hidden=empty||marked;
  if(empty) {
    const newShelf=grouped && !collections.shelf();
    const noSongs=grouped && !collections.shelf()?.ids.length;
    const action=el('empty-action');
    const empty=(title,description,label,fn)=>{
      el('empty-title').textContent=title;el('empty').textContent=description;
      action.textContent=label;action.onclick=fn;
    };
    const online=()=>selectLibrary(false);
    if(!owner&&(grouped||mine&&!recent)){
      empty('登录后使用'+tabs[personalTab],'在不同设备上同步你的曲谱、收藏和歌单。','登录',()=>el('account').click());
    }else if(marked&&marks.failure){
      empty('标签未能同步',marks.failure,'重试',marks.reload);
    }else if(marked&&!catalog.length){
      empty('还没有播放标签','打开曲谱，点节拍器旁的「标签」，记下想反复练习的位置。','浏览在线谱库',online);
    }else if(!marked&&cloudStatus&&(grouped||mine&&!recent)){
      empty('暂时无法打开个人曲库',cloudStatus,'重试',reloadPersonal);
    }else if(marked){
      empty('没有匹配的标签','试试其他曲名或标签名称。','清空搜索',()=>{
        el('query').value='';updateFilter();
      });
    }else if(newShelf){
      empty('创建你的第一张歌单','按乐队、演出或练习计划整理曲谱。','新建歌单',()=>el('create-list').click());
    }else if(noSongs){
      empty('歌单还是空的','点击曲谱旁的收藏按钮，选择这个歌单即可添加。','浏览在线谱库',online);
    }else if(recent&&!saved.length){
      empty('还没有打开记录','打开曲谱后，可从当前设备继续练习。','打开本地谱',()=>el('open').click());
    }else if(mine&&!recent&&!catalog.length){
      if(cloudTab&&reviewFilter!=='all')empty('此分类暂无内容','切换到全部，查看原谱和已保存的精校。','查看全部',()=>selectPersonal(0));
      else if(personalTab===0)empty('上传第一份个人云谱','支持 Guitar Pro、MIDI、MusicXML、MXL 和 PDF，可一次选择多份。','选择文件',()=>el('upload-cloud').click());
      else if(el('favorite-scope').value==='default')empty('默认收藏夹还没有曲谱','收藏时勾选默认收藏夹，曲谱就会出现在这里。','查看全部收藏',()=>selectPersonal(1));
      else empty('还没有收藏','点击在线谱旁的爱心，即可收藏到这里。','浏览在线谱库',online);
    }else if(!mine&&!grouped&&catalogStatus){
      el('empty-title').textContent=catalogStatus;el('empty').textContent='也可以打开本地谱继续练习。';
      action.textContent='刷新谱库';action.onclick=refreshCatalog;
    }else empty('没有匹配的曲谱',onlineView()?'换个关键词，或输入 #电吉他 搜索曲谱标签。':'试试其他关键词，或清除筛选条件。',onlineView()?'清空搜索':'清除筛选',()=>{
      collections.reset();updateFilter();
    });
  }
  community.render();
  lucide.createIcons();
}

async function getFile(song) {
  if(song.cloud&&(!owner||owner!==song.account))throw new EditionError('请重新从个人云谱选择曲谱');
  if (song.blob) return song;
  if(song.unavailable)throw new EditionError('曲谱暂不可用');
  if(song.asset||song.catalog){
    const blob=await hubRequest('file',{id:song.asset||song.songId||song.id});
    if(song.sha&&await fileKey(blob)!==song.sha)throw Error('曲谱校验失败');
    return {...song,blob};
  }
  const cache = saved.find(item=>item.id===song.id&&item.blob);
  if (cache) return {...song,blob:cache.blob};
  throw new EditionError('找不到曲谱文件');
}
function saveFile(blob,filename) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),30000);
}
async function download(song,control) {
  control.disabled = true;
  try {
    const file = await getFile(song);
    if(await wallet.save(song,'original',file.blob,file.filename))message('已发起下载');
  } catch(e) { message(e.message||'暂时无法下载，请检查网络或稍后再试。'); }
  finally { control.disabled=false; }
}
// Only administrative previews are exempt from normal catalog download rules.
let returnToCatalog=null,returnToVersions=null;
function setReaderReturn(restore,versions=null){
  returnToCatalog=restore;
  returnToVersions=versions;
  for(const id of ['back','reader-back']){
    const button=el(id);
    button.title=restore?'返回曲谱管理':versions?'返回版本选择':'返回曲库';
    button.setAttribute('aria-label',button.title);
    button.querySelector('span').textContent=restore?'返回管理':versions?'返回版本':'返回';
  }
}
function readerFavoriteId(){
  if(!current||returnToCatalog||current.unavailable)return;
  if(current.catalog)return current.catalogId||current.songId||current.id;
  if(current.cloud&&owner&&current.account===owner&&!current.band)return current.id;
}
function syncReaderFavorite(){
  el('reader-share').hidden=!!returnToCatalog||!publicId(current);

  const button=el('reader-favorite'),id=readerFavoriteId();
  button.hidden=!id;
  if(!id)return;
  const liked=!!collections.byId(id).length;
  button.setAttribute('aria-pressed',liked);
  button.title=liked?'已收藏 · 管理当前版本的收藏':'收藏当前版本';
  button.setAttribute('aria-label',button.title);
  button.querySelector('span').textContent=liked?'已收藏':'收藏';
}
el('reader-share').onclick=()=>{if(!returnToCatalog)shareScore(current);};
el('reader-favorite').onclick=()=>{
  const id=readerFavoriteId();
  if(id)collections.edit({id,title:[current.title,current.version].filter(Boolean).join(' · ')});
};
function closeReader() {
  if(current&&location.hash.startsWith('#score=')&&parseLink(location.hash)===publicId(current)){
    try{history.replaceState(history.state,'',location.pathname+location.search);}catch{}
  }
  setReaderReturn(null);
  cancelPrecount();
  rehearsal.punch.reset();
  visuals.reset();
  el('edition-box').close();el('review-box').close();el('download-box').close();
  community.reset();
  session++;
  band?.cancelKeys?.();
  band?.structure?.dispose();
  band?.picker?.dispose();
  band?.layout?.dispose();
  api?.destroy();
  api=null;
  band=null;
  if (pdfUrl) URL.revokeObjectURL(pdfUrl);
  pdfUrl=null;
  current=null;
  syncReaderFavorite();
  marks.sync();el('mark-source').close();el('mark-box').close();
  el('paper').replaceChildren();
  focusScore(false);
  el('reader').hidden=true;
  el('library').hidden=false;
  message('');
}
function selectLibrary(local,shelfId) {
  browseLists=false;savedLists=false;el('favorite-scope').value='all';
  if(!rehearsal.active) closeReader();
  el('community').hidden=local!=='community';
  el('space-box').hidden=local!=='space';
  el('profile').hidden=local!=='profile';
  el('library-content').hidden=['space','profile','community'].includes(local);
  if(shelfId)collections.select(shelfId);
  page=0;
  if(local===true||local==='playlists')community.refresh().catch(e=>message(e.message));
  mine=local===true;
  grouped=local==='playlists';
  if(mine||grouped)personalTab=grouped?3:owner?1:2;
  collections.reset();
  if(local===false)refreshCatalog();
  if(grouped)loadChoices().catch(e=>message(e.message));
  render();
  window.scrollTo(0,0);
}
const generatedTabs = new WeakMap();
const visuals=instrument({
  apply(i,value){
    const before=band.setups;
    band.setups={...before};
    if(value)band.setups[i]=value;
    else delete band.setups[i];
    try{renderArrangement();}catch(e){band.setups=before;throw e;}
    writePref('instrument:'+current.id,band.setups);
    if(community.ref())el('config-save').click();
  },
  resize:updateScrollOffset,
  position(){if(api?.tickCache?.masterBars.length){
    const p=playingPosition(api.tickCache.masterBars,api.tickPosition);
    visuals.sync(p.index,p.offset);
  }}
});
function updateScrollOffset() {
  // The initial cursor placement should leave the song header in view.
  if (api) api.settings.player.scrollOffsetY = band.follow ? -el('controls').offsetHeight - 26 : -window.innerHeight;
}
function startFollowing() {
  if (!band || band.follow) return;
  band.follow=true;
  updateScrollOffset();
}
el('reader').addEventListener('pointerdown',startFollowing,true);
el('reader').addEventListener('keydown',startFollowing,true);
el('reader').addEventListener('click',startFollowing,true);
new ResizeObserver(updateScrollOffset).observe(el('controls'));
function setNotation(mode) {
  for (const button of el('notation').children) {
    button.setAttribute('aria-pressed',Number(button.dataset.mode)===mode);
  }
  const hint = el('notation-note');
  hint.hidden = !hint.textContent || mode === alphaTab.StaveProfile.Score;
  updateScrollOffset();
  api.settings.display.staveProfile = mode;
  api.updateSettings();
}
function hasTab(staff) {
  return staff.isStringed && !staff.isPercussion && staff.bars.some(bar =>
    bar.voices.some(voice => voice.beats.some(beat =>
      beat.notes.some(note => note.string > 0 && note.fret >= 0))));
}
function midiStrings(track) {
  const program=track.playbackInfo.program;
  return band.midi && !track.isPercussion && program>=24 && program<40;
}
function assignFrets(track) {
  return generateTab(track,{...options,...band.setups[track.index]},role(track)==='贝斯');
}
function prepareStaves(track) {
  if (!track.staves.some(hasTab)) {
    if (!track.isPercussion && !band.native.has(track.index)) generatedTabs.set(track,assignFrets(track));
    return;
  }
  // alphaTab's profile filters the staff types enabled by the importer.
  // Enable both before the first render copies the model to the worker.
  const hasSeparateScore = track.staves.some(staff => !staff.isStringed && staff.showStandardNotation);
  for (const staff of track.staves) {
    if (!hasTab(staff)) continue;
    staff.showTablature = true;
    if (!hasSeparateScore) {
      staff.showStandardNotation = true;
      staff.standardNotationLineCount = 5;
    }
  }
}
function setTrack(track, previousMode) {
  const strings = track?.staves.find(hasTab);
  const generated = generatedTabs.get(track);
  const index = track?.index ?? -1;
  if(index>=0) band.lastTrack=index;
  el('track').value=String(index);
  el('all-parts').setAttribute('aria-pressed',!track);
  for (const [i,card] of Array.from(el('parts').children).entries()) {
    card.querySelector('.choose-part').setAttribute('aria-pressed',i===index);
  }
  const elements = api.settings.notation.elements;
  // The toolbar already describes the generated tuning. Keep it off the original score.
  if (generated) elements.set(alphaTab.NotationElement.GuitarTuning, false);
  else elements.delete(alphaTab.NotationElement.GuitarTuning);
  el('notation').hidden = !!track && !strings;
  el('tab-mode').hidden = !track;
  el('notation-note').textContent = !track || track.isPercussion ? '' :
    strings ? generated || '' : '没有可用弦位，仅显示原谱';
  if(strings&&band.missing?.has(index))el('notation-note').textContent+='　'+band.missing.get(index)+' 个音无可用品位，请对照五线谱';
  const capo=visuals.select(track);
  if(capo)el('notation-note').textContent+='　Capo '+capo+' · 和弦名称为按法';
  if(band.capo!==capo){band.capo=capo;updateChordDisplay();}
  const tab = strings?.tuning.length === 6 ? '六线谱' : strings?.tuning.length===4 ? '四线谱' : '指板谱';
  el('tab-mode').textContent = tab;
  el('both-mode').title = '同时显示五线谱和'+tab;
  const {Default, Score, Tab} = alphaTab.StaveProfile;
  if (!track) setNotation(previousMode===1 ? 1 : Score);
  else setNotation(!strings ? Default : previousMode || (midiStrings(track) ? alphaTab.StaveProfile.ScoreTab : generated ? Score : Tab));
}
function chooseTrack(index) {
  const track=api.score.tracks[index];
  setTrack(track);
  api.renderTracks(track ? [track] : api.score.tracks);
}
function renderArrangement(score) {
  const index = Number(el('track').value);
  const previous = api.score ? api.settings.display.staveProfile : band.initialView;
  if (!score) score=parseScore(band.bytes);
  if (band.levels.some(level=>level!==2)) arrange(score,band.levels,api.settings);
  const warnings=transposeScore(score,band.shift,options.maxFret,band.setups);
  hideNativeLabels(score);
  band.missing=warnings;
  const missing=[...warnings].map(([i,n])=>(score.tracks[i].name || '声部 '+(i+1))+' '+n+' 个音');
  el('shift-note').hidden=!missing.length;
  el('shift-note').textContent=missing.length ? missing.join('、')+' 无可用品位，五线谱和播放保留。' : '';
  score.tracks.forEach(prepareStaves);
  separateChannels(score.tracks);
  if (api.score) {
    band.resume ??= {tick:api.tickPosition,play:api.playerState===1};
    api.pause();
  }
  setTrack(score.tracks[index],previous);
  api.renderScore(score,[index]);
}
function changeLevels(levels) {
  const old = band.levels;
  band.levels=levels;
  try {
    renderArrangement();
    writePref(band.key,levels);
  } catch {
    band.levels=old;
    message('该谱暂时无法应用这组难度，已保留之前的版本。');
  }
  for (const [i,input] of Array.from(el('parts').querySelectorAll('.difficulty')).entries()) {
    input.value=band.levels[i];
    input.oninput();
  }
}
// Keep the manual mixer intact. Live assignments only affect local playback.
function autoMuted(i) {
  return !band.replaying?.has(i) && band.mutePlayers && band.performers.has(i) && !band.monitor.has(i) && !band.mix[i];
}
function setPerformers(peers,mute=true) {
  if(!api?.score || !band) return;
  const next=new Map();
  for(const {track,name} of peers) {
    if(!api.score.tracks[track]) continue;
    next.set(track,next.has(track)?next.get(track)+'、'+name:name);
  }
  const changed=[...new Set([...band.performers.keys(),...next.keys()])]
    .filter(i=>band.mutePlayers!==mute || band.performers.get(i)!==next.get(i));
  band.mutePlayers=mute;
  if(!changed.length) return;
  for(const i of changed) if(!next.has(i)) band.monitor.delete(i);
  band.performers=next;
  applyMix(changed);
  syncMix();
}
function syncMix() {
  const solos=band.mix.filter(state=>state==='solo').length;
  const mutes=band.mix.filter(state=>state==='mute').length;
  for (const [i,card] of Array.from(el('parts').children).entries()) {
    const state=autoMuted(i)?'mute':band.mix[i];
    const badge=card.querySelector('.performer');
    badge.hidden=!band.performers.has(i);
    badge.textContent=badge.hidden?'':'演奏 · '+band.performers.get(i)+(band.replaying?.has(i)?'　录音回放':autoMuted(i)?'　伴奏静音':'');
    badge.title=badge.textContent;
    card.dataset.mix=state || (solos ? 'suppressed' : 'on');
    for (const control of card.querySelectorAll('.mix-key')) {
      control.setAttribute('aria-pressed',state===control.dataset.mode);
    }
  }
  const automatic=[...band.performers.keys()].filter(autoMuted).length;
  el('mix-status').textContent=[solos && solos+' 轨独奏',mutes && mutes+' 轨手动静音',automatic && automatic+' 轨自动静音'].filter(Boolean).join(' · ');
  el('clear-mix').hidden=!(solos || mutes || band.monitor.size);
}
function applyMix(indices) {
  for (const i of indices) {
    const tracks=[api.score.tracks[i]];
    api.changeTrackVolume(tracks,band.volumes[i]/100);
    api.changeTrackMute(tracks,band.punch===i || band.mix[i]==='mute' || autoMuted(i) || !!band.replaying?.has(i));
    api.changeTrackSolo(tracks,band.mix[i]==='solo');
  }
}
function mixKey(i,mode,name) {
  const key=document.createElement('button');
  key.className='mix-key '+mode;
  key.dataset.mode=mode;
  key.textContent=mode==='mute'?'M':'S';
  key.title=name+' · '+(mode==='mute'?'Mute 静音':'Solo 独奏');
  key.setAttribute('aria-label',key.title);
  key.onclick=()=>{
    if(mode==='mute' && !band.replaying?.has(i) && band.mutePlayers && band.performers.has(i)) {
      const muted=autoMuted(i) || band.mix[i]==='mute';
      if(muted) band.monitor.add(i);
      else band.monitor.delete(i);
      band.mix[i]='';
    } else band.mix[i]=band.mix[i]===mode ? '' : mode;
    applyMix([i]);
    syncMix();
  };
  return key;
}
function refreshTones(){
  for(const [i,select] of [...el('parts').querySelectorAll('.track-tone select')].entries()){
    select.value=band.tones[i];
    select.disabled=!band.midiReady||!!band.resume;
    select.closest('label').classList.toggle('custom',band.tones[i]>=0);
  }
}
function changeTones(next,resetLevels=false){
  if(rehearsal.linked||rehearsal.punch.active){
    refreshTones();
    message('请在合练或录制结束后切换伴奏音色。');
    return;
  }
  if(!band.midiReady||band.resume){refreshTones();return;}
  const previous=band.tones;
  band.tones=next;
  cancelPrecount();
  if(resetLevels){
    changeLevels(band.levels.map(()=>band.initial));
    if(band.levels.some(level=>level!==band.initial))band.tones=previous;
  }else{
    const resume={tick:api.tickPosition,play:api.playerState===1,range:api.playbackRange,loop:api.isLooping};
    try{
      band.resume=resume;
      api.pause();
      api.loadMidiForScore();
    }catch{
      band.tones=previous;band.resume=null;
      if(resume.play)api.play();
      message('无法加载该音色，已恢复之前的设置。');
    }
  }
  refreshTones();
  writePref('tones:'+current.id,band.tones);
}
function toneControl(track,i,name,sharedDrums){
  const row=document.createElement('label'),select=document.createElement('select');
  row.className='track-tone';
  select.setAttribute('aria-label',name+'伴奏音色');
  select.title=sharedDrums?'鼓轨共用同一鼓组':'仅改变合成伴奏，不改变谱面或录音';
  select.add(new Option('跟随原谱 · '+originalTone(track),'-1'));
  for(const [title,choices] of toneChoices(track)){
    const group=document.createElement('optgroup');group.label=title;
    for(const [p,label] of choices)group.append(new Option(label,p));
    select.append(group);
  }
  select.onchange=()=>{
    const value=Number(select.value);
    const next=band.tones.map((p,j)=>j===i||sharedDrums&&api.score.tracks[j].isPercussion?value:p);
    changeTones(next);
  };
  row.append(textSpan(sharedDrums?'共用':'音色'),select);
  return row;
}
function buildParts(score, names) {
  const multi = names.length>1,sharedDrums=score.tracks.filter(t=>t.isPercussion).length>1;
  el('export-band').hidden=false;
  el('all-parts').hidden=!multi;
  el('band-title').textContent=multi ? '乐队编排 · '+names.length+' 轨' : '轨道设置';
  showTracks(!compact.matches && multi);
  el('analysis-toggle').setAttribute('aria-expanded','false');
  el('parts').replaceChildren();
  for (const [i,track] of score.tracks.entries()) {
    const name=names[i], kind=role(track);
    const icon=({'鼓':'drum','贝斯':'audio-lines','键盘':'piano','其他':'music-2'})[kind] || 'guitar';
    const card=document.createElement('div');
    card.className='part';
    const header=document.createElement('div');
    header.className='part-top';
    const choose=button(icon,'查看'+name,()=>chooseTrack(i));
    choose.className='choose-part';
    choose.append(textSpan(name));
    card.dataset.role=kind;
    header.append(choose,mixKey(i,'mute',name),mixKey(i,'solo',name));
    const fader=document.createElement('label');
    fader.className='track-fader';
    const volume=document.createElement('input'),value=document.createElement('output');
    Object.assign(volume,{type:'range',min:0,max:150,step:1,value:band.volumes[i]});
    volume.setAttribute('aria-label',name+'伴奏音量');
    function displayVolume() {
      value.textContent=volume.value+'%';
      volume.setAttribute('aria-valuetext',value.textContent);
      volume.style.setProperty('--fill',volume.value/1.5+'%');
    }
    volume.oninput=()=>{
      band.volumes[i]=Number(volume.value);
      displayVolume();
      if(api?.score) api.changeTrackVolume([api.score.tracks[i]],band.volumes[i]/100);
    };
    volume.onchange=()=>writePref('volumes:'+current.id,band.volumes);
    displayVolume();
    fader.append(textSpan('音量'),volume,value);
    const slider=document.createElement('input');
    slider.className='difficulty';
    slider.type='range';
    slider.min=0;
    slider.max=2;
    slider.step=1;
    slider.value=band.levels[i];
    slider.setAttribute('aria-label',name+'难度');
    const scale=document.createElement('div');
    scale.className='scale';
    scale.append(...grades.map((grade,index)=>{
      const option=document.createElement('button');
      option.textContent=grade;
      option.setAttribute('aria-label',name+' · '+grade);
      option.onclick=()=>{
        if(Number(slider.value)===index) return;
        slider.value=index;
        slider.oninput();
        slider.onchange();
      };
      return option;
    }));
    scale.lastChild.title='标准档保留原谱';
    slider.oninput=()=>{
      slider.setAttribute('aria-valuetext',grades[slider.value]);
      slider.style.setProperty('--fill',slider.value*50+'%');
      for (const mark of scale.children) {
        const selected=mark.textContent===grades[slider.value];
        mark.classList.toggle('grade',selected);
        mark.setAttribute('aria-pressed',selected);
      }
    };
    slider.oninput();
    slider.onchange=()=>changeLevels(band.levels.with(i,Number(slider.value)));
    const badge=document.createElement('small');
    badge.className='performer';
    const difficulty=document.createElement('div');
    difficulty.className='level-control';
    difficulty.append(textSpan('难度'),slider,scale);
    card.append(header,badge,toneControl(track,i,name,track.isPercussion&&sharedDrums),fader,difficulty);
    el('parts').append(card);
  }
  refreshTones();
  syncMix();
  lucide.createIcons();
}
el('clear-mix').onclick=()=>{
  band.monitor.clear();
  band.mix.fill('');
  applyMix(band.mix.keys());
  syncMix();
};
el('reset-parts').onclick=()=>{
  if(band.resume||!band.midiReady||rehearsal.linked||rehearsal.punch.active){
    message('请在加载、合练或录制结束后恢复默认设置。');return;
  }
  for(const input of el('parts').querySelectorAll('.track-fader input')) {
    input.value=100;
    input.oninput();
  }
  writePref('volumes:'+current.id,band.volumes);
  el('clear-mix').onclick();
  const resetLevels=band.levels.some(level=>level!==band.initial);
  if(band.tones.some(p=>p>=0))changeTones(band.tones.map(()=>-1),resetLevels);
  else if(resetLevels)changeLevels(band.levels.map(()=>band.initial));
};
// Keep the same mixer nodes and playback state when changing layout.
const compact=matchMedia('(max-width: 1050px)');
function showTracks(open) {
  el('band').hidden=!open;
  el('parts').hidden=!open;
  el('fold').setAttribute('aria-expanded',open);
  if (open && compact.matches) {
    togglePanel('annotation',false);
    togglePanel('practice',false);
    togglePanel('zoom',false);
  }
}
function layoutTracks() {
  if (compact.matches) el('controls').querySelector('.deck').after(el('band'));
  else el('reader').prepend(el('band'));
  if (band) {
    showTracks(!compact.matches && band.levels.length>1);
    el('analysis-toggle').setAttribute('aria-expanded','false');
  }
}
compact.addEventListener('change',layoutTracks);
layoutTracks();
el('fold').onclick=()=>showTracks(el('band').hidden);
el('analysis-toggle').onclick=()=>{
  const toggle=el('analysis-toggle');
  toggle.setAttribute('aria-expanded',toggle.getAttribute('aria-expanded')!=='true');
};
function focusScore(active) {
  el('reader').classList.toggle('focused',active);
  el('focus').setAttribute('aria-pressed',active);
  el('focus').title=active?'退出专注看谱 (Esc)':'专注看谱';
  if (active) {
    togglePanel('annotation',false);
    togglePanel('practice',false);
    togglePanel('zoom',false);
  }
}
el('focus').onclick=()=>focusScore(!el('reader').classList.contains('focused'));
document.addEventListener('keydown',event=>{
  if (event.key==='Escape' && !document.querySelector('dialog[open]')) focusScore(false);
});
el('all-parts').onclick=()=>chooseTrack(el('track').value==='-1'?0:-1);

function populatePreferences(values,enabled=true) {
  el('ai-keys').checked=enabled;
  el('tuning').value=values.tuning;
  el('max-fret').value=values.maxFret;
}
el('settings').onclick=el('reader-settings').onclick=()=>{
  populatePreferences(options,aiKeys);
  el('preferences').showModal();
};
el('close-pref').onclick=()=>el('preferences').close();
el('reset-tab').onclick=()=>populatePreferences(defaults);
el('tab-form').onsubmit=event=>{
  event.preventDefault();
  const previous=options;
  options={tuning:el('tuning').value,maxFret:el('max-fret').valueAsNumber};
  el('preferences').close();
  if (aiKeys!==el('ai-keys').checked) {
    aiKeys=el('ai-keys').checked;
    writePref('aiKeys',aiKeys);
    if (band && !band.review) analyseKeys();
  }
  const tabChanged=previous.tuning!==options.tuning || previous.maxFret!==options.maxFret;
  if (api && tabChanged && (band.shift || Object.keys(band.setups).length || api.score.tracks.some(t=>generatedTabs.has(t)))) renderArrangement();
  message('设置已保存。');
  writePref('tab',options);
};
function jumpToBar(index,offset=0) {
  const range=api.playbackRange;
  const bar=api.tickCache?.masterBars.find(b=>b.masterBar.index===index &&
    (!range || (b.start+offset>=range.startTick && b.start+offset<range.endTick)));
  if (!bar) return message(range?'此处在当前播放区间外，请先取消循环或选区。':'此小节不在播放顺序中。');
  api.tickPosition=bar.start+offset;
  displayKey(index,offset);
}
function showProgression(legend) {
  const {timeline,palette,unknown,inferred}=band.overlay;
  const list=document.createElement('div');
  list.className='chord-run';
  list.setAttribute('role','group');
  list.setAttribute('aria-label','按演奏顺序跳转和弦');
  legend.replaceChildren(unknown?'调性未确定，显示名称':band.overlay.mixed?'简化走向（原谱＋推测）':inferred?'简化走向（推测）':'简化走向',list);
  const runs=progression(timeline,band.keys);
  const byBar=timeline.map(()=>[]);
  for (const run of runs) {
    const button=document.createElement('button');
    button.textContent=run.name;
    button.title='跳到第 '+(run.first+1)+' 小节 · '+run.name;
    button.setAttribute('aria-label',button.title);
    button.style.setProperty('--hue',palette.get(run.name));
    button.onclick=()=>jumpToBar(run.first,run.start);
    list.append(button);
    for (let i=run.first;i<=run.last;i++) byBar[i].push({button,
      start:i===run.first?run.start:0,end:i===run.last?run.end:timeline[i].duration});
  }
  band.runByBar=byBar;
  highlightChord();
}
function highlightChord() {
  if (!band.runByBar) return;
  const offset=band.barOffset??0;
  const active=band.runByBar[band.barIndex]?.find(item=>item.start<=offset && offset<item.end)?.button;
  if (active===band.activeChord) return;
  band.activeChord?.removeAttribute('aria-current');
  band.activeChord=active;
  if (!active) return;
  active.setAttribute('aria-current','true');
  const list=active.parentElement;
  const x=active.getBoundingClientRect().left-list.getBoundingClientRect().left;
  if (x<0 || x+active.offsetWidth>list.clientWidth) list.scrollLeft+=x-list.clientWidth/3;
}
function updateChordDisplay() {
  if (!band?.layer) return;
  const {keys,labels,colors}=annotations;
  const legend=el('chord-legend');
  el('now-key').hidden=!keys;
  el('key-route').hidden=!keys || band.keys.length<2;
  el('harmony-info').hidden=!keys && !labels;
  legend.hidden=!labels;
  el('analysis-toggle').hidden=!keys || (!labels && band.keys.length<2);
  legend.classList.toggle('plain',!colors);
  band.runByBar=band.activeChord=null;
  band.layer.hidden=!keys && !labels && !colors;
  if (!band.layer.hidden) {
    band.overlay=annotationMap(band.chords,band.keys,band.shift,{...annotations,capo:band.capo});
    if (labels && annotations.simple && band.overlay.palette.size) showProgression(legend);
    else if (labels) showLegend(legend,band.overlay,{...annotations,capo:band.capo});
    else legend.replaceChildren();
    paintChords(band.layer,api.boundsLookup,band.overlay,annotations);
  } else {
    legend.replaceChildren();
    band.layer.replaceChildren();
  }
  updateScrollOffset();
}
function clockTime(time) {
  const seconds=Math.max(0,Math.floor(time/1000));
  return Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
}
function analyseKeys(score) {
  const owner=band;
  if(owner.review)return;
  owner.cancelKeys?.();
  owner.keys=owner.analysis.sections;
  owner.keyMode='rules';
  if (!aiKeys || !owner.analysis.measures || (owner.analysis.written && owner.keys.length===1 &&
      owner.analysis.measures.length<8)) return renderKeys();
  if (owner.enhanced) {
    owner.keys=owner.enhanced;
    owner.keyMode='ai';
    return renderKeys();
  }

  let worker,timer;
  const cancel=()=>{
    clearTimeout(timer);
    worker?.terminate();
    owner.cancelKeys=null;
  };
  const finish=predictions=>{
    if (owner!==band || owner.cancelKeys!==cancel) return;
    cancel();
    if (predictions?.length===owner.analysis.measures.length) {
      owner.enhanced=refineKeys(owner.analysis,predictions);
      owner.keys=owner.enhanced;
      owner.keyMode='ai';
    } else owner.keyMode='fallback';
    renderKeys();
  };
  owner.cancelKeys=cancel;
  try {
    // Always encode the original score, even if enabled mid-practice.
    const features=keyFeatures(score ?? parseScore(owner.bytes),owner.keys);
    if (!features) { cancel(); return renderKeys(); }
    worker=new Worker(new URL('/key-worker.js',location.href),{type:'module'});
    worker.onmessage=e=>finish(e.data.predictions);
    worker.onerror=worker.onmessageerror=()=>finish();
    timer=setTimeout(()=>finish(),Math.max(20000,features.chroma.length*4));
    worker.postMessage(features,[features.chroma.buffer,features.bass.buffer,features.attacks.buffer]);
    owner.keyMode='pending';
    renderKeys();
  } catch { finish(); }
}
function revealActiveKey() {
  const list=el('key-points');
  const button=list.querySelector('[aria-current=true]');
  if (!button || !list.clientWidth) return;
  const x=button.getBoundingClientRect().left-list.getBoundingClientRect().left;
  if (x<0 || x+button.offsetWidth>list.clientWidth) list.scrollLeft+=x;
}
new ResizeObserver(revealActiveKey).observe(el('key-points'));
function displayKey(index,offset=0) {
  const same=band.barIndex===index;
  band.barIndex=index;
  if(!same)community.displayBar(index+1);
  band.barOffset=offset;
  band.structure?.update(index,offset);
  highlightChord();
  if (same) return;
  el('bar-number').textContent='第 '+(index+1)+' 小节';
  const section=band.keys.findLast(key=>key.start<=index);
  if (band.activeKey===section) return;
  band.activeKey=section;
  el('current-key').textContent=keyName(section,band.shift);
  const source=el('key-source');
  const state={rules:'推测',pending:'分析中…',ai:'AI 推测',fallback:'推测'};
  source.textContent=band.review?'精校':section.fifths===null ? '' : section.inferred ? state[band.keyMode] : '谱面';
  source.dataset.mode=band.keyMode;
  source.title=!section.inferred ? '' : ({
    pending:'正在识别调性，结果可能变化',
    ai:'自动识别结果仅供参考',
    fallback:'已根据谱面估算调性',rules:'根据音符和和弦进行推测'
  })[band.keyMode];
  el('original-tonality').hidden=!band.shift || section.fifths===null;
  el('original-tonality').textContent='原调 '+keyName(section);
  for (const [i,button] of Array.from(el('key-points').children).entries()) {
    button.setAttribute('aria-current',band.keys[i]===section);
  }
  revealActiveKey();
}
function renderKeys() {
  const index=band.barIndex ?? 0;
  band.activeKey=null;
  band.barIndex=null;
  const points=el('key-points');
  points.replaceChildren();
  el('key-route').hidden=!annotations.keys || band.keys.length<2;
  if (band.keys.length>1) for (const key of band.keys) {
    const jump=document.createElement('button');
    const name=keyName(key,band.shift);
    jump.textContent=(key.start+1)+' · '+name;
    if (key.inferred) jump.append(textSpan('（推测）'));
    jump.title='跳到第 '+(key.start+1)+' 小节 · '+name+(key.inferred?'（推测）':'');
    jump.setAttribute('aria-label',jump.title);
    jump.onclick=()=>jumpToBar(key.start);
    points.append(jump);
  }
  displayKey(index,band.barOffset);
  updateChordDisplay();
}
function displayProgress(position) {
  const seek=el('seek');
  if (band.seeking) return;
  if (Number.isFinite(position.currentTick) && api.tickCache) {
    const {index,offset}=playingPosition(api.tickCache.masterBars,position.currentTick);
    band.layout.follow(index,false,position.currentTick);
    visuals.sync(index,offset);
    displayKey(index,offset);
  }
  const end=position.endTime || 0;
  seek.disabled=end<=0;
  seek.max=Math.max(1,end);
  seek.value=position.currentTime || 0;
  const elapsed=clockTime(seek.valueAsNumber), duration=clockTime(end);
  if (el('elapsed').textContent!==elapsed) el('elapsed').textContent=elapsed;
  if (el('duration').textContent!==duration) el('duration').textContent=duration;
  seek.setAttribute('aria-valuetext',elapsed+' / '+duration);
  seek.style.setProperty('--progress',100*seek.valueAsNumber/seek.max+'%');
}
el('seek').oninput=event=>{
  band.seeking=true;
  const seek=event.target;
  el('elapsed').textContent=clockTime(seek.valueAsNumber);
  seek.style.setProperty('--progress',100*seek.valueAsNumber/seek.max+'%');
};
el('seek').onchange=event=>{
  band.seeking=false;
  api.timePosition=event.target.valueAsNumber;
};
el('seek').onpointercancel=el('seek').onpointerup=()=>{band.seeking=false;};
el('seek').onkeydown=event=>{
  const step={ArrowLeft:-1,ArrowRight:1,ArrowUp:1,ArrowDown:-1}[event.key];
  if (!step) return;
  event.preventDefault();
  api.timePosition=Math.max(0,Math.min(Number(event.target.max),api.timePosition+step*1000));
};
function displayPlayback(playing) {
  el('play-label').textContent=playing?'暂停':'播放';
  el('play').classList.toggle('playing',playing);
}
const annotationFields={'key-labels':'keys','chord-labels':'labels','chord-toggle':'colors','simple-chords':'simple'};
function syncAnnotationTools() {
  for (const [id,key] of Object.entries(annotationFields)) el(id).checked=annotations[key];
  for (const button of el('chord-format').children) {
    button.setAttribute('aria-pressed',button.dataset.format===annotations.format);
  }
  const examples={name:'C → Am → F → G',roman:'I → vi → IV → V',number:'1 → 6m → 4 → 5'};
  el('annotation-hint').textContent=annotations.simple
    ? '省略挂留、延伸音和转位，合并相邻同和弦。仅影响显示。'
    : 'C 大调示例　'+examples[annotations.format]+(annotations.format==='name'?'':'　随转调更新，小调以主音为 1。');
  el('annotation-tools').classList.toggle('active',annotations.simple || annotations.colors || annotations.format!=='name');
}
function saveAnnotations() {
  syncAnnotationTools();
  writePref('annotations',annotations);
  updateChordDisplay();
}
for (const [id,key] of Object.entries(annotationFields)) el(id).onchange=()=>{
  annotations[key]=el(id).checked;
  saveAnnotations();
};
for (const button of el('chord-format').children) button.onclick=()=>{
  annotations.format=button.dataset.format;
  saveAnnotations();
};
function togglePanel(name,open) {
  if (open){
    if(compact.matches)showTracks(false);
    for(const other of ['practice','annotation','zoom'])if(other!==name)togglePanel(other,false);
  }
  el(name+'-options').hidden=!open;
  el(name+'-tools').setAttribute('aria-expanded',open);
}
el('zoom-tools').onclick=()=>togglePanel('zoom',el('zoom-options').hidden);
el('annotation-tools').onclick=()=>{
  togglePanel('annotation',el('annotation-options').hidden);
};
syncAnnotationTools();
const signed=n=>n>0?'+'+n:String(n);
for (let n=-12;n<=12;n++) el('shift').add(new Option(n ? signed(n)+' 半音' : '原调',String(n)));

function refreshTools() {
  const amount=band.shift;
  el('lower').disabled=amount<=-12;
  el('raise').disabled=amount>=12;
  el('original-key').disabled=!amount;
  el('shift').value=String(amount);
  const caption=[amount ? signed(amount)+' 半音' : '',el('loop').checked?'循环':''].filter(Boolean);
  const toggle=el('practice-tools');
  toggle.classList.toggle('active',!!caption.length || el('count-in').checked);
  toggle.querySelector('span').textContent=caption.join(' · ') || '变调 / 循环';
}
function shiftBy(amount) {
  if (amount===band.shift || Math.abs(amount)>12) return;
  const previous=band.shift;
  band.shift=amount;
  try {
    renderArrangement();
  } catch (error) {
    band.shift=previous;
    message(error instanceof RangeError ? error.message : '此谱暂时无法变调。');
  }
  renderKeys();
  refreshTools();
}
el('practice-tools').onclick=()=>{
  togglePanel('practice',el('practice-options').hidden);
};
el('lower').onclick=()=>shiftBy(band.shift-1);
el('raise').onclick=()=>shiftBy(band.shift+1);
el('original-key').onclick=()=>shiftBy(0);
el('shift').onchange=()=>shiftBy(Number(el('shift').value));
el('count-in').onchange=()=>{
  cancelPrecount();api.countInVolume=0;
  refreshTools();
};
function applyLoop(exact=null) {
  band.picker?.cancel();
  let range=null;
  if(el('loop').checked&&exact){
    range={startTick:exact.startTick,endTick:exact.endTick};
  }else if (el('loop').checked) {
    const bars=api.tickCache?.masterBars ?? [];
    const from=Number(el('loop-from').value)-1, to=Number(el('loop-to').value)-1;
    const start=bars.findIndex(b=>b.masterBar.index===from);
    const last=to===api.score.masterBars.length-1 ? bars.at(-1) : bars.find((b,i)=>i>=start && b.masterBar.index===to);
    if (start<0 || !last) {
      el('loop').checked=false;
      message('此区间没有可播放的小节，请重新选择。');
    } else range={startTick:bars[start].start,endTick:last.end};
  }
  // Keep a click on the score from silently clearing the selected measures.
  api.settings.player.resetPlaybackRangeOnClick=!range;
  api.settings.player.enablePlaybackRangeSelection=!rehearsal.linked;
  band.exactLoop=exact?range:null;
  el('loop').toggleAttribute('data-exact',!!band.exactLoop);
  // alphaTab seeks to range.startTick on assignment. A whole-song loop must
  // keep a musician's chosen starting position, including inside a repeat.
  const tick=api.tickPosition;
  api.isLooping=!!range;
  api.playbackRange=range;
  if(!exact&&range&&+el('loop-from').value===1&&+el('loop-to').value===api.score.masterBars.length&&
     tick>range.startTick&&tick<range.endTick)api.tickPosition=tick;
  refreshTools();
  band.structure?.syncLoop(true);
  return range;
}
new ResizeObserver(()=>band?.structure?.reveal()).observe(el('section-strip'));
function seekSection(start) {
  if (!api.tickCache?.masterBars.length) return message('曲谱正在加载，请稍候。');
  if (api.playbackRange && !el('loop').checked) api.playbackRange=null;
  jumpToBar(start);
  if (band.barIndex!==start) return;
  revealMeasure(start);
}
function revealMeasure(start){
  band.layout.follow(start,true);
  const target=api.boundsLookup?.staffSystems?.find(s=>s.bars.some(b=>b.index===start));
  if (target) {
    const y=el('paper').getBoundingClientRect().top+target.visualBounds.y-el('paper').scrollTop;
    const top=el('controls').offsetHeight+24;
    if (y<top || y>window.innerHeight-150) window.scrollBy(0,y-top);
  }
}
function sectionLoop(start,end) {
  if (!api.tickCache?.masterBars.length) return message('曲谱正在加载，请稍候。');
  el('loop-from').value=start===null?1:start+1;
  el('loop-to').value=start===null?el('loop-to').max:end;
  el('loop').checked=start!==null;
  applyLoop();
}
el('loop').onchange=()=>applyLoop();
for (const id of ['loop-from','loop-to']) el(id).onchange=()=>{
  const field=el(id);
  field.value=Math.min(Number(field.max),Math.max(1,Math.round(Number(field.value)||1)));
  if (Number(el('loop-from').value)>Number(el('loop-to').value)) {
    el(id==='loop-from'?'loop-to':'loop-from').value=field.value;
  }
  if (el('loop').checked) applyLoop();
};
function analyseOriginal(score){
  const chords=scoreEngine.chordMap(score);
  const melody=melodyAnalysis(score,chords);
  return {chords,melody,analysis:prepareKeys(score,chords,melody)};
}
function loadAnalysis(score,review){
  const ctx=band.context;
  const official=!review&&ctx.official?.sections;
  const isDefault=!!official||!!review&&review===ctx.official?.extra;
  const result=scoreAnalysis(score,review,analyseOriginal);
  band.cancelKeys?.();
  band.structure?.dispose();
  band.review=review;
  band.chords=result.chords;
  band.analysis=result.analysis;
  const structureId='sections:'+JSON.stringify(band.context.ref??band.context.scope)+':'+band.context.sha256;
  band.structure=scoreEngine.mountSections(score,band.chords,{
    fixed:result.structure,melody:result.melody,official,
    stored:review||official?null:readPref(structureId,null),
    seek:seekSection,loop:sectionLoop
  });
  const banner=el('review-banner');
  el('review-revert').hidden=!band.previewEdition;
  banner.hidden=!review&&!official&&!band.context.offlineReview;
  banner.querySelector('span').textContent=isDefault?(official?'已应用官方精校 · 歌曲段落':'已应用官方精校 · 全谱'):band.context.offlineReview?'已打开本地原谱。云精校暂不可用，当前修改不会同步。':review?'已自动应用精校 · '+(band.context.guestCopy?'本机记录':band.context.scope):'';
  el('review-open').classList.toggle('locked',!!review);
  el('review-open').querySelector('span').textContent=review?'编辑精校':'精校';
  el('review-open').title=review?'继续校对或导出精校':'校对整首谱的调性、和弦和段落';
  if(review){
    band.keys=result.keys;
    band.keyMode='reviewed';
    renderKeys();
  }else analyseKeys(score);
}
// All non-PDF entry points, including room joins, pass through prepareFile.
let scoreEngine,alphaReady;
function loadAlpha(){
  if(window.alphaTab)return Promise.resolve();
  return alphaReady??=new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    script.src='/alpha/dist/alphaTab.min.js';
    script.onload=()=>window.alphaTab?resolve():script.onerror();
    script.onerror=()=>{
      script.remove();
      alphaReady=null;
      reject(new Error('alphaTab unavailable'));
    };
    document.head.append(script);
  });
}
async function prepareFile(bytes,file,fromRoom=false){
  if(!scoreEngine){
    try{
      const [engine]=await Promise.all([import('./score-engine.js'),loadAlpha()]);
      scoreEngine=engine;
    }catch{
      throw new EditionError('读谱组件加载失败，请检查网络后重新打开曲谱。');
    }
  }
  const score=parseScore(bytes,file.ext);
  const sha256=await fileKey(file.blob,bytes);
  let ref,scope,extra,digest=null,editable=false,guestCopy=false;
  const catalogId=!fromRoom&&!file.band&&file.catalog?(file.catalogId||file.songId||file.id):null;
  // Optional during rolling upgrades. An unavailable default must never block reading.
  const pendingOfficial=catalogId?hubRequest('official',{id:catalogId,sha256},undefined,4000)
    .then(result=>officialData(result,sha256,score.masterBars)).catch(()=>null):null;
  if(fromRoom){
    scope='排练室';
    extra=file.roomExtra;
  }else{
    await initialCommunity;
    const account=community.account();
    if(file.band){scope='乐队';ref={sha256,band:file.band,id:file.songId};}
    else if(account){scope='个人云';ref={sha256,account};}
    else scope='本机访客';
    if(ref){
      const local=!!ref.account&&file.id?.startsWith('local:')&&!file.cloud&&!file.catalog&&!file.asset;
      try{
        ({extra,editable,digest}=await hubRequest('extra',ref,undefined,local?4000:undefined));
        if(local&&extra)extra=validateExtra(extra,sha256,score.masterBars);
      }catch(err){
        if(!local)throw new EditionError('暂时无法读取精校，请重试。');
        // Keep the account reference to prevent a personal-copy write over the unread revision.
        return {score,review:null,context:{sha256,scope:'本地原谱',ref,editable:false,offlineReview:true}};
      }
      // Do not automatically publish browser-only notes to a signed-in account.
      if(!extra&&ref.account){
        extra=await localExtra(sha256).catch(()=>null);
        guestCopy=!!extra;
      }
    }else{
      editable=true;
      extra=await localExtra(sha256).catch(()=>{editable=false;return null;});
    }
  }
  const official=await pendingOfficial;
  const review=extra?validateExtra(extra,sha256,score.masterBars):official?.extra??null;
  return {score,review,context:{sha256,scope,ref,editable,guestCopy,digest,official,catalogId}};
}
async function saveExtra(ctx,extra,publication){
  if(!ctx.editable)throw Error('当前曲谱只读。');
  if(ctx.ref){
    const result=await hubRequest('extra-save',{...ctx.ref,extra,title:ctx.title,publication});
    if(ctx.owner===band&&ctx.ref.account&&band.context.ref?.account===ctx.ref.account)band.context.digest=result.digest;
    if(ctx.ref.account&&ctx.ref.account===owner)await reloadPersonal();
  }
  else await localExtra(ctx.sha256,extra);
  if(ctx.ref?.band)community.refresh().catch(()=>{});
}
el('review-inspect').onclick=()=>el('review-open').click();
el('review-revert').onclick=()=>{
  if(!band?.previewEdition)return;
  const previous=band.previewEdition.previous;
  band.previewEdition=null;
  loadAnalysis(parseScore(band.bytes,band.originalExt),previous);
};
reviewEditor({
  editions,
  async setOfficial(ctx,mode,source=ctx.draft){
    const {owner:reader,catalogId:id,sha256,account,bars,official}=ctx;
    if(reader!==band||!ctx.staff||!community.staff()||community.account()!==account||rehearsal.active)
      throw Error('请用管理员账号重新打开在线曲谱');
    const payload={id,account,sha256,revision:official.revision,mode,count:bars.length};
    if(mode==='full')payload.extra=validateExtra({...source,sha256},sha256,bars);
    if(mode==='sections')payload.sections=source.sections.map(({start,name})=>({start,name}));
    const result=await hubRequest('official-save',payload);
    if(reader!==band||community.account()!==account)return;
    const next=officialData(result,sha256,bars);
    const prior=reader.previewEdition?reader.previewEdition.previous:reader.review;
    const personal=prior&&prior!==reader.context.official?.extra?prior:null;
    reader.context.official=next;
    reader.previewEdition=null;
    loadAnalysis(parseScore(reader.bytes,reader.originalExt),personal??next.extra??null);
    message((mode==='remove'?'已撤销官方精校':mode==='sections'?'已设置官方段落':'已设置全谱官方精校')+
      (personal?'。你仍在使用个人精校。':''));
  },
  apply(ctx,extra,author){
    if(ctx.owner!==band||rehearsal.active)throw Error('请退出排练室后再应用社区精校。');
    const clean=validateExtra(extra,ctx.sha256,ctx.bars);
    band.previewEdition??={previous:band.review};
    loadAnalysis(api.score,clean);
    el('review-banner').querySelector('span').textContent='已应用 '+author+' 的精校 · 仅本次';
  },
  start(){
    if(!band || !api?.score)return;
    if(band.keyMode==='pending')return message('调性还在分析中，请稍后再校对。');
    const bars=api.score.masterBars;
    const raw={ext:band.originalExt,keys:band.keys,timeline:band.chords.timeline,...band.structure.snapshot()};
    try{
      return {owner:band,bars,index:band.barIndex??0,draft:validateReview(raw,bars),
        ...band.context,title:el('title').textContent||current.title,personalCopy:!band.context.ref?.account&&community.account(),
        account:owner,track:+el('track').value,original:()=>parseScore(band.bytes,band.originalExt),
        community:!rehearsal.active,preview:!!band.previewEdition,
        staff:!rehearsal.active&&!!band.context.official&&!!band.context.ref?.account&&community.staff(),
        officialActive:!band.previewEdition&&(band.review?band.review===band.context.official?.extra:!!band.context.official?.sections),
        fixed:!!band.review,canReset:!!band.review&&band.review!==band.context.official?.extra&&!band.previewEdition&&band.context.editable};
    }catch{message('当前曲谱包含无法保存的标注，请检查小节和段落。');}
  },
  async commit(ctx,exportOnly,personalCopy,publication){
    if(ctx.owner!==band)throw Error('曲谱已切换，请重新打开');
    if(publication&&(!ctx.ref?.account||owner!==ctx.ref.account))throw Error('请在个人曲谱中发布精校');
    const extra=validateExtra({...ctx.draft,sha256:ctx.sha256},ctx.sha256,ctx.bars);
    if(exportOnly){
      saveFile(new Blob([JSON.stringify(extra)],{type:'application/json'}),current.title+'.bandable.json');
      return;
    }
    if(personalCopy){
      if(!ctx.personalCopy||community.account()!==ctx.personalCopy)throw Error('账号已变化，请重新打开曲谱。');
      await saveExtra({...ctx,editable:true,ref:{account:ctx.personalCopy,sha256:ctx.sha256}},extra);
      message('已保存到个人云，当前共享曲谱保持不变。');return;
    }
    await saveExtra(ctx,extra,publication);
    if(ctx.owner!==band)return;
    band.previewEdition=null;
    band.context.guestCopy=false;
    loadAnalysis(api.score,extra);
    el('review-banner').querySelector('span').textContent='已保存并应用精校 · '+ctx.scope;
    message('已保存到'+ctx.scope+'，下次打开原谱时自动应用。');
  },
  async reset(ctx){
    if(ctx.owner!==band || !ctx.canReset)return;
    if(ctx.guestCopy)await localExtra(ctx.sha256,null);
    else await saveExtra(ctx,null);
    if(ctx.owner!==band)return;
    band.context.guestCopy=false;
    loadAnalysis(parseScore(band.bytes,band.originalExt),ctx.official?.extra??null);
    message('已删除'+(ctx.guestCopy?'本机记录':ctx.scope)+'的精校，已恢复默认标注。');
  }
});

function mountScore(score,bytes,config,review,context) {
  const initial = 2;
  const key = 'levels:'+current.id;
  const stored = config?.levels??readPref(key,[]);
  band={bytes,context,originalExt:current.ext,midi:current.ext==='mid'||current.ext==='midi',key,initial,performers:new Map(),monitor:new Set(),mix:score.tracks.map(()=>''),levels:score.tracks.map((_,i)=>Array.isArray(stored)&&[0,1,2].includes(stored[i]) ? stored[i] : initial)};
  const remembered=config?.setups??readPref('instrument:'+current.id,{});
  band.setups={};
  for(const t of score.tracks)if(!t.isPercussion&&validSetup(remembered?.[t.index]))band.setups[t.index]=remembered[t.index];
  band.tones=readTones(score.tracks,readPref('tones:'+current.id,[]));
  const volumes=config?.volumes??readPref('volumes:'+current.id,[]);
  band.volumes=score.tracks.map((_,i)=>Number.isInteger(volumes[i]) && volumes[i]>=0 && volumes[i]<=150?volumes[i]:100);
  band.shift=Number.isInteger(config?.shift)&&Math.abs(config.shift)<=12?config.shift:0;
  band.mix=band.mix.map((_,i)=>['mute','solo'].includes(config?.mix?.[i])?config.mix[i]:'');
  band.native=new Set(score.tracks.filter(t=>t.staves.some(hasTab)).map(t=>t.index));
  el('loop-from').value=1;
  el('loop-from').max=el('loop-to').max=el('loop-to').value=score.masterBars.length;
  el('loop').checked=el('count-in').checked=false;
  el('loop').removeAttribute('data-exact');
  togglePanel('practice',false);
  togglePanel('annotation',false);
  togglePanel('zoom',false);
  refreshTools();
  const first=score.masterBars[0];
  const meta=el('song-meta');
  const {midi}=band;
  meta.title=midi?'已整理节奏和休止符。消音、闷音、断奏、分手与指法为推测结果。下载原谱可保留原始演奏。':'';
  meta.textContent=[midi&&'MIDI 自动制谱',score.tempo && score.tempo+' BPM',first.timeSignatureNumerator+'/'+first.timeSignatureDenominator,
    score.masterBars.length+' 小节'].filter(Boolean).join('  ·  ');
  // Keep the original GP bytes stable for existing score fingerprints.
  const original=library.find(s=>s.ext==='gp' && s.id===(current.songId??current.id));
  const artist=original?.author || score.artist || current.author;
  if (artist) meta.prepend(textSpan(artist+'  ·  '));
  const names=score.tracks.map((t,i)=>t.name || '声部 '+(i+1));
  const choices=names.map((name,i)=>new Option(name,i));
  if (names.length>1) choices.push(new Option('乐队总谱',-1));
  el('track').replaceChildren(...choices);
  if(choices.some(o=>o.value===config?.track)) el('track').value=config.track;
  buildParts(score, names);
  const host=document.createElement('div');
  loadAnalysis(score,review);
  band.layer=document.createElement('div');
  band.layer.id='chord-layer';
  band.layer.setAttribute('aria-hidden','true');
  el('paper').replaceChildren(host,band.layer);
  const instance = new alphaTab.AlphaTabApi(host,{
    core:{fontDirectory:'/alpha/dist/font/',scriptFile:new URL('/alpha/dist/alphaTab.min.js',location.href).href},
    display:{systemPaddingBottom:43,lastSystemPaddingBottom:45,lastSystemFillThreshold:.5},
    player:{enablePlayer:true,soundFont:'/alpha/dist/soundfont/sonivox.sf2',enableCursor:true,enableUserInteraction:true}
  });
  api=instance;
  band.layout=scoreLayout(api,readPref,writePref);
  updateScrollOffset();
  const elements=instance.settings.notation.elements;
  elements.set(alphaTab.NotationElement.EffectChordNames,false);
  elements.set(alphaTab.NotationElement.ChordDiagrams,false);
  if (score.title && current.id.startsWith('local:')) el('title').textContent=score.title;
  elements.set(alphaTab.NotationElement.ScoreTitle,false);
  elements.set(alphaTab.NotationElement.ScoreArtist,false);
  updateChordDisplay();
  // alphaTab normalizes both drag directions to a beat-accurate range before beatMouseUp.
  band.picker=loopPicker(instance,acceptSelection,()=>band.midiReady&&!rehearsal.linked&&!rehearsal.punch.active);
  let beforeDrag;
  instance.beatMouseDown.on(()=>{beforeDrag=instance.playbackRange;});
  instance.beatMouseUp.on(()=>{
    if(api!==instance||!band.midiReady||rehearsal.linked||rehearsal.punch.active)return;
    const range=instance.playbackRange;
    if(!range||range.endTick<=range.startTick||
      (range.startTick===beforeDrag?.startTick&&range.endTick===beforeDrag.endTick))return;
    acceptSelection(range);
  });
  function acceptSelection(range){
    const bars=instance.tickCache.masterBars;
    const from=playingPosition(bars,range.startTick).index,to=playingPosition(bars,range.endTick-1).index;
    el('loop-from').value=Math.min(from,to)+1;
    el('loop-to').value=Math.max(from,to)+1;
    el('loop').checked=true;
    cancelPrecount();
    applyLoop(range);
  }
  let pendingMark=current.startMark,scrollMark=null;
  instance.postRenderFinished.on(()=>{
    if(api!==instance)return;
    band.picker.cancel();
    band.layout.arrange();
    if(api===instance&&scrollMark!==null){revealMeasure(scrollMark);scrollMark=null;}
    if (api===instance && !band.layer.hidden) paintChords(band.layer,instance.boundsLookup,band.overlay,annotations);
  });
  el('play').disabled=true;
  displayPlayback(false);
  displayProgress({});
  band.initialView=[1,2,3].includes(config?.view)?config.view:null;
  el('speed').value=[...el('speed').options].some(o=>o.value===config?.speed)?config.speed:'1';
  el('click').checked=false;
  instance.playerReady.on(()=>{ if(api===instance) el('play').disabled=false; });
  instance.midiLoad.on(file=>{
    if(api!==instance)return;
    if(band.midi)scoreEngine.applyMidiPerformance(instance.score,file,alphaTab.midi.MidiEventType,band.levels);
    applyTones(file,band.tones);
  });
  instance.midiLoaded.on(position=>{
    if (api!==instance) return;
    applyMix(band.mix.keys());
    displayProgress(position);
    const resume = band.resume;
    band.resume=null;band.midiReady=true;
    marks.sync();
    refreshTones();
    if (!resume) {
      instance.playbackSpeed=Number(el('speed').value);
      if(config?.loop && Array.isArray(config.loop)){
        const [from,to]=config.loop;
        if(Number.isInteger(from)&&Number.isInteger(to)&&from>=1&&from<=to&&to<=score.masterBars.length){
          el('loop-from').value=from;el('loop-to').value=to;el('loop').checked=true;applyLoop();
        }
      }
      syncMix();
      if(pendingMark){
        const mark=pendingMark;pendingMark=null;
        if(!instance.boundsLookup?.staffSystems?.length)scrollMark=mark.bar-1;
        seekMarker(mark);
      }
      return;
    }
    instance.playbackSpeed=Number(el('speed').value);
    instance.metronomeVolume=el('click').checked ? .8 : 0;
    let range=null;
    if('range' in resume){
      instance.isLooping=resume.loop;
      instance.playbackRange=range=resume.range;
    }else if(el('loop').checked)range=applyLoop(band.exactLoop);
    if (!range || (resume.tick>=range.startTick && resume.tick<range.endTick)) instance.tickPosition=resume.tick;
    if (resume.play) {
      // Automatic continuation after re-rendering is not a new count-in.
      const countIn=instance.countInVolume;
      if (countIn) instance.countInVolume=0;
      instance.play();
      if (countIn) instance.countInVolume=countIn;
    }
  });
  instance.playerPositionChanged.on(e=>{if(api===instance) displayProgress(e);});
  instance.playerStateChanged.on(e=>{ if(api===instance) displayPlayback(e.state===1); });
  instance.error.on(()=>{ if(api===instance) message('谱面或播放资源加载失败，请尝试重新打开。'); });
  renderArrangement(score);
}
function parseScore(bytes,ext) {
  const score=scoreEngine.loadOriginal(bytes,alphaTab,ext);
  if (!score.tracks.length || !score.masterBars.length) throw new Error('曲谱中没有可播放的声部');
  return score;
}
let libraryScroll=0;
async function show(song,fromRoom=false,prepared=null,sourceBytes=null,preview=null,versions=null) {
  if(preview&&rehearsal.active)throw Error('请先退出排练室，再单独查看管理曲谱。');
  if(song.startMark&&rehearsal.active)return message('请先退出排练室，再打开个人标签。');
  if(rehearsal.active && !fromRoom) return rehearsal.select(song);
  if(!fromRoom&&!el('library').hidden)libraryScroll=window.scrollY;
  closeReader();
  const token=session;
  message('正在打开曲谱…');
  try {
    const file = await getFile(song);
    if (token!==session) return;
    const pdf=file.ext==='pdf';
    const bytes = sourceBytes??new Uint8Array(await file.blob.arrayBuffer());
    if (token!==session) return;
    let score,review,context;
    if (pdf) {
      if (new TextDecoder().decode(bytes.slice(0,5))!=='%PDF-') throw new Error();
    } else {
      ({score,review,context}=prepared??await prepareFile(bytes,file,fromRoom));
      if(token!==session)return;
      if(fromRoom)context={sha256:context.sha256,scope:'排练室',editable:false};
      if (!file.instrument) file.instrument=score.tracks[0].name || (score.tracks[0].staves[0].tuning.length===6?'吉他':'器乐');
    }
    if(score)rateScore(file,score);
    el('source-rank').replaceChildren(difficultyBadge(file),textSpan('轨道可独立简化'));
    const space=file.band?await community.load(file).catch(()=>null):null;
    if(token!==session)return;
    if(preview){
      if(!preview.enter())return;
      setReaderReturn(preview.restore);
    }else if(versions)setReaderReturn(null,versions);
    current=file;
    syncReaderFavorite();
    if(file.catalog&&!fromRoom&&!preview)hubRequest('score-open',{id:file.catalogId||file.songId||file.id}).catch(()=>{});
    el('title').textContent=file.title;
    el('song-meta').textContent='';
    el('controls').hidden=pdf;
    el('band').hidden=pdf;
    el('library').hidden=true;
    el('reader').hidden=false;
    window.scrollTo(0,0);
    if (pdf) {
      el('export-band').hidden=true;
      const frame=document.createElement('iframe');
      frame.title=file.title;
      pdfUrl=URL.createObjectURL(new Blob([bytes],{type:'application/pdf'}));
      frame.src=pdfUrl;
      el('paper').replaceChildren(frame);
    } else {
      mountScore(score,bytes,space?.config,review,context);
      community.mount(space,fromRoom);
      rehearsal.punch.bind(api);
    }
    message('');
    el('save').hidden=false;
    if(!fromRoom&&!preview){
      try{await remember(file);}
      catch{if(token===session)message('已打开，浏览器未能保存最近记录。');}
    }
  } catch (err) {
    if (token!==session) return;
    closeReader();
    if(preview){
      if(err instanceof EditionError||scoreEngine?.isImportError(err))throw err;
      throw Error(err.status===404?'曲谱暂不可用，请刷新曲谱管理列表。':'无法打开曲谱，请检查网络或原谱文件。');
    }
    const reason=err instanceof EditionError||scoreEngine?.isImportError(err)?err.message:
      song.blob?'曲谱无法解析，请检查文件格式和内容。':'曲谱加载失败，请检查网络或重新选择乐谱。';
    if(versions)return versions(reason);
    message(reason);
  }
}
// Blobs are immutable. Reuse the verified content hash only for the same object.
const fingerprints=new WeakMap();
async function fileKey(file,bytes) {
  if(!file)return fingerprint(bytes);
  if(fingerprints.has(file))return fingerprints.get(file);
  const hash=await fingerprint(bytes??new Uint8Array(await file.arrayBuffer()));
  fingerprints.set(file,hash);
  return hash;
}
let fileSelection=0;
async function openFile(file,startMark=null) {
  if (!file) return;
  const ext = file.name.split('.').pop().toLowerCase();
  if (!formats.includes(ext)) return message('支持 Guitar Pro（含 .gtp）、MIDI、MusicXML、MXL 和 PDF。MuseScore 谱请先导出为 MusicXML。');
  if((ext==='mid'||ext==='midi')&&file.size>12*1048576)return message('单份 MIDI 最大 12 MiB。');
  const selection=++fileSelection,token=session;
  const bytes=new Uint8Array(await file.arrayBuffer());
  const id='local:'+await fileKey(file,bytes);
  if(token!==session||selection!==fileSelection)return;
  await show({id,ext,startMark,filename:file.name,title:file.name.replace(/\.[^.]+$/,''),instrument:ext==='pdf'?'文档':'',blob:file},false,null,bytes);
}
el('pick').onchange=event=>{
  const file=event.target.files[0];
  event.target.value='';
  openFile(file).catch(()=>message('读取失败，请确认文件仍然可用。'));
};
el('open').onclick=()=>el('pick').click();
el('online').onclick=()=>selectLibrary(false);
el('mine').onclick=()=>selectLibrary(true);
el('query').oninput=updateFilter;
document.addEventListener('keydown',e=>{
  if(e.key!=='/' || e.ctrlKey || e.altKey || e.metaKey || el('library').hidden ||
    document.querySelector('dialog[open]') || e.target.closest('input,select,textarea,[contenteditable]')) return;
  const field=!el('community').hidden?el('board-query'):el('library-content').hidden?el('space-search'):el(!el('hot').hidden?'list-query':'query');
  if(!field.getClientRects().length)return;
  e.preventDefault();
  field.focus();
  field.select();
});
el('back').onclick=el('reader-back').onclick=()=>{
  cancelPrecount();
  if(rehearsal.active)return rehearsal.browse();
  const restore=returnToCatalog||returnToVersions;
  closeReader();window.scrollTo(0,libraryScroll);
  restore?.();
};
new IntersectionObserver(([item])=>{el('reader-back').hidden=item.isIntersecting;})
  .observe(document.querySelector('header'));
el('save').onclick=()=>{
  if(!current)return;
  el('download-song').textContent=current.title;
  el('download-original').querySelector('small').textContent=current.ext.toUpperCase()+' · 原始文件，不做任何改动';
  el('export-band').hidden=!band;
  el('download-levels').textContent=band?band.levels.map((level,i)=>(api.score?.tracks[i]?.name||'轨道 '+(i+1))+' · '+grades[level]).join(' / '):'';
  el('download-note').textContent=band?(band.midi?'原谱保留 MIDI 演奏数据。GP 另含吉他、贝斯参考指法。':'')+'当前难度以 GP 格式保存整理后的所有轨道，包含变调，不含试听音色、混音、录音或精校标注。':'PDF 仅支持下载原谱。';
  if(wallet.paid(current))el('download-note').textContent+=' 每次下载需 10 拨片。';
  el('download-box').showModal();
};
el('download-original').onclick=()=>{
  el('download-box').close();
  download(current,el('download-original'));
};
el('export-band').onclick=async()=>{
  if(!band)return;
  el('download-box').close();
  try {
    // Rebuild from the source so display-only TAB and mute settings stay local.
    const score=parseScore(band.bytes);
    arrange(score,band.levels,new alphaTab.Settings());
    if (transposeScore(score,band.shift,options.maxFret,band.setups).size) {
      message('部分音符没有可导出的弦位，请缩小变调幅度或还原后导出。');
      return;
    }
    for(const track of score.tracks)if(midiStrings(track))assignFrets(track);
    const bytes=new alphaTab.exporter.Gp7Exporter().export(score);
    const check=alphaTab.importer.ScoreLoader.loadScoreFromBytes(bytes);
    if(check.tracks.length!==score.tracks.length||check.masterBars.length!==score.masterBars.length)throw Error('导出不完整');
    const suffix=band.shift ? signed(band.shift)+'半音' : '';
    if(!await wallet.save(current,'arrangement',new Blob([bytes],{type:'application/octet-stream'}),current.title+'-'+(new Set(band.levels).size===1?grades[band.levels[0]]:'分轨难度')+suffix+'.gp'))return;
    message('已导出当前难度组合，包含全部声部。');
  } catch { message('这份曲谱无法导出当前难度，仍可下载原谱。'); }
};
let precount=null;
function cancelPrecount(started=false){
  if(!precount)return false;
  const {timer,stop}=precount;
  precount=null;clearTimeout(timer);stop?.(started);
  el('play').classList.remove('counting');
  displayPlayback(false);
  return true;
}
async function soloPrecount(){
  const player=api,job=precount={};
  el('play-label').textContent='取消';
  el('play').classList.add('counting');
  try{
    player.player.output.activate();
    const ctx=player.player.output.context;
    await ctx?.resume();
    if(precount!==job||api!==player)return;
    const plan=countPlan(player,player.tickPosition,+el('speed').value);
    const wait=plan.step*plan.beats+90;
    job.stop=drums(ctx,wait,plan);
    job.timer=setTimeout(()=>{
      if(job!==precount||player!==api)return;
      cancelPrecount(true);
      player.play();
    },wait);
  }catch{
    if(precount===job){cancelPrecount();message('预备拍启动失败，请检查音频设备。');}
  }
}
el('reader').addEventListener('pointerdown',e=>{
  if(precount&&!e.target.closest('#play'))cancelPrecount();
},true);
el('reader').addEventListener('change',()=>cancelPrecount(),true);
el('play').onclick=()=>{
  if(rehearsal.punch.active)return rehearsal.punch.stop();
  if(rehearsal.linked) return rehearsal.toggle();
  if(cancelPrecount())return;
  startFollowing();
  if(api.playerState!==1&&el('count-in').checked)return soloPrecount();
  api.playPause();
};
el('stop').onclick=()=>{cancelPrecount();rehearsal.punch.stop();api.stop();};
el('speed').onchange=()=>api.playbackSpeed=Number(el('speed').value);
el('click').onchange=()=>api.metronomeVolume=el('click').checked ? .8 : 0;
el('track').onchange=()=>chooseTrack(Number(el('track').value));
el('notation').onclick=event=>{
  const button = event.target.closest('button[data-mode]');
  if (!button || button.getAttribute('aria-pressed')==='true') return;
  setNotation(Number(button.dataset.mode));
  api.render();
};
el('credits').onclick=()=>el('about').showModal();
const community=createCommunity({
  redraw:render,featured:()=>featured,
  setFeatured(rows){
    featured=rows;
    render();
    songs.syncPins();
  },
  setRoomsEnabled:(enabled,staffOnly)=>rehearsal.setEnabled(enabled,staffOnly),
  setListPicks(rows){
    if(JSON.stringify(listPicks)===JSON.stringify(rows))return;
    listPicks=rows;render();
  },
  inRoom:()=>rehearsal.active,
  previewCatalog:(item,preview)=>show(item,false,null,null,preview),
  signOutReader(){rehearsal.leave();closeReader();},
  openTake:(...args)=>rehearsal.punch.open(...args),selectLibrary,savedCount:()=>collectedIds().size,syncAccount,refreshCatalog,
  songs,saveFile,library,loadChoices,searchChoices,personal,collections,show,getFile,fileKey,message,jump:jumpToBar,get band(){return band;},
  catalog:()=>uniqueSongs([...cloud,...library]),
  openRoom:group=>rehearsal.openGroup(group),following:()=>rehearsal.linked,
  config:()=>({track:el('track').value,speed:el('speed').value,shift:band.shift,levels:band.levels,
    setups:band.setups,volumes:band.volumes,mix:band.mix,view:api.settings.display.staveProfile,
    loop:el('loop').checked?[+el('loop-from').value,+el('loop-to').value]:null})
});
const musicianKey=()=>community.account()?'musician:'+community.account():'musician:guest';
const rehearsal=createRehearsal({
  get api(){return api;},get current(){return current;},get band(){return band;},
  account:community.account,playlists:collections.groups,teamGroups:community.groups,teamRef:community.ref,restoreClips:community.restoreClips,saveFile,syncMix,applyMix,
  loadChoices,searchChoices,personal,choices:()=>uniqueSongs([...library,...cloud,current].filter(s=>s&&!s.unavailable&&s.ext!=='pdf')),
  show,getFile,prepareFile,closeReader,shiftBy,applyLoop,refreshTools,startFollowing,message,setPerformers,cancelPrecount,
  nickname:()=>community.nickname()||readPref(musicianKey(),''),
  roomPass:()=>community.handles()?hubRequest('room-pass',{account:community.account()}):Promise.reject(Error('暂时无法进入排练室，请稍后再试')),
  remember:name=>writePref(musicianKey(),name)
});
render();
onReconnect(()=>Promise.all([community.refresh(),refreshCatalog()]));
const initialCommunity=community.refresh().catch(()=>{el('hot').hidden=true;});
refreshCatalog();
syncLibrary().catch(()=>message('浏览器存储不可用，仍可打开和下载曲谱。'));

watchScores({
  request:hubRequest,ready:initialCommunity,busy:()=>rehearsal.active,version:()=>session,
  notify:message,open:item=>{
    highlightedWork=item.work?.id;
    return show(item,false,null,null,null,item.work?notice=>songs.returnToVersion(item,notice):null);
  }
});
