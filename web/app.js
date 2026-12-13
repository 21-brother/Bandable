import {validateExtra,fingerprint,localExtra,scoreAnalysis,validateReview,EditionError} from './edition.js';
import {reviewEditor} from './review.js';
import {onReconnect} from './api.js';
import {createCommunity,hubRequest} from './hub.js';
import {coast} from './coast.js';
import {createCollections} from './collections.js';
import { defaults, generateTab } from './fingering.js';
import {difficultyBadge,rateScore} from './difficulty.js';
import { arrange, grades, role } from './arrangement.js';
import { chordMap, paintChords, showLegend } from './chords.js';
import { annotationMap, hideNativeLabels, progression } from './annotations.js';
import { transposeScore } from './transpose.js';
import { keyName, prepareKeys, refineKeys, playingPosition } from './keys.js';
import { keyFeatures } from './key-features.js';
import { mountSections } from './section-strip.js';
import { melodyAnalysis } from './melody.js';
import { createRehearsal } from './room.js';

const el = id => document.getElementById(id);
el('feature').querySelector('.art').innerHTML=coast;
const library = [
  ['coast','海岸公路','乐队合奏','RiffRoom'],
  ['train','晴空列车','乐队合奏','乐队有谱'],
  ['sunset','日落前奏','木吉他','RiffRoom'],
  ['tide','蓝色潮汐','电吉他','RiffRoom'],
  ['pine','松林小径','木吉他','RiffRoom'],
  ['Canon_in_D','D 大调卡农','钢琴','Johann Pachelbel'],
  ['Fur_Elise_Easy_Piano','致爱丽丝','钢琴','L. van Beethoven'],
  ['Erik_Satie_-_Gymnopedie_No.1','裸体歌舞曲第一号','钢琴','Erik Satie']
].map(([id,title,instrument,author],index) => {
  const original = instrument !== '钢琴';
  const ext = original ? 'gp' : 'mxl';
  return {id,title,instrument,author,index:id==='train'?6:index>1?index-2:index-1,ext,filename:title+'.'+ext,
    source:original ? '乐队有谱原创' : 'MuseTrainer',
    url:original ? '/scores/'+id+'.gp' : 'https://musetrainer.github.io/library/scores/'+id+'.mxl'};
});

let api, pdfUrl, current, noticeTimer, band;
function readPref(key, fallback) {
  try { return JSON.parse(localStorage.getItem('riffroom:'+key)) ?? fallback; }
  catch { return fallback; }
}
function writePref(key, value) {
  try { localStorage.setItem('riffroom:'+key, JSON.stringify(value)); }
  catch { message('浏览器未能保存偏好，本次仍然生效。'); }
}
let options = readPref('tab',defaults);
let aiKeys=readPref('aiKeys',true);
const annotations={keys:true,labels:true,colors:readPref('chord-colors',false),
  format:'name',simple:false,...readPref('annotations',{})};
