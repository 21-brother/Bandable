const el=id=>document.getElementById(id);
const kinds={
  chat:['message-circle','队内聊天'],notice:['megaphone','乐队公告'],
  request:['user-plus','入队申请'],accepted:['circle-check','申请已通过'],declined:['circle-minus','申请未通过']
};
const team=x=>['request','accepted','declined'].includes(x.kind);
const text=(tag,value)=>Object.assign(document.createElement(tag),{textContent:value});
function summary(x){
  switch(x.kind){
    case 'request':return x.sender+' 申请加入「'+x.name+'」'+(x.body?' · '+x.body:'');
    case 'accepted':return '你已加入「'+x.name+'」，可以和队友一起排练了。';
    case 'declined':return '「'+x.name+'」未通过你的入队申请。';
    case 'notice':return x.name+' · '+x.body;
    default:return x.name+' · '+x.sender+'：'+x.body;
  }
}
const stamp=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
export function notifications({home,open,request,refresh,enterBand,run}){
  const bell=el('bell'),badge=bell.querySelector('b'),box=el('news-box'),rows=el('news-rows');
  const status=el('news-status'),read=el('news-read'),filters=box.querySelectorAll('[data-filter]');
  let account='',items=[],filter='all',epoch=0,pending=false,timer,dirty=false;
  function unread(count){
    badge.hidden=!count;badge.textContent=count>99?'99+':String(count);
    bell.title=count?'消息中心 · '+count+' 条未读':'消息中心';
    bell.setAttribute('aria-label',bell.title);
  }
  function render(){
    read.disabled=!items.some(x=>!x.seen);
    for(const b of filters)b.setAttribute('aria-pressed',b.dataset.filter===filter);
    const display=items.filter(x=>filter==='all'||(filter==='unread'?!x.seen:filter==='team'?team(x):!team(x)));
    status.textContent=display.length?'':filter==='unread'?'没有未读消息':'暂无消息';
    rows.replaceChildren();
    for(const x of display){
      const row=document.createElement('button'),symbol=document.createElement('i');
      symbol.dataset.lucide=kinds[x.kind][0];
      const info=document.createElement('span'),heading=text('strong',kinds[x.kind][1]);
      heading.append(text('time',stamp.format(x.at)));
      info.append(heading,text('span',summary(x)));
      row.className='news-row '+x.kind;
      row.classList.toggle('unread',!x.seen);
      row.title=team(x)?'查看组队动态':'前往乐队空间';
      row.append(symbol,info);
      row.onclick=run(async()=>{
        const owner=account;
        if(!x.seen)await load({id:x.id});
        if(!box.open||owner!==account)return;
        await refresh();
        if(!box.open||owner!==account)return;
        const member=home().bands.some(b=>b.id===x.band);
        box.close();
        if(x.kind==='declined'||!member){
          el('menu-profile').click();
          el('inbox').scrollIntoView({block:'center'});
          return;
        }
        enterBand(x.band);
        const target=el(({chat:'chat-form',notice:'band-news',request:'band-recruit'})[x.kind]||'space-title');
        requestAnimationFrame(()=>target.scrollIntoView({block:'center'}));
      });
      rows.append(row);
    }
    lucide.createIcons({root:rows});
  }
  async function load(mark){
    if(!account||document.hidden&&!mark)return;
    if(pending&&!mark){dirty=true;return;}
    const id=++epoch,summary=!box.open;
    pending=true;
    try{
      const data=await request(mark?'notifications-read':'notifications',{account,summary,...mark});
      if(epoch!==id)return;
      unread(data.unread);
      if(box.open&&data.items){
        const changed=JSON.stringify(items)!==JSON.stringify(data.items);
        items=data.items;
        if(changed||status.textContent)render();
      }
    }catch(e){
      if(epoch===id&&box.open)status.textContent=e.message||'消息读取失败，请稍后重试';
    }finally{
      if(id===epoch){
        pending=false;
        if(dirty){dirty=false;void load();}
      }
    }
  }
  for(const b of filters)b.onclick=()=>{filter=b.dataset.filter;render();rows.scrollTop=0;};
  read.onclick=()=>{if(items.length)void load({through:items[0].id});};
  bell.onclick=()=>{
    if(!account)return;
    open('news-box');filter='all';items=[];render();rows.scrollTop=0;
    status.textContent='正在读取消息…';void load();
  };
  box.onclose=()=>{items=[];rows.replaceChildren();};
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)void load();});
  return {sync(){
    const next=home().notifications&&home().me?.id||'';
    if(next===account)return;
    epoch++;pending=dirty=false;account=next;
    clearInterval(timer);box.close();rows.replaceChildren();items=[];unread(0);
    bell.hidden=document.querySelector('#account-menu [data-action=bell]').hidden=!account;
    if(!account)return;
    void load();
    timer=setInterval(()=>void load(),15000);
  }};
}
