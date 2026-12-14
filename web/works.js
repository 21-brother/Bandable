import {difficultyBadge} from './difficulty.js';
export function node(tag,text,style){
  const n=document.createElement(tag);
  if(text!=null)n.textContent=text;
  if(style)n.className=style;
  return n;
}
export function action(text,fn,style){
  const b=node('button',text,style);
  b.type='button';b.onclick=fn;
  return b;
}
export const mbTypes={mbid:'work',recordingMbid:'recording',artistMbid:'artist'};
export const mbPattern=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
export function external(text,path){
  const a=node('a',text);
  a.href='https://musicbrainz.org/'+path;
  a.target='_blank';a.rel='noopener noreferrer';
  return a;
}
export function songPages({request,show,download,select,canSelect,collect,report}){
  const box=document.getElementById('work-view'),content=document.getElementById('work-content');
  let generation=0;
  box.onclose=()=>{if(!box.open){generation++;content.replaceChildren();}};
  const limit=16;
  async function draw(song,artist=false,offset=0,back){
    const w=song.work,seq=++generation;
    document.getElementById('work-caption').textContent=artist?'艺人曲库':'歌曲资料';
    const hero=node('div',null,'work-hero'),list=node('div',null,'work-list');
    if(back)hero.append(action('‹ 返回'+(artist?'歌曲':'艺人曲库'),back,'work-return'));
    hero.append(node('h3',artist?w.artist:w.title));
    if(!artist){
      hero.append(action(w.artist+'  ›',()=>draw(song,true,0,()=>draw(song,false,offset,back)),'work-artist'));
      const facts=node('div',null,'work-facts');
      for(const [k,title] of Object.entries({album:'专辑',year:'发行年份',genre:'风格',composer:'作曲',lyricist:'作词',arranger:'原曲编曲',tonic:'原调',bpm:'原曲 BPM'})){
        if(!w[k])continue;
        const cell=node('div');cell.append(node('small',title),node('b',w[k]));facts.append(cell);
      }
      if(facts.children.length)hero.append(facts);
    }
    const links=node('div',null,'work-links');
    for(const [k,text] of Object.entries({mbid:'作品',recordingMbid:'录音',artistMbid:'艺人'})){
      if((!artist||k==='artistMbid')&&mbPattern.test(w[k]))links.append(external('MusicBrainz · '+text+' ↗',mbTypes[k]+'/'+w[k]));
    }
    if(links.children.length)hero.append(links);
    const title=node('h4','正在读取…');
    content.replaceChildren(hero,title,list);
    if(!box.open)box.showModal();
    box.scrollTop=0;
    try{
      const query=artist?{groupWorks:true,artistId:w.artistId}:{workId:w.id};
      const {items,total}=await request('catalog',{...query,limit,offset});
      if(!box.open||seq!==generation)return;
      title.textContent=artist?'已收录 · '+total+' 首歌曲':'选择曲谱 · '+total+' 个版本';
      if(!total)list.append(node('p','暂无上架曲谱'));
      for(const [index,item] of items.entries()){
        const entry=node('div',null,'work-entry');
        const main=node('div');
        if(artist){
          main.append(node('b',item.work.title),node('small',[item.work.album,item.work.year].filter(Boolean).join(' · ')));
          entry.append(main,action(item.work.versions+' 版  ›',()=>draw(item,false,0,()=>draw(song,true,offset,back))));
        }else{
          const info=node('small',[item.author,item.version,item.arranger&&'改编 '+item.arranger,item.transcriber&&'制谱 '+item.transcriber,item.instrument,item.ext.toUpperCase(),item.tracks&&item.tracks+' 轨',item.bpm&&item.bpm+' BPM'].filter(Boolean).join(' · '));
          main.append(node('b',(total>1?'版本 '+(offset+index+1)+' · ':'')+item.title),info,difficultyBadge(item));
          if(item.tags)main.append(node('small',item.tags));
          const controls=node('div',null,'work-ops');
          if(total>1&&canSelect(w.id))controls.append(action('选到列表',()=>{select(item);box.close();}));
          controls.append(action('收藏',()=>collect(item)),action('反馈',()=>report(item)),action('下载',e=>download(item,e.currentTarget)),action('打开曲谱',()=>{box.close();show(item);},'primary'));
          entry.append(main,controls);
        }
        list.append(entry);
      }
      if(total>limit){
        const nav=node('div',null,'work-ops');
        if(offset)nav.append(action('上一页',()=>draw(song,artist,offset-limit,back)));
        if(offset+limit<total)nav.append(action('下一页',()=>draw(song,artist,offset+limit,back)));
        content.append(nav);
      }
    }catch(e){
      if(seq===generation)title.textContent=e.message||'曲谱查询失败';
    }
  }
  return {open:song=>draw(song)};
}
