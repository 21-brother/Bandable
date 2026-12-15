const el=id=>document.getElementById('edition-'+id);
const node=(tag,value)=>Object.assign(document.createElement(tag),{textContent:value});
export function editionDialog({request,report,owner,refresh,message}){
  const box=el('box'),items=el('items'),status=el('status');
  let ctx,offset=0,busy=false;
  box.onclose=()=>{ctx=null;items.replaceChildren();el('note').value='';};
  function ref(){
    if(ctx.account!==owner())throw Error('账号已切换，请重新打开');
    return {account:ctx.account,sha256:ctx.sha};
  }
  async function run(task){
    if(busy||!ctx)return;
    const current=ctx;
    try{
      busy=true;status.textContent='正在处理…';
      box.inert=true;
      await task(current);
    }catch(e){
      if(ctx===current)status.textContent=e.message;
    }finally{box.inert=false;busy=false;}
  }
  async function list(current){
    const result=await request('edition-list',{...ref(),offset});
    if(ctx!==current)return;
    ref();
    const own=result.items.find(x=>x.mine);
    status.textContent='';
    if(current.write){
      if(result.held){status.textContent='此精校已停止公开，暂不能重新发布。原因 · '+result.held;return;}
      current.post=own;
      el('note').value=own?.note??'';
      el('withdraw').hidden=!own;
      el('confirm').textContent=own?'更新发布':'确认发布';
      el('privacy').textContent=(current.publish?'同时保存到个人云，同一原谱的个人精校将被替换。':'使用已保存的个人精校。')+
        '公开昵称、备注和标注，原谱与私人标签不会公开。'+(own?'更新标注会清空旧评价，重复更新不发放拨片。':'发布后获得 30 拨片，停止公开时扣回。');
      el('write').hidden=false;
      return;
    }
    items.replaceChildren();
    if(!result.items.length)items.append(node('p',offset?'本页暂无精校':'这份原谱还没有公开精校。'));
    for(const post of result.items){
      const row=node('article',''),actions=node('div','');
      actions.className='edition-actions';
      const target={id:post.id,revision:post.revision};
      const heading=node('header','');
      heading.append(node('strong',post.author+(post.mine?' · 我':'')),node('small',new Date(post.updated).toLocaleDateString('zh-CN')));
      if(!post.mine&&current.account){
        const flag=node('button','举报违规');
        flag.className='edition-report';flag.onclick=()=>report(post);heading.append(flag);
      }
      row.append(heading,node('p',post.note||'暂无备注'));
      for(const [vote,title,count] of [['like','点赞',post.likes],['inaccurate','反馈不准确',post.inaccurate]]){
        const b=node('button',title+' '+count);
        const on=post.vote===vote;
        b.setAttribute('aria-pressed',on);
        b.disabled=!!post.mine;
        b.title=post.mine?'自己的精校':on?'取消'+title:title;
        b.onclick=()=>run(async c=>{
          if(!c.account)throw Error('请登录后评价');
          await request('edition-vote',{...ref(),...target,vote:on?null:vote});
          if(ctx===c)await list(c);
        });
        actions.append(b);
      }
      const apply=node('button','应用');
      apply.className='primary';
      apply.onclick=()=>run(async c=>{
        const {extra}=await request('edition-read',{...ref(),...target});
        if(ctx!==c)return;
        ref();
        if(c.apply(extra,post.author))box.close();
        else status.textContent='';
      });
      actions.append(apply);
      if(current.adopt){
        const adopt=node('button','设为官方精校');
        adopt.onclick=()=>run(async c=>{
          const {extra}=await request('edition-read',{...ref(),...target});
          if(ctx!==c)return;
          ref();
          if(await c.adopt(extra))box.close();
          else status.textContent='';
        });
        actions.append(adopt);
      }
      row.append(actions);items.append(row);
    }
    el('pager').hidden=!offset&&!result.more;
    el('prev').disabled=!offset;el('next').disabled=!result.more;
  }
  el('prev').onclick=()=>{offset=Math.max(0,offset-6);run(list);};
  el('next').onclick=()=>{offset+=6;run(list);};
  function submit(withdraw){
    run(async c=>{
      const id=c.post?.id??null,revision=c.post?.revision??0;
      const input={id,revision,note:el('note').value.trim()};
      if(withdraw)await request('edition-withdraw',{...ref(),id,revision});
      else if(c.publish){ref();await c.publish(input);}
      else await request('edition-publish',{...ref(),...input,digest:c.digest});
      if(ctx!==c)return;
      box.close();
      if(!withdraw)c.done?.();
      message(withdraw?'已撤回，个人精校仍保留':'精校已发布');
      if(owner()===c.account)refresh();
    });
  }
  el('confirm').onclick=()=>submit(false);
  el('withdraw').onclick=()=>{if(confirm('撤回公开精校和评价并扣回 30 拨片？个人云中的精校仍会保留。'))submit(true);};
  return options=>{
    if(busy||box.open)return;
    ctx=options;offset=0;
    el('title').textContent=ctx.write?'发布精校':'社区精校';
    el('detail').textContent=ctx.title+' · 仅匹配相同原谱';
    el('write').hidden=true;el('browse').hidden=ctx.write;
    el('pager').hidden=true;items.replaceChildren();
    box.showModal();run(list);
  };
}
