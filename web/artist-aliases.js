import {reviewArtists} from './artist-scan.js';
const el=id=>document.getElementById('artist-'+id);
function node(tag,text,style){
  const item=document.createElement(tag);
  item.textContent=text;
  if(style)item.className=style;
  return item;
}
export function artistAliases({request,open,account,saved}){
  const box=el('box'),picker=el('picker'),editor=el('editor'),list=el('list'),query=el('query');
  const names=el('names'),note=el('note'),submit=el('submit'),back=el('back'),revise=el('revise');
  let uid,seq=0,timer,offset,artist,plan,items=[];
  const call=(op,body)=>request('catalog-aliases',{account:uid,op,...body});
  const valid=n=>n===seq&&box.open&&account()===uid;
  const aliases=()=>names.value.split(/\r?\n/u).map(s=>s.trim()).filter(Boolean);
  const key=s=>s.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu,' ');
  function suggest(){
    const present=new Set(aliases().map(key)),base=key(artist.name).split('(')[0].trim();
    const box=el('suggest');
    box.replaceChildren();
    for(const row of items){
      if(row.id===artist.id||row.aliases.length||present.has(key(row.name))||key(row.name).split('(')[0].trim()!==base)continue;
      const b=node('button','＋ '+row.name);
      b.onclick=()=>{names.value=[...aliases(),row.name].join('\n');suggest();};
      box.append(b);
    }
  }
  names.oninput=suggest;
  function edit(row){
    ++seq;clearTimeout(timer);
    artist=row;plan=null;
    picker.hidden=true;editor.hidden=false;
    el('name').textContent=row.name+' · '+row.songs+' 首';
    names.value=row.aliases.join('\n');
    suggest();modify();names.focus();
  }
  function modify(){
    plan=null;note.textContent='';
    el('form').hidden=false;el('plan').hidden=revise.hidden=true;
    submit.textContent='预览归组';submit.disabled=back.disabled=false;
  }
  revise.onclick=modify;
  async function load(start){
    const n=++seq;
    clearTimeout(timer);offset=start;
    picker.hidden=false;editor.hidden=true;list.replaceChildren();
    el('prev').disabled=el('next').disabled=true;
    el('page').textContent='第 '+(start/12+1)+' 页';
    note.textContent='正在查询…';
    try{
      const result=await call('list',{q:query.value.trim(),offset:start});
      if(!valid(n))return;
      items=result.items;
      for(const row of items){
        const button=node('button','');
        button.append(node('strong',row.name),node('span',row.songs+' 首 ›'));
        if(row.aliases.length)button.append(node('small',row.aliases.join(' · ')));
        button.onclick=()=>edit(row);
        list.append(button);
      }
      list.scrollTop=0;
      el('prev').disabled=!start;el('next').disabled=!result.more;
      note.textContent=items.length?'':'没有匹配的艺人，请用曲库中已有的艺人名搜索。';
    }catch(e){if(valid(n))note.textContent=e.message;}
  }
  query.oninput=()=>{
    ++seq;clearTimeout(timer);list.replaceChildren();
    timer=setTimeout(()=>load(0),230);
  };
  el('prev').onclick=()=>load(offset-12);
  el('next').onclick=()=>load(offset+12);
  back.onclick=()=>load(offset);
  function preview(result,values){
    plan=result;
    el('form').hidden=true;el('plan').hidden=revise.hidden=false;
    const {merged,moved,skipped,affected,rows}=result;
    el('count').textContent='合并 '+merged+' 组 · 仅统一艺人 '+moved+' 首 · 跳过 '+skipped+' 首 · 涉及 '+affected+' 份谱';
    const removed=artist.aliases.filter(s=>!values.includes(s));
    el('delta').textContent='保存后的别名：'+(values.join('、')||'无')+(removed.length?'。移除：'+removed.join('、')+'（已合并歌曲不会拆分）':'');
    const changes=el('changes');
    changes.replaceChildren();
    for(const row of rows){
      const line=node('div','');
      line.append(node('span',row.title+' · '+row.from+' · '+row.versions+' 份'),
        row.reason?node('small','跳过 · '+row.reason,'artist-warning'):node('b',row.to?'合并至《'+row.to+'》':row.keep?'仅更新艺人 · 保留歌曲资料':'统一艺人'));
      changes.append(line);
    }
    changes.scrollTop=0;
    const changed=values.length!==artist.aliases.length||values.some(s=>!artist.aliases.includes(s));
    submit.disabled=!changed&&!affected;
    submit.textContent=affected?'确认保存并归组':'保存别名';
    note.textContent=submit.disabled?'没有需要保存的修改或可自动归组的歌曲。':'';
  }
  submit.onclick=async()=>{
    const n=++seq,values=aliases(),pending=plan;
    const data={artistId:artist.id,previous:artist.aliases,aliases:values};
    submit.disabled=back.disabled=revise.disabled=names.disabled=true;
    el('close').disabled=!!pending;
    note.textContent=pending?'正在保存…':'正在检查历史歌曲…';
    try{
      const result=await call(pending?'apply':'preview',{...data,token:pending?.token});
      if(!valid(n))return;
      note.textContent='';submit.disabled=false;
      if(!pending){preview(result,values);return;}
      box.close();
      await saved('艺人别名已保存 · 归组 '+result.affected+' 份谱，跳过 '+result.skipped+' 首歌曲');
    }catch(e){
      if(valid(n)){modify();note.textContent=e.message;}
    }finally{
      if(n===seq)el('close').disabled=back.disabled=revise.disabled=names.disabled=false;
    }
  };
  const review=el('review'),close=el('close');
  el('scan').onclick=()=>{
    const n=++seq;
    clearTimeout(timer);note.textContent='';picker.hidden=true;review.hidden=false;
    reviewArtists({host:review,call,valid:()=>valid(n),close,back:()=>load(offset),
      done:message=>{box.close();saved(message);}});
  };
  box.oncancel=e=>{if(close.disabled)e.preventDefault();};
  box.onclose=()=>{++seq;review.replaceChildren();review.hidden=true;review.inert=false;clearTimeout(timer);items=[];plan=artist=null;names.value='';list.replaceChildren();el('changes').replaceChildren();};
  el('manage').onclick=()=>{
    uid=account();query.value='';review.hidden=true;el('close').disabled=names.disabled=back.disabled=revise.disabled=false;
    open('artist-box');load(0);query.focus();
  };
}
