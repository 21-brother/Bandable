// Share only a stable public score identifier. Never include the NAS URL, room,
// temporary credentials, account data or a user's personal edition in a link.
const valid=id=>typeof id==='string'&&/^(?:[a-z0-9][a-z0-9_.-]{0,99}|score:[a-f0-9]{36})$/i.test(id);
export function publicId(song){
  if(!song?.catalog||song.unavailable||song.band||song.reviewOnly||song.asset||
    song.state&&song.state!=='live'||song.active===false||song.active===0)return;
  const id=song.catalogId||song.songId||song.id;
  if(valid(id))return id;
}
export function scoreLink(song){
  const id=publicId(song);
  if(id)return (globalThis.location?.origin || 'https://bandable.example.com')+'/#score='+encodeURIComponent(id);
}
export function parseLink(hash){
  if(!hash.startsWith('#score='))return;
  if(hash.length>315)return null;
  try{
    const id=decodeURIComponent(hash.slice(7));
    return valid(id)?id:null;
  }catch{return null;}
}
export async function resolveScore(request,id){
  if(!valid(id))return;
  const result=await request('catalog',{id,limit:1,groupWorks:true});
  const match=result.items?.[0];
  if(match?.id===id&&publicId(match)===id)return match;
}
export function shareScore(song){
  const url=scoreLink(song);
  if(!url)return;
  const box=document.getElementById('score-share'),input=box.querySelector('input');
  const copy=box.querySelector('[data-copy]'),send=box.querySelector('[data-send]');
  const status=box.querySelector('[role=status]');
  const title=[song.title,song.version,song.ext?.toUpperCase()].filter(Boolean).join(' · ');
  box.querySelector('[data-title]').textContent=title;
  input.value=url;
  input.onclick=()=>input.select();
  status.textContent='打开链接即可查看这个公开版本，不包含个人精校和录音。';
  copy.onclick=async()=>{
    try{
      await navigator.clipboard.writeText(url);
      status.textContent='链接已复制，可以发给队友了。';
    }catch{
      input.focus();input.select();input.setSelectionRange(0,url.length);
      status.textContent='已选中链接，请长按或按 Ctrl / ⌘ + C 复制。';
    }
  };
  send.hidden=typeof navigator.share!=='function';
  send.onclick=async()=>{
    try{await navigator.share({title:'乐队有谱 · '+title,url});}
    catch(e){if(e.name!=='AbortError')status.textContent='当前浏览器无法调起分享，请复制链接。';}
  };
  box.showModal();
}
export function watchScores({request,ready,open,notify,busy,version}){
  let revision=0;
  async function follow(){
    const seq=++revision,hash=location.hash,id=parseLink(hash);
    if(id===undefined)return;
    if(!id)return notify('曲谱链接无效，请重新复制完整链接。');
    const before=version();
    const stale=()=>revision!==seq||location.hash!==hash||version()!==before;
    if(busy())return notify('请先退出排练室，再打开分享的曲谱。');
    try{
      const [item]=await Promise.all([resolveScore(request,id),ready]);
      if(stale()||busy())return;
      if(!item)return notify('这份曲谱已下架或不存在，可以在谱库查找其他版本。');
      if(document.getElementById('work-view').open)document.getElementById('work-view').close();
      await open(item);
    }catch{
      if(!stale())notify('未能读取分享的曲谱，请检查连接后刷新重试。');
    }
  }
  window.addEventListener('hashchange',follow);
  follow();
}
