import {shareScore,publicId} from './score-links.js';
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
export function songPages({request,show,download,collect,isCollected,featureButton,report}){
  const box=document.getElementById('work-view'),content=document.getElementById('work-content');
  let generation=0,editors=null,reload,selected;
  const favorites=new Map(),pins=new Map();
  function syncPins(){
    for(const [item,controls] of pins){
      controls.querySelector('.quick-pin')?.remove();
      const pin=featureButton(item);
      if(pin)controls.prepend(pin);
    }
  }
  function syncFavorites(){
    for(const [id,b] of favorites){
      const liked=!!isCollected(id);
      b.textContent=liked?'已收藏':'收藏';
      b.setAttribute('aria-pressed',liked);
      b.title=liked?'管理此版本的收藏':'收藏此版本';
    }
  }
  const clear=()=>{generation++;reload=null;favorites.clear();pins.clear();content.replaceChildren();};
  box.onclose=()=>{if(!box.open)clear();};
  const limit=16;
  function tags(label,values,kind){
    const row=node('div',null,'work-tags '+kind);
    row.append(node('small',label));
    for(const value of values)row.append(node('span',value));
    if(!values.length)row.append(node('small','未设置'));
    return row;
  }
  async function draw(song,artist=false,offset=0,back,manage=false,notice='',resume=null){
    const seq=++generation,staff=editors;
    if(manage&&!staff)return;
    favorites.clear();pins.clear();
    const scroll=resume?.scroll??(notice?box.scrollTop:0);
    let focusEntry;
    const next=page=>draw(song,artist,page,back,manage);
    reload=text=>draw(song,artist,offset,back,manage,text,text?null:{scroll:box.scrollTop});
    document.getElementById('work-caption').textContent=artist?'艺人曲库':'歌曲资料';
    content.replaceChildren(node('p','正在读取…'));
    if(!box.open)box.showModal();
    let items,total,musicEnabled,warning;
    const privateRows=new Map();
    try{
      const query=artist?{groupWorks:true,artistId:song.work.artistId}:{workId:song.work.id};
      if(manage)query.focusId=song.id;
      else if(!artist)query.chart='favorites';
      const result=await request(manage?'catalog-admin':'catalog',{...query,limit,offset});
      if(!box.open||seq!==generation)return;
      ({items,total,musicEnabled}=result);
      // A new favorite can move a version across the page boundary while it is open.
      if(resume?.id&&total&&!items.some(item=>item.id===resume.id)){
        for(let page=0;page<total;page+=limit){
          if(page===offset)continue;
          const other=await request('catalog',{...query,offset:page,limit});
          if(!box.open||seq!==generation)return;
          if(other.items.some(item=>item.id===resume.id)){
            offset=page;items=other.items;total=other.total;
            if(selected?.id===resume.id)selected.offset=page;
            break;
          }
        }
      }
      if(offset&&offset>=total)return next(Math.max(0,offset-limit));
      if(!total&&!artist&&notice&&staff&&song.id){
        // A title or credit edit may have moved the current edition to another work.
        const found=await request('catalog-admin',{id:song.id,limit:1});
        if(!box.open||seq!==generation)return;
        const fresh=found.items[0];
        if(fresh?.work&&fresh.work.id!==song.work.id&&(manage||fresh.active))
          return draw({...song,work:fresh.work},false,0,back,manage,notice);
      }
      if(!total){
        content.replaceChildren(node('p',[notice,'暂无曲谱'].filter(Boolean).join(' · ')));
        if(back)content.append(action('‹ 返回',back,'work-return'));
        return;
      }
      // Keep staff data separate from objects used for downloads, history and favorites.
      if(manage){
        for(const item of items)privateRows.set(item.id,item);
      }else if(staff&&!artist){
        try{
          const details=await request('catalog-admin',{ids:items.map(item=>item.id),limit});
          if(!box.open||seq!==generation)return;
          musicEnabled=details.musicEnabled;
          for(const item of details.items)if(item.active&&item.work?.id===song.work.id)privateRows.set(item.id,item);
          if(privateRows.size!==items.length)warning='部分版本已变化，请重新打开歌曲。';
        }catch{
          if(!box.open||seq!==generation)return;
          warning='暂时无法读取管理资料，请重新打开歌曲。';
        }
      }
    }catch(e){
      if(box.open&&seq===generation)content.replaceChildren(node('p',e.message||'曲谱查询失败'),action('重新加载',()=>next(offset),'work-return'));
      return;
    }
    const master=privateRows.get(items[0].id);
    const w=artist?song.work:master?.work||items[0].work;
    const hero=node('div',null,'work-hero'),list=node('div',null,'work-list');
    if(back)hero.append(action('‹ 返回'+(artist?'歌曲':'艺人曲库'),back,'work-return'));
    const heading=node('div',null,'work-heading');
    heading.append(node('h3',artist?w.artist:w.title));
    if(master)heading.append(action('编辑歌曲资料',()=>staff.song(master,musicEnabled),'work-edit-action'));
    hero.append(heading);
    if(!artist){
      const credits=w.artists||[{name:w.artist,id:w.artistId,mbid:w.artistMbid}];
      const artists=node('div',null,'work-ops');
      for(const a of credits){
        const go=()=>draw({...song,work:{...w,artist:a.name,artistId:a.id,artistMbid:a.mbid}},true,0,()=>draw(song,false,offset,back));
        artists.append(manage?node('div',a.name,'work-artist'):action(a.name+'  ›',go,'work-artist'));
      }
      hero.append(artists);
      const facts=node('div',null,'work-facts');
      for(const [k,title] of Object.entries({album:'专辑',year:'发行年份',genre:'风格',composer:'作曲',lyricist:'作词',arranger:'原曲编曲',tonic:'原调',bpm:'原曲 BPM'})){
        if(!w[k])continue;
        const cell=node('div');cell.append(node('small',title),node('b',w[k]));facts.append(cell);
      }
      if(facts.children.length)hero.append(facts);
      if(master)hero.append(tags('关联标签',w.searchTags||[],'related-tags'));
    }
    const links=node('div',null,'work-links');
    for(const [k,text] of Object.entries({mbid:'作品',recordingMbid:'录音',artistMbid:'艺人'})){
      if((!artist||k==='artistMbid')&&mbPattern.test(w[k]))links.append(external('MusicBrainz · '+text+' ↗',mbTypes[k]+'/'+w[k]));
    }
    if(links.children.length)hero.append(links);
    const title=node('h4',artist?'已收录 · '+total+' 首歌曲':'曲谱版本 · '+total+' 份');
    if(!artist&&!manage)title.append(node('small','按收藏数排序','version-sort'));
    content.replaceChildren(hero);
    if(notice||warning){
      const status=node('p',warning||notice,'work-notice');
      status.setAttribute('role','status');content.append(status);
    }
    content.append(title,list);
    for(const [index,item] of items.entries()){
      const entry=node('div',null,'work-entry');
      const main=node('div');
      if(artist){
        main.append(node('b',item.work.title),node('small',[item.work.artists?.length>1&&item.work.artists.map(a=>a.name).join('、'),item.work.album,item.work.year].filter(Boolean).join(' · ')));
        entry.append(main,action(item.work.versions+' 版  ›',()=>openVersions(item,()=>draw(song,true,offset,back))));
      }else{
        const admin=privateRows.get(item.id);
        const current=manage?item.id===song.id:selected?.id===item.id;
        if(current){
          entry.classList.add('current-version');
          entry.setAttribute('aria-current','true');
          if(!manage)focusEntry=entry;
        }
        const heading=node('div',null,'work-heading');
        const label=item.version||item.title;
        const name=node('b',(current&&manage?'当前曲谱 · ':total>1?'版本 '+(offset+index+1)+' · ':'')+label);
        if(current&&!manage)name.prepend(node('span','上次查看','version-badge'));
        heading.append(name);
        if(admin&&admin.state!=='trash'){
          const edit=action('编辑曲谱',()=>staff.version(admin),'work-edit-action');
          edit.setAttribute('aria-label','编辑曲谱 · '+label+' · 第 '+(offset+index+1)+' 版');
          heading.append(edit);
        }
        const meta=node('div',null,'work-version-meta');
        meta.append(difficultyBadge(item),node('small',[item.instrument,item.ext.toUpperCase(),item.tracks&&item.tracks+' 轨',item.bpm&&item.bpm+' BPM'].filter(Boolean).join(' · ')));
        if(!manage)meta.append(node('span',(item.favorites??0)+' 收藏','version-count'));
        if(item.editionCount)meta.append(node('span',item.editionCount+' 份社区精校','review-flag'));
        main.append(heading,meta);
        const credits=[item.version&&item.title!==w.title&&item.title,item.author!==w.artist&&'谱面署名 '+item.author,
          item.arranger&&'改编 '+item.arranger,item.transcriber&&'制谱 '+item.transcriber].filter(Boolean);
        if(credits.length)main.append(node('small',credits.join(' · ')));
        if(item.tags||admin)main.append(tags('曲谱标签',(item.tags||'').split(/[,，、;；]/u).map(t=>t.trim()).filter(Boolean).map(t=>'#'+t),'score-tags'));
        if(admin){
          const state={live:'已上架',draft:'未上架',unlisted:'已下架',trash:'回收站'}[admin.state];
          main.append(node('small',[manage&&state,'来源 · '+admin.source].filter(Boolean).join('　'),'work-source'));
        }
        const controls=node('div',null,'work-ops');
        if(!manage){
          const favorite=action('收藏',()=>collect(item),'version-favorite');
          favorite.setAttribute('aria-haspopup','dialog');
          favorites.set(item.id,favorite);
          if(admin)pins.set(item,controls);
          const read=action('打开曲谱',()=>{
            const choice={id:item.id,workId:w.id,offset,scroll:box.scrollTop};
            selected=choice;
            box.close();
            show(item,notice=>draw(song,false,offset,back,false,notice,choice));
          },'primary');
          controls.append(favorite);
          if(publicId(item))controls.append(action('分享',()=>shareScore(item)));
          controls.append(action('反馈',()=>report(item)),action('下载',e=>download(item,e.currentTarget)),read);
        }
        entry.classList.add('score-entry');entry.append(main);
        if(!manage)entry.append(controls);
      }
      list.append(entry);
    }
    if(total>limit){
      const nav=node('div',null,'work-ops');
      if(offset)nav.append(action('上一页',()=>next(offset-limit)));
      if(offset+limit<total)nav.append(action('下一页',()=>next(offset+limit)));
      content.append(nav);
    }
    syncFavorites();syncPins();
    box.scrollTop=scroll;
    if(focusEntry){
      if(resume)focusEntry.querySelector('button.primary').focus({preventScroll:true});
      const card=focusEntry.getBoundingClientRect(),view=box.getBoundingClientRect();
      if(card.bottom>view.bottom||card.top<view.top)box.scrollTop+=(card.top+card.bottom-view.top-view.bottom)/2;
    }
  }
  function openVersions(song,back){
    const last=selected?.workId===song.work.id?selected:null;
    return draw(song,false,last?.offset??0,back,false,'',last);
  }
  return {
    open:song=>openVersions(song),
    returnToVersion(item,notice=''){
      selected={id:item.id,workId:item.work.id,offset:0,scroll:0};
      return draw(item,false,0,null,false,notice,selected);
    },
    syncFavorites,syncPins,
    refreshVersions(){if(box.open&&favorites.size)return reload?.();},
    notify(text){
      if(!box.open||!pins.size)return false;
      let notice=content.querySelector('.pin-notice');
      if(!notice){
        notice=node('div',null,'pin-notice');
        notice.setAttribute('role','status');
        content.prepend(notice);
      }
      notice.textContent=text;
      return true;
    },
    resetSelection(){selected=null;},
    manage:song=>draw(song,false,0,null,true),
    refresh:text=>box.open&&reload?.(text),
    setEditors(value){
      if(editors===value)return;
      if(editors){box.close();clear();}
      editors=value;
    }
  };
}
