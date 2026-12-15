const node=(tag,text='',style='')=>Object.assign(document.createElement(tag),{textContent:text,className:style});
function button(text,fn,style){
  const b=node('button',text,style);
  b.type='button';b.onclick=fn;
  return b;
}
function check(text,value,change){
  const row=node('label'),box=node('input');
  box.type='checkbox';box.checked=value;
  box.onchange=()=>change(box.checked);
  row.append(box,node('span',text));
  return row;
}
const summary=r=>'合并 '+r.merged+' 组 · 仅统一艺人 '+r.moved+' 首 · 跳过 '+r.skipped+' 首 · 涉及 '+r.affected+' 份谱';
export function reviewArtists({host,call,valid,back,done,close}){
  let scan,tab=0,q='',page=0,busy=false;
  const bar=node('header'),top=node('div','','scan-top'),rows=node('div','','scan-rows'),foot=node('footer'),note=node('div','','scan-note');
  const title=node('strong');
  note.setAttribute('role','status');
  const home=button('‹ 艺人管理',()=>{host.hidden=true;back();});
  bar.append(home,title);
  host.replaceChildren(bar,top,rows,foot,note);
  function view(text){
    title.textContent=text;
    top.replaceChildren();rows.replaceChildren();rows.scrollTop=0;foot.replaceChildren();note.textContent='';
  }
  async function load(op,body,render){
    if(busy||!valid())return;
    busy=true;host.inert=true;
    close.disabled=op.endsWith('Apply');
    note.textContent=op==='scan'?'正在核对全库艺人和曲名…':close.disabled?'正在保存…':'正在加载…';
    try{
      const result=await call(op,body);
      if(valid()){note.textContent='';render(result);}
    }catch(e){
      if(valid())note.textContent=op.endsWith('Apply')&&!e.rejected?'提交结果暂未确认，请重新扫描核对。':e.message;
    }
    finally{busy=false;host.inert=false;if(valid())close.disabled=false;}
  }
  function basket(){
    return scan.groups.filter(g=>g.picks.size).map(g=>({artistId:g.main,sources:[...g.picks]}));
  }
  const names=['名称相似','仅曲名重合','疑似合作'];
  function list(){
    view('扫描了 '+scan.artists.toLocaleString()+' 位艺人 · '+scan.works.toLocaleString()+' 首歌曲');
    const tabs=node('div','','scan-tabs');
    const buckets=[scan.groups.filter(g=>!g.weak),scan.groups.filter(g=>g.weak),scan.mixed];
    buckets.forEach((bucket,i)=>{
      const b=button(names[i]+' '+bucket.length,()=>{tab=i;page=0;list();});
      b.setAttribute('aria-pressed',i===tab);tabs.append(b);
    });
    const input=node('input');
    input.type='search';input.placeholder='在候选中搜索艺人';input.value=q;input.setAttribute('aria-label',input.placeholder);
    top.append(tabs,input,node('p',[
      '勾选要并入主艺人的写法。已登记别名或绑定外部编号的主艺人不可换。每批最多 50 组。',
      '同名曲也可能来自翻唱、乐队成员或制谱人。请确认是同一艺人后再勾选。',
      '连接符也可能是乐队名的一部分。仅在确认有多位艺人时拆分，原谱署名保留。'
    ][tab]));
    function render(){
      const matches=buckets[tab].filter(g=>(g.members||[g]).some(m=>m.name.toLowerCase().includes(q.trim().toLowerCase())));
      const end=Math.max(1,Math.ceil(matches.length/10));
      page=Math.min(page,end-1);
      const current=matches.slice(page*10,page*10+10);
      rows.replaceChildren();foot.replaceChildren();rows.scrollTop=0;
      const prev=button('上一页',()=>{page--;render();}),next=button('下一页',()=>{page++;render();});
      prev.disabled=!page;next.disabled=page+1===end;
      const preview=button('',()=>load('batchPreview',{groups:basket()},batch),'primary');
      function count(){
        const n=basket().length;
        preview.disabled=!n||n>50;
        preview.textContent='预览归组 · '+n+' 组';
        note.textContent=n>50?'超过 50 组，请分批处理。':'';
      }
      if(!current.length)rows.append(node('p','没有符合条件的候选。'));
      for(const g of current){
        if(tab===2){
          rows.append(button(g.name+' · '+g.songs+' 首  ›',()=>load('mixedWorks',{artistId:g.id},r=>split(g,r)),'scan-credit'));
          continue;
        }
        const block=node('section'),head=node('header'),opts=node('div'),select=node('select');
        select.setAttribute('aria-label','选择主艺人 · '+g.members[0].name);
        for(const m of g.members)select.add(new Option(m.name+' · '+m.songs+' 首',m.id));
        select.value=g.main;select.disabled=g.members[0].locked;
        head.append(node('b','主艺人'),select);
        if(g.strong)head.append(node('small','强匹配'));
        const choices=()=>{
          opts.replaceChildren();
          for(const m of g.members){
            if(m.id===g.main)continue;
            const line=check(m.name+' · '+m.songs+' 首',g.picks.has(m.id),on=>{
              if(on)g.picks.add(m.id);else g.picks.delete(m.id);count();
            });
            const evidence=m.reason?m:g.members.find(a=>a.id===g.main);
            line.append(node('small',(m.reason&&g.main!==g.members[0].id?'与 '+g.members[0].name+' 比较 · ':'')+
              evidence.reason+(evidence.common?' · 同名 '+evidence.common+' 首，例如 '+evidence.samples.join('、'):'')));
            opts.append(line);
          }
        };
        select.onchange=()=>{g.picks.clear();g.main=select.value;choices();count();};
        choices();block.append(head,opts);rows.append(block);
      }
      if(tab===0&&current.some(g=>g.strong&&g.main===g.members[0].id)){
        foot.append(button('选本页强匹配',()=>{
          for(const g of current)if(g.strong&&g.main===g.members[0].id)for(const m of g.members.slice(1))g.picks.add(m.id);
          render();
        }));
      }
      foot.append(prev,node('span',(page+1)+' / '+end),next);
      if(tab!==2)foot.append(button('清空选择',()=>{for(const g of scan.groups)g.picks.clear();render();}),preview);
      count();
    }
    input.oninput=()=>{q=input.value;page=0;render();};
    render();
  }
  function batch(result){
    view('确认添加别名 · '+result.groups.length+' 组');
    top.append(node('b',summary(result)),node('p','覆盖全部上架状态。有独立资料的歌曲只更新艺人归属。移除别名不会撤销已保存的归属。'));
    for(const g of result.groups){
      const detail=node('details');
      detail.append(node('summary',g.added.join('、')+' → '+g.name),node('small',summary(g)));
      for(const item of g.rows)detail.append(node('p',item.title+' · '+item.from+' · '+item.versions+' 份 · '+
        (item.reason?'跳过，'+item.reason:item.to?'合并至《'+item.to+'》':item.keep?'仅更新艺人 · 保留歌曲资料':'统一艺人')));
      rows.append(detail);
    }
    const body={groups:basket(),token:result.token};
    foot.append(button('返回修改',list),button('确认添加并归组',()=>load('batchApply',body,r=>finish('已保存 '+r.groups.length+' 组 · '+summary(r))),'primary'));
  }
  function split(g,r){
    const chosen=new Set(),input=node('textarea');
    input.rows=3;input.setAttribute('aria-label','艺人名单，每行一位');
    input.value=r.name.split(/\s*(?:[,，;；、&＆+＋/／|×]|\b(?:feat(?:uring)?|ft|vs|with|and)\b\.?|\s[xX]\s)\s*/iu).filter(Boolean).join('\n');
    function edit(){
      view('拆分合作署名');
      top.append(node('strong',r.name),node('p','每行一位，第一行为主艺人。请修正建议写法，并选择要应用的歌曲。每批最多 300 首。'),input);
      const submit=button('预览拆分',()=>{
        const body={artistId:g.id,names:input.value.split(/\r?\n/u).map(s=>s.trim()).filter(Boolean),works:[...chosen]};
        load('splitPreview',body,p=>{
          view('确认拆分 · '+p.items.length+' 首 · '+p.affected+' 份谱');
          if(basket().length)top.append(node('p','本次只拆分署名，保存后将清空尚未提交的别名勾选。'));
          top.append(node('p',r.name+' → '+p.names.join('、')),node('p','保留歌曲、版本及原谱署名。每位艺人的页面都能找到这些歌。'));
          for(const w of p.items)rows.append(node('p',w.title+' · '+w.versions+' 份'));
          foot.append(button('返回修改',edit),button('确认拆分署名',()=>load('splitApply',{...body,token:p.token},result=>finish('已更新 '+result.items.length+' 首歌曲的艺人署名')),'primary'));
        });
      },'primary');
      function count(){submit.disabled=!chosen.size||chosen.size>300;submit.textContent='预览拆分 · '+chosen.size+' 首';}
      for(const w of r.items)rows.append(check(w.title+' · '+w.versions+' 份',chosen.has(w.id),on=>{
        if(on)chosen.add(w.id);else chosen.delete(w.id);count();
      }));
      foot.append(button('返回候选',list),button(r.items.length>300?'选前 300 首':'选择全部',()=>{for(const w of r.items.slice(0,300))chosen.add(w.id);edit();}),button('清空',()=>{chosen.clear();edit();}),submit);
      count();
    }
    edit();
  }
  function finish(message){
    close.disabled=false;
    done(message);
  }
  view('扫描全库');
  load('scan',{},result=>{
    scan=result;
    for(const g of scan.groups){
      g.picks=new Set();g.main=g.members[0].id;
    }
    list();
  });
}