let mine = false, grouped=false, filter = '全部', saved = [];
const collections=createCollections(render,message);
let session = 0;
const formats = ['gp','gp3','gp4','gp5','gpx','mxl','xml','musicxml','pdf'];
const database = new Promise((resolve,reject) => {
  const request = indexedDB.open('riffroom-library',1);
  request.onupgradeneeded = () => request.result.createObjectStore('scores',{keyPath:'id'});
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
async function store(action) {
  const db = await database;
  return new Promise((resolve,reject) => {
    const tx = db.transaction('scores','readwrite');
    const request = action(tx.objectStore('scores'));
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error);
  });
}
async function syncLibrary() {
  saved = (await store(s => s.getAll())).filter(song=>formats.includes(song.ext)).sort((a,b) => b.time-a.time);
  for(const song of saved){
    const original=library.find(s=>s.ext==='gp' && s.id===song.id);
    if(original)song.author=original.author;
  }
  render();
}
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
function render() {
  el('community-open').setAttribute('aria-pressed',!el('community').hidden);
  el('space-open').setAttribute('aria-pressed',!el('space-box').hidden);
  el('account').setAttribute('aria-pressed',!el('profile').hidden);
  el('online').setAttribute('aria-pressed',!el('library-content').hidden && !mine && !grouped);
  el('playlists').setAttribute('aria-pressed',grouped);
  el('mine').setAttribute('aria-pressed',mine);
  el('feature').hidden = mine || grouped;
  el('heading').textContent = grouped ? '我的歌单' : mine ? '我的曲谱' : '探索曲谱';
  const choices = mine ? ['全部','本地打开','在线下载'] : ['全部','乐队','吉他','钢琴'];
  el('filters').replaceChildren(...choices.map(choice => {
    const item = document.createElement('button');
    item.textContent = choice;
    item.setAttribute('aria-pressed',filter===choice);
    item.onclick = () => { filter=choice; render(); el('filters').children[choices.indexOf(choice)].focus(); };
    return item;
  }));
  const query = el('query').value.toLowerCase().trim();
  const catalog=grouped?[...saved,...library]:mine?saved:library;
  const items = collections.draw(grouped,catalog).filter(song => {
    const group = (mine ? song.source : song.instrument)||'';
    return (filter==='全部' || group.includes(filter)) &&
      [song.title,song.author,song.filename,song.instrument,...collections.tags(song.id).map(t=>'#'+t),group.includes('乐队')?'主音 和弦 节奏吉他 贝斯 bass 鼓':''].join(' ').toLowerCase().includes(query);
  });
  el('item-count').textContent=items.length+' 首';
  el('list').replaceChildren();
  for (const song of items) {
    const row = document.createElement('div');
    row.className = 'row';
    const name = document.createElement('button');
    name.className = 'piece';
    const cover = document.createElement('i');
    cover.className = 'cover c'+(song.index ?? 1);
    cover.setAttribute('aria-hidden','true');
    const label = textSpan(song.title);
    const by = document.createElement('small');
    by.textContent = song.author || song.filename;
    by.prepend(difficultyBadge(song));
    label.append(by);
    const tags=collections.tags(song.id);
    if(tags.length) {
      const line=document.createElement('small');
      line.className='song-tags';
      line.title=tags.join(' · ');
      for(const tag of tags) line.append(textSpan('#'+tag));
      label.append(line);
    }
    name.append(cover,label);
    name.onclick = () => show(song);
    const actions = textSpan('');
    actions.className = 'toolbar';
    if (grouped) {
      const ids=collections.shelf().ids;
      const up=button('chevron-up','上移 '+song.title,()=>collections.move(song.id,-1));
      const down=button('chevron-down','下移 '+song.title,()=>collections.move(song.id,1));
      up.disabled=ids[0]===song.id;
      down.disabled=ids.at(-1)===song.id;
      actions.append(up,down);
    } else if (!mine) {
      const preview = button('play','打开 '+song.title,()=>show(song));
      preview.className = 'listen';
      actions.append(preview);
    }
    const memberships=collections.byId(song.id);
    const organize=button('list-plus','歌单与标签 · '+song.title,()=>collections.edit(song));
    organize.className='organize-song';
    if(memberships.length || tags.length) {
      organize.classList.add('filed');
      if(memberships.length) organize.title='已加入 '+memberships.map(g=>g.name).join('、')+' · 点击整理';
    }
    actions.append(organize);
    actions.append(button('download','下载 '+song.title,b=>download(song,b)));
    if (mine) actions.append(button('trash-2','移除浏览器副本',async()=>{
      const unique=!library.some(item=>item.id===song.id);
      if (!confirm('从“我的曲谱”移除《'+song.title+'》的浏览器副本？'+(unique?'这首歌在歌单中的记录和标签也会移除。':'')+'设备上的原文件会保留。')) return;
      try { await store(s=>s.delete(song.id)); if(unique) collections.forget(song.id); await syncLibrary(); }
      catch { message('移除失败，请检查浏览器存储权限。'); }
    }));
    const format = song.ext.startsWith('gp') ? 'Guitar Pro' : song.ext.toUpperCase();
    const instrument=textSpan(song.instrument || '—');
    const kind=({'乐队合奏':'audio-lines','木吉他':'guitar','电吉他':'guitar','钢琴':'piano','文档':'file-text'})[song.instrument];
    if(kind) {
      const icon=document.createElement('i');
      icon.dataset.lucide=kind;
      instrument.prepend(icon);
    }
    const formatCell=textSpan('');
    formatCell.append(textSpan(format));
    row.append(name,instrument,formatCell,textSpan(song.source),actions);
    el('list').append(row);
  }
  const empty=!items.length;
  el('empty-state').hidden=!empty;
  document.querySelector('.row.legend').hidden=empty;
  if(empty) {
    const newShelf=grouped && !collections.shelf();
    const noSongs=grouped && !collections.shelf()?.ids.length;
    const local=mine && !saved.length;
    el('empty-title').textContent=newShelf?'创建你的第一张歌单':noSongs?'歌单还是空的':local?'还没有保存曲谱':'没有匹配的曲谱';
    el('empty').textContent=newShelf?'按乐队、演出或练习计划整理曲谱。':noSongs?'点击曲目旁的歌单图标，就能将它加入这张歌单。':
      local?'打开本地谱或下载在线谱后，可以在这里再次查看。':'试试其他关键词，或清除筛选条件。';
    const action=el('empty-action');
    action.textContent=newShelf?'新建歌单':noSongs?'浏览在线谱库':local?'打开本地谱':'清除筛选';
    action.onclick=()=>{
      if(newShelf) el('create-list').click();
      else if(noSongs) selectLibrary(false);
      else if(local) el('open').click();
      else {filter='全部';collections.reset();render();}
    };
  }
  community.render();
  lucide.createIcons();
}

async function getFile(song) {
  if (song.blob) return song;
  if(song.asset) return {...song,blob:await hubRequest('file',{id:song.asset})};
  const cache = saved.find(item=>item.id===song.id);
  if (cache) return {...song,blob:cache.blob};
  const response = await fetch(song.url,{signal:AbortSignal.timeout(20000),credentials:'omit',referrerPolicy:'no-referrer'});
  if (!response.ok) throw new Error('无法下载此曲谱，请稍后重试。');
  const blob = await response.blob();
  const header = new Uint8Array(await blob.slice(0,2).arrayBuffer());
  if (library.includes(song) && (header[0]!==80 || header[1]!==75)) throw new Error('谱源返回的文件格式异常。');
  return {...song,blob};
}
async function keep(song) {
  const {url,roomExtra,band:teamId,list,songId,team,reviewed,asset,...copy}=song;
  if(teamId||list||asset||song.id.startsWith('room:'))copy.id='local:'+await fileKey(song.blob);
  await store(s=>s.put({...copy,source:song.id.startsWith('local:')?'本地打开':'在线下载',time:Date.now()}));
  await syncLibrary();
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
    saveFile(file.blob,file.filename);
    try { await keep(file); message('已发起下载，并存入“我的曲谱”。'); }
    catch { message('已发起下载。浏览器存储不可用，未保存副本。'); }
  } catch { message('暂时无法下载，请检查网络或稍后再试。'); }
  finally { control.disabled=false; }
}
function closeReader() {
  el('review-box').close();
  community.reset();
  session++;
  band?.cancelKeys?.();
  band?.structure?.dispose();
  api?.destroy();
  api=null;
  band=null;
  if (pdfUrl) URL.revokeObjectURL(pdfUrl);
  pdfUrl=null;
  current=null;
  el('paper').replaceChildren();
  focusScore(false);
  el('reader').hidden=true;
  el('library').hidden=false;
  message('');
}
function selectLibrary(local,shelfId) {
  if(!rehearsal.active) closeReader();
  el('community').hidden=local!=='community';
  el('space-box').hidden=local!=='space';
  el('profile').hidden=local!=='profile';
  el('library-content').hidden=['space','profile','community'].includes(local);
  if(shelfId)collections.select(shelfId);
  mine=local===true;
  grouped=local==='playlists';
  collections.reset();
  filter='全部';
  el('query').value='';
  render();
  window.scrollTo(0,0);
}
const generatedTabs = new WeakMap();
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
function prepareStaves(track) {
  if (!track.staves.some(hasTab)) {
    if (!track.isPercussion && !band.native.has(track.index)) generatedTabs.set(track, generateTab(track,options,role(track)==='贝斯'));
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
  const tab = strings?.tuning.length === 6 ? '六线谱' : strings?.tuning.length===4 ? '四线谱' : '指板谱';
  el('tab-mode').textContent = tab;
  el('both-mode').title = '同时显示五线谱和'+tab;
  const {Default, Score, Tab} = alphaTab.StaveProfile;
  if (!track) setNotation(previousMode===1 ? 1 : Score);
  else setNotation(!strings ? Default : previousMode || (generated ? Score : Tab));
}
function chooseTrack(index) {
  const track=api.score.tracks[index];
  setTrack(track);
  api.renderTracks(track ? [track] : api.score.tracks);
}
function renderArrangement(score) {
  const index = Number(el('track').value);
  const previous = api.score ? api.settings.display.staveProfile : band.initialView;
  if (!score) score=alphaTab.importer.ScoreLoader.loadScoreFromBytes(band.bytes);
  if (band.levels.some(level=>level!==2)) arrange(score,band.levels,api.settings);
  const warnings=transposeScore(score,band.shift,options.maxFret);
  hideNativeLabels(score);
  const missing=[...warnings].map(([i,n])=>(score.tracks[i].name || '声部 '+(i+1))+' '+n+' 个音');
  el('shift-note').hidden=!missing.length;
  el('shift-note').textContent=missing.length ? missing.join('、')+' 无可用品位，五线谱和播放保留。' : '';
  score.tracks.forEach(prepareStaves);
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
    api.changeTrackMute(tracks,band.mix[i]==='mute' || autoMuted(i) || !!band.replaying?.has(i));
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
function buildParts(score, names) {
  const multi = names.length>1;
  el('export-band').hidden=!multi || !band.originalExt.startsWith('gp');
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
    card.append(header,badge,fader,difficulty);
    el('parts').append(card);
  }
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
  for(const input of el('parts').querySelectorAll('.track-fader input')) {
    input.value=100;
    input.oninput();
  }
  writePref('volumes:'+current.id,band.volumes);
  el('clear-mix').onclick();
  if (band.levels.some(level=>level!==band.initial)) changeLevels(band.levels.map(()=>band.initial));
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
  if (api && tabChanged && (band.shift || api.score.tracks.some(t=>generatedTabs.has(t)))) renderArrangement();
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
  legend.replaceChildren(unknown?'调性未确定，显示名称':inferred?'简化走向（推测）':'简化走向',list);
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
    band.overlay=annotationMap(band.chords,band.keys,band.shift,annotations);
    if (labels && annotations.simple && band.overlay.palette.size) showProgression(legend);
    else if (labels) showLegend(legend,band.overlay,annotations);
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
    const features=keyFeatures(score ?? alphaTab.importer.ScoreLoader.loadScoreFromBytes(owner.bytes),owner.keys);
    if (!features) { cancel(); return renderKeys(); }
    worker=new Worker(new URL('./key-worker.js',import.meta.url),{type:'module'});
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
  community.displayBar(index+1);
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
  const state={rules:'推测',pending:'分析中…',ai:'AI 辅助推测',fallback:'规则推测'};
  source.textContent=band.review?'精校':section.fifths===null ? '' : section.inferred ? state[band.keyMode] : '谱面';
  source.dataset.mode=band.keyMode;
  source.title=!section.inferred ? '' : ({
    pending:'正在本机分析，暂时显示规则推测结果',
    ai:'AugmentedNet 结合音符和和弦进行推测，可能存在误判',
    fallback:'AI 分析未完成，已自动使用乐理规则',rules:'根据音符和和弦进行推测'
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
  if (open && compact.matches) showTracks(false);
  el(name+'-options').hidden=!open;
  el(name+'-tools').setAttribute('aria-expanded',open);
}
el('annotation-tools').onclick=()=>{
  togglePanel('practice',false);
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
  togglePanel('annotation',false);
  togglePanel('practice',el('practice-options').hidden);
};
el('lower').onclick=()=>shiftBy(band.shift-1);
el('raise').onclick=()=>shiftBy(band.shift+1);
el('original-key').onclick=()=>shiftBy(0);
el('shift').onchange=()=>shiftBy(Number(el('shift').value));
el('count-in').onchange=()=>{
  api.countInVolume=el('count-in').checked ? .85 : 0;
  refreshTools();
};
function applyLoop() {
  let range=null;
  if (el('loop').checked) {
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
  api.settings.player.enablePlaybackRangeSelection=!range && !rehearsal.linked;
  api.isLooping=!!range;
  api.playbackRange=range;
  refreshTools();
  band.structure?.syncLoop();
  return range;
}
new ResizeObserver(()=>band?.structure?.reveal()).observe(el('section-strip'));
function seekSection(start) {
  if (!api.tickCache?.masterBars.length) return message('曲谱正在加载，请稍候。');
  if (api.playbackRange && !el('loop').checked) api.playbackRange=null;
  jumpToBar(start);
  if (band.barIndex!==start) return;
  const target=api.boundsLookup?.staffSystems?.find(s=>s.bars.some(b=>b.index===start));
  if (target) {
    const y=el('paper').getBoundingClientRect().top+target.visualBounds.y;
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
el('loop').onchange=applyLoop;
for (const id of ['loop-from','loop-to']) el(id).onchange=()=>{
  const field=el(id);
  field.value=Math.min(Number(field.max),Math.max(1,Math.round(Number(field.value)||1)));
  if (Number(el('loop-from').value)>Number(el('loop-to').value)) {
    el(id==='loop-from'?'loop-to':'loop-from').value=field.value;
  }
  if (el('loop').checked) applyLoop();
};
function analyseOriginal(score){
  const chords=chordMap(score);
  const melody=melodyAnalysis(score,chords);
  return {chords,melody,analysis:prepareKeys(score,chords,melody)};
}
function loadAnalysis(score,review){
  const result=scoreAnalysis(score,review,analyseOriginal);
  band.cancelKeys?.();
  band.structure?.dispose();
  band.review=review;
  band.chords=result.chords;
  band.analysis=result.analysis;
  const structureId='sections:'+JSON.stringify(band.context.ref??band.context.scope)+':'+band.context.sha256;
  band.structure=mountSections(score,band.chords,{
    fixed:result.structure,melody:result.melody,
    stored:review?null:readPref(structureId,null),save:parts=>writePref(structureId,parts),
    seek:seekSection,loop:sectionLoop
  });
  el('edit-sections').hidden=!!review;
  el('review-open').classList.toggle('locked',!!review);
  el('review-open').querySelector('span').textContent=review?'已精校':'精校';
  el('review-open').title=review?'使用精校标注，未执行自动分析。点击继续校对或导出。':'校对整首谱的调性、和弦和段落';
  if(review){
    band.keys=result.keys;
    band.keyMode='reviewed';
    renderKeys();
  }else analyseKeys(score);
}
async function prepareFile(bytes,file,fromRoom=false){
  const score=parseScore(bytes);
  const sha256=await fingerprint(bytes);
  let ref,scope,extra,editable=false;
  if(fromRoom){
    scope='排练室';
    extra=file.roomExtra;
  }else{
    await initialCommunity;
    const account=community.account();
    if(file.band){scope='乐队';ref={sha256,band:file.band,id:file.songId};}
    else if(file.list){scope='公开歌单';ref={sha256,list:file.list,id:file.songId};}
    else if(account){scope='个人账号';ref={sha256,account};}
    else scope='本机访客';
    if(ref){
      try{({extra,editable}=await hubRequest('extra',ref));}
      catch(err){throw new EditionError('精校数据读取失败，请重试。'+err.message);}
    }else{
      editable=true;
      extra=await localExtra(sha256).catch(()=>{editable=false;return null;});
    }
  }
  const review=extra?validateExtra(extra,sha256,score.masterBars):null;
  return {score,review,context:{sha256,scope,ref,editable}};
}
async function saveExtra(ctx,extra){
  if(!ctx.editable)throw Error('当前曲谱只读。');
  if(ctx.ref)await hubRequest('extra-save',{...ctx.ref,extra});
  else await localExtra(ctx.sha256,extra);
  if(ctx.ref?.band)community.refresh().catch(()=>{});
}
reviewEditor({
  start(){
    if(!band || !api?.score)return;
    if(band.keyMode==='pending')return message('调性还在分析中，请稍后再校对。');
    const bars=api.score.masterBars;
    const raw={ext:band.originalExt,keys:band.keys,timeline:band.chords.timeline,...band.structure.snapshot()};
    try{
      return {owner:band,bars,index:band.barIndex??0,draft:validateReview(raw,bars),
        ...band.context,fixed:!!band.review,canReset:!!band.review && band.context.editable};
    }catch{message('当前曲谱包含无法保存的标注，请检查小节和段落。');}
  },
  async commit(ctx,exportOnly){
    if(ctx.owner!==band)return;
    const extra=validateExtra({...ctx.draft,sha256:ctx.sha256},ctx.sha256,ctx.bars);
    if(exportOnly){
      saveFile(new Blob([JSON.stringify(extra)],{type:'application/json'}),current.title+'.riffroom.json');
      return;
    }
    await saveExtra(ctx,extra);
    if(ctx.owner!==band)return;
    loadAnalysis(api.score,extra);
    message('已保存到'+ctx.scope+'。再次打开相同原谱时直接读取精校数据。');
  },
  async reset(ctx){
    if(ctx.owner!==band || !ctx.canReset)return;
    await saveExtra(ctx,null);
    if(ctx.owner!==band)return;
    loadAnalysis(parseScore(band.bytes),null);
    message('已删除'+ctx.scope+'的精校数据，恢复自动分析。');
  }
});

function mountScore(score,bytes,config,review,context) {
  const initial = 2;
  const key = 'levels:'+current.id;
  const stored = config?.levels??readPref(key,[]);
  band={bytes,context,originalExt:current.ext,key,initial,performers:new Map(),monitor:new Set(),mix:score.tracks.map(()=>''),levels:score.tracks.map((_,i)=>grades[stored?.[i]] ? stored[i] : initial)};
  const volumes=config?.volumes??readPref('volumes:'+current.id,[]);
  band.volumes=score.tracks.map((_,i)=>Number.isInteger(volumes[i]) && volumes[i]>=0 && volumes[i]<=150?volumes[i]:100);
  band.shift=Number.isInteger(config?.shift)&&Math.abs(config.shift)<=12?config.shift:0;
  band.mix=band.mix.map((_,i)=>['mute','solo'].includes(config?.mix?.[i])?config.mix[i]:'');
  band.native=new Set(score.tracks.filter(t=>t.staves.some(hasTab)).map(t=>t.index));
  el('loop-from').value=1;
  el('loop-from').max=el('loop-to').max=el('loop-to').value=score.masterBars.length;
  el('loop').checked=el('count-in').checked=false;
  togglePanel('practice',false);
  togglePanel('annotation',false);
  refreshTools();
  const first=score.masterBars[0];
  const meta=el('song-meta');
  meta.textContent=[score.tempo && score.tempo+' BPM',first.timeSignatureNumerator+'/'+first.timeSignatureDenominator,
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
  updateScrollOffset();
  const elements=instance.settings.notation.elements;
  elements.set(alphaTab.NotationElement.EffectChordNames,false);
  elements.set(alphaTab.NotationElement.ChordDiagrams,false);
  if (score.title && current.id.startsWith('local:')) el('title').textContent=score.title;
  elements.set(alphaTab.NotationElement.ScoreTitle,false);
  elements.set(alphaTab.NotationElement.ScoreArtist,false);
  updateChordDisplay();
  instance.postRenderFinished.on(()=>{
    if (api===instance && !band.layer.hidden) paintChords(band.layer,instance.boundsLookup,band.overlay,annotations);
  });
  el('play').disabled=true;
  displayPlayback(false);
  displayProgress({});
  band.initialView=[1,2,3].includes(config?.view)?config.view:null;
  el('speed').value=[...el('speed').options].some(o=>o.value===config?.speed)?config.speed:'1';
  el('click').checked=false;
  instance.playerReady.on(()=>{ if(api===instance) el('play').disabled=false; });
  instance.midiLoaded.on(position=>{
    if (api!==instance) return;
    applyMix(band.mix.keys());
    displayProgress(position);
    const resume = band.resume;
    if (!resume) {
      instance.playbackSpeed=Number(el('speed').value);
      if(config?.loop && Array.isArray(config.loop)){
        const [from,to]=config.loop;
        if(Number.isInteger(from)&&Number.isInteger(to)&&from>=1&&from<=to&&to<=score.masterBars.length){
          el('loop-from').value=from;el('loop-to').value=to;el('loop').checked=true;applyLoop();
        }
      }
      syncMix();
      return;
    }
    band.resume=null;
    instance.playbackSpeed=Number(el('speed').value);
    instance.metronomeVolume=el('click').checked ? .8 : 0;
    const range=el('loop').checked ? applyLoop() : null;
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
function parseScore(bytes) {
  const score=alphaTab.importer.ScoreLoader.loadScoreFromBytes(bytes);
  if (!score.tracks.length || !score.masterBars.length) throw new Error('曲谱中没有可播放的声部');
  return score;
}
async function show(song,fromRoom=false,prepared=null) {
  if(rehearsal.active && !fromRoom) return rehearsal.select(song);
  closeReader();
  const token=session;
  message('正在打开曲谱…');
  try {
    const file = await getFile(song);
    if (token!==session) return;
    const pdf=file.ext==='pdf';
    let bytes = new Uint8Array(await file.blob.arrayBuffer());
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
    current=file;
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
    }
    message('');
    if (file.id.startsWith('local:')) {
      try { await keep(file); }
      catch { if(token===session) message('已打开，浏览器未能保存本地副本。'); }
    }
  } catch (err) {
    if (token!==session) return;
    closeReader();
    if(err instanceof EditionError)return message(err.message);
    message(song.blob?'曲谱无法解析，请检查文件格式和内容。':'曲谱加载失败，请检查网络或重新选择乐谱。');
  }
}
async function fileKey(file) {
  return fingerprint(new Uint8Array(await file.arrayBuffer()));
}
async function openFile(file) {
  if (!file) return;
  const ext = file.name.split('.').pop().toLowerCase();
  if (!formats.includes(ext)) return message('支持 Guitar Pro、MusicXML、MXL和 PDF。MuseScore 谱请先导出为 MusicXML。');
  const id='local:'+await fileKey(file);
  await show({id,ext,filename:file.name,title:file.name.replace(/\.[^.]+$/,''),instrument:ext==='pdf'?'文档':'',blob:file});
}
el('link').onclick=()=>{
  el('invalid').textContent='';
  el('url-box').showModal();
};
el('cancel').onclick=()=>el('url-box').close();
el('url-form').onsubmit=async event=>{
  event.preventDefault();
  try {
    const url=new URL(el('remote-url').value);
    const filename=decodeURIComponent(url.pathname.split('/').pop());
    const ext=filename.split('.').pop().toLowerCase();
    if (url.protocol!=='https:' || !formats.includes(ext) || url.username || url.password) throw new Error();
    const id='remote:'+await fileKey(new Blob([url.href]));
    el('url-box').close();
    el('remote-url').value='';
    await show({url:url.href,id,filename,ext,title:filename.replace(/\.[^.]+$/,''),instrument:ext==='pdf'?'文档':''});
  } catch { el('invalid').textContent='请输入以 Guitar Pro、MusicXML、MXL 或 PDF 文件名结尾的 HTTPS 地址。'; }
};
el('pick').onchange=event=>{
  const file=event.target.files[0];
  event.target.value='';
  openFile(file).catch(()=>message('读取失败，请确认文件仍然可用。'));
};
el('open').onclick=()=>el('pick').click();
el('online').onclick=()=>selectLibrary(false);
el('mine').onclick=()=>selectLibrary(true);
el('playlists').onclick=()=>selectLibrary('playlists');
el('practice').onclick=()=>show(library[0]);
el('get').onclick=()=>download(library[0],el('get'));
el('query').oninput=render;
document.addEventListener('keydown',e=>{
  if(e.key!=='/' || e.ctrlKey || e.altKey || e.metaKey || el('library').hidden ||
    document.querySelector('dialog[open]') || e.target.closest('input,select,textarea,[contenteditable]')) return;
  const field=!el('community').hidden?el('board-query'):el('library-content').hidden?el('space-search'):el('query');
  if(!field.getClientRects().length)return;
  e.preventDefault();
  field.focus();
  field.select();
});
el('back').onclick=()=>rehearsal.active?rehearsal.browse():closeReader();
el('save').onclick=()=>download(current,el('save'));
el('export-band').onclick=()=>{
  try {
    // Rebuild from the source so display-only TAB and mute settings stay local.
    const score=alphaTab.importer.ScoreLoader.loadScoreFromBytes(band.bytes);
    arrange(score,band.levels,new alphaTab.Settings());
    if (transposeScore(score,band.shift,options.maxFret).size) {
      message('部分音符没有可导出的弦位，请缩小变调幅度或还原后导出。');
      return;
    }
    const bytes=new alphaTab.exporter.Gp7Exporter().export(score);
    const suffix=band.shift ? signed(band.shift)+'半音' : '';
    saveFile(new Blob([bytes],{type:'application/octet-stream'}),current.title+'-合练'+suffix+'.gp');
    message('已导出当前难度组合，包含全部声部。');
  } catch { message('这份曲谱无法导出组合，仍可下载原谱。'); }
};
el('play').onclick=()=>{
  if(rehearsal.linked) return rehearsal.toggle();
  startFollowing();
  api.playPause();
};
el('stop').onclick=()=>api.stop();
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
  selectLibrary,savedCount:()=>saved.length,
  library,collections,show,getFile,fileKey,message,jump:jumpToBar,get band(){return band;},
  catalog:()=>[...library,...saved].filter((x,i,a)=>a.findIndex(y=>x.id===y.id)===i),
  openRoom:group=>rehearsal.openGroup(group),following:()=>rehearsal.linked,
  config:()=>({track:el('track').value,speed:el('speed').value,shift:band.shift,levels:band.levels,
    volumes:band.volumes,mix:band.mix,view:api.settings.display.staveProfile,
    loop:el('loop').checked?[+el('loop-from').value,+el('loop-to').value]:null})
});
const musicianKey=()=>community.account()?'musician:'+community.account():'musician:guest';
const rehearsal=createRehearsal({
  get api(){return api;},get current(){return current;},get band(){return band;},
  playlists:collections.groups,teamGroups:community.groups,teamRef:community.ref,restoreClips:community.restoreClips,saveFile,syncMix,applyMix,
  choices:()=>[current,...saved,...library]
    .filter((s,i,all)=>s && s.ext!=='pdf' && all.findIndex(other=>other?.id===s.id)===i),
  show,getFile,prepareFile,closeReader,shiftBy,applyLoop,refreshTools,startFollowing,message,setPerformers,
  nickname:()=>readPref(musicianKey(),'')||community.nickname()||'',
  remember:name=>writePref(musicianKey(),name)
});
render();
onReconnect(community.refresh);
const initialCommunity=community.refresh().catch(()=>{el('hot').hidden=true;});
const preview=library.find(song=>song.id===new URLSearchParams(location.search).get('song'));
if (preview) show(preview);
syncLibrary().catch(()=>message('浏览器存储不可用，仍可打开和下载曲谱。'));
