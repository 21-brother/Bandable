// These shortcuts use the same version checks and permissions as the full editors.
export async function changeFeature(request,access,item,list,remove){
  const account=access(list);
  if(!account)throw Error('当前视角没有置顶权限');
  const checkAccount=()=>{
    if(access(list)!==account)throw Error('账号或视角已变更，请重新操作');
  };
  if(list){
    // Public list cards omit the moderation state and update timestamp.
    const {items}=await request('admin',{kind:'list',q:item.id});
    const row=items.find(r=>r.id===item.id);
    checkAccount();
    if(!row||row.name!==item.name||row.pin!==item.pin||!!row.pin!==remove)
      throw Error('歌单已变化，请刷新后重试');
    if(!remove&&(row.banned||row.state!=='approved'))throw Error('歌单通过审核后才能置顶');
    return request('list-pin',{account,target:row.id,previous:row.pin,updated:row.updated,pin:!remove});
  }
  const {items,featured,featureKey}=await request('catalog-admin',{id:item.id,state:'live',limit:1,featured:true});
  checkAccount();
  if(!featureKey||!Array.isArray(featured))throw Error('无法读取首页精选，请稍后重试');
  const current=items.find(r=>r.id===item.id);
  if(!current||current.revision!==item.revision)throw Error('曲谱已更新或下架，请刷新后重试');
  if(featured.some(r=>r.id===item.id)!==remove)throw Error('精选已变化，请刷新后重试');
  if(!remove&&featured.length>=9)throw Error('已精选 9 份曲谱，请先取消一份');
  const next=remove?featured.filter(r=>r.id!==item.id):[current,...featured];
  return request('catalog-feature',{account,featureKey,items:next.map(({id,revision})=>({id,revision}))});
}

export function featureActions({request,access,picks,setPicks,refresh,notify}){
  let busy=false;
  return function featureButton(item,list=false,card=false){
    if(!access(list))return null;
    const remove=list?!!item.pin:picks().some(x=>x.id===item.id);
    const label=remove?(card?'取消精选':'取消置顶'):'置顶';
    const b=document.createElement('button');
    b.type='button';
    b.className='quick-pin'+(remove?' pinned':'');
    b.textContent=label;
    b.title=label+' · '+(list?item.name:[item.title,item.version].filter(Boolean).join(' · '));
    b.setAttribute('aria-label',b.title);
    b.onclick=async()=>{
      if(busy||!access(list))return;
      busy=true;b.disabled=true;
      try{
        const result=await changeFeature(request,access,item,list,remove);
        if(list)await refresh();
        else setPicks(result.featured);
        notify(remove?'已取消首页精选':'已置顶到首页精选');
      }catch(e){notify(e.message||'暂时无法更新精选');}
      finally{busy=false;b.disabled=false;}
    };
    return b;
  };
}
