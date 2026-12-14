const el=id=>document.getElementById(id);
const node=(tag,text)=>Object.assign(document.createElement(tag),{textContent:text});
const labels={'score-error':'曲谱错误',violation:'举报违规',other:'其他反馈',submission:'曲谱投稿',score:'曲谱',event:'接口日志',history:'曲库变更',success:'成功',failed:'失败',withdrawn:'已撤回',rejected:'已驳回',ticket:'反馈与举报',user:'用户',list:'公开歌单',post:'招募',feedback:'意见反馈',log:'操作日志',
  draft:'未上架',trash:'回收站',active:'正常',banned:'已封禁',approved:'已通过',hidden:'已下架',pending:'待处理',resolved:'已处理',dismissed:'已驳回'};
const date=at=>new Date(at).toLocaleString('zh-CN',{hour12:false});
// This is a per-tab display preference. The server remains the authority on permissions.
export function createViewMode(){
  const key='riffroom:member-preview';
  let owner='';
  try{owner=sessionStorage.getItem(key)||'';}catch{}
  function save(id){
    owner=id;
    try{if(id)sessionStorage.setItem(key,id);else sessionStorage.removeItem(key);}catch{}
  }
  const preview=me=>!!owner&&me?.admin===true&&me.id===owner;
  return {
    preview,
    staff:me=>me?.admin===true&&!preview(me),
    sync(me){if(owner&&!preview(me))save('');},
    set(me,on){
      if(!me?.id||me.admin!==true)return false;
      save(on?me.id:'');
      return true;
    }
  };
}
export function createSupport({app,view,redraw,home,login,button,open,run,refresh,request}){
  let band,version=0,timer,user,queryId=0;
  const messages=el('messages'),form=el('chat-form'),input=form.querySelector('input');
  const panel=form.closest('section'),error=el('chat-error');
  const visible=()=>band&&!document.hidden&&!el('space-box').hidden&&!el('library').hidden;
  function paint(data){
    band.notice=data.notice;
    el('band-news').querySelector('p').textContent=band.notice||'暂无公告';
    const last=data.items.at(-1)?.seq||'empty';
    if(messages.dataset.last===String(last))return;
    const scroll=messages.scrollHeight-messages.scrollTop-messages.clientHeight<42||data.items.at(-1)?.mine;
    messages.dataset.last=last;
    messages.replaceChildren(...data.items.map(m=>{
      const row=node('div','');
      row.className=m.mine?'mine':'';
      row.append(node('small',m.name+' · '+date(m.at).slice(-8)),node('p',m.body));
      return row;
    }));
    if(!data.items.length)messages.append(node('p','还没有消息，约个时间排练吧。'));
    if(scroll)messages.scrollTop=messages.scrollHeight;
  }
  let fetching=false;
  async function poll(send=false){
    if(!band||(!send&&(!visible()||fetching)))return;
    fetching=true;
    const v=++version;
    try{
      const data=await request(send?'chat-send':'chat',{band:band.id,body:send?input.value:undefined});
      if(v!==version)return;
      if(send)input.value='';
      paint(data);error.textContent='';
    }catch(e){
      if(v===version){
        error.textContent=e.message;
        if(!send&&/成员|登录|封禁/.test(e.message)){
          chat(null);refresh().catch(()=>{});
        }
      }
    }finally{if(v===version)fetching=false;}
  }
  function chat(b){
    const next=home().support?b:null;
    if(next&&next.id===band?.id){
      band=next;
      if(!form.dataset.busy)poll();
      return;
    }
    clearInterval(timer);version++;fetching=false;
    if(next?.id!==band?.id){
      input.value=error.textContent='';messages.replaceChildren();delete messages.dataset.last;
    }
    band=next;panel.hidden=!band;
    if(!band)return;
    poll();
    timer=setInterval(()=>{if(!form.dataset.busy&&visible())poll();},4500);
  }
  form.onsubmit=run(async()=>{input.readOnly=true;try{await poll(true);}finally{input.readOnly=false;}});
  const feedback=el('feedback-form'),tickets=el('my-tickets');
  function submit(kind='feedback',target='',name=''){
    if(!login())return;
    el('support-title').textContent='提交反馈';
    tickets.replaceChildren();feedback.reset();feedback.hidden=false;
    const category=el('feedback-type'),allowsError=!target||kind==='score';
    let choice;
    const choose=value=>{
      choice=value;
      for(const b of category.children){
        b.hidden=b.dataset.feedback==='score-error'&&!allowsError;
        b.setAttribute('aria-pressed',b.dataset.feedback===choice);
        b.onclick=()=>choose(b.dataset.feedback);
      }
      el('feedback-label').textContent=target?'反馈对象 · '+name:choice==='score-error'?'请注明曲名、版本和小节位置':choice==='violation'?'请说明违规对象和相关信息':'功能建议或使用问题';
      el('feedback-body').placeholder=choice==='score-error'?'例如 第 8 小节吉他轨品位有误':'请描述具体情况，勿填写敏感信息';
    };
    choose(kind==='score'?'score-error':target?'violation':'other');
    feedback.onsubmit=run(async()=>{
      const scope=target&&(choice==='violation'||!allowsError)?kind:choice;
      const body=el('feedback-body').value.trim();
      if(!body)throw Error('请输入反馈内容');
      await request('feedback',{kind:scope,target,category:choice,body});
      el('support-box').close();app.message('已收到，可在个人主页查看处理结果');
    });
    open('support-box');
  }
  el('feedback').onclick=()=>submit();
  el('my-feedback').onclick=run(async()=>{
    const owner=user,data=await request('my-feedback');
    if(owner!==user)return;
    feedback.hidden=true;el('support-title').textContent='我的反馈与举报';
    tickets.replaceChildren(button('提交反馈',()=>submit()));
    for(const row of data){
      const card=node('article','');
      card.append(node('strong',labels[row.kind]+' · '+labels[row.status]),node('small',date(row.at)),node('p',row.body));
      if(row.reply)card.append(node('b','回复　'+row.reply));
      tickets.append(card);
    }
    open('support-box');
  });
  el('copy-id').onclick=run(async()=>{
    try{await navigator.clipboard.writeText(user);app.message('已复制账号 ID');}
    catch{prompt('账号 ID',user);}
  });
  const rows=el('audit-rows'),nav=el('audit-tabs'),search=el('audit-search').querySelector('input');
  let kind='ticket',offset=0;
  const names={member:'普通用户',admin:'管理员',super:'超级管理员'};
  const quota=el('policy-form'),panelQuota=el('policy-box');
  const usage=row=>(row.bytes/1048576).toFixed(2)+' / '+row.quota/1048576+' MB';
  async function policy(row){
    const account=user,global=!row,fields=quota.elements;
    const defaults=await request('quota-defaults',{account});
    if(account!==user||home().me?.role!=='super'||!view.staff(home().me))return;
    quota.reset();
    el('policy-global').hidden=!global;el('policy-one').hidden=global;
    el('policy-title').textContent=global?'默认云空间':row.name+' · 权限和额度';
    el('policy-hint').textContent=global?'适用于未单独设置容量的账号，保存后立即生效。':'已使用 '+usage(row)+'。当前角色默认额度为 '+(row.role==='member'?defaults.member:defaults.admin)+' MB。';
    fields.member.value=defaults.member;fields.admin.value=defaults.admin;
    if(row){
      fields.role.value=row.role;fields.role.disabled=row.locked||row.state==='banned';
      fields.custom.value=row.custom??'';
      el('role-note').textContent=row.locked?'该角色由飞牛设置指定。':'角色变更后该用户需重新登录。管理员可审核、管理曲库和封禁普通用户。';
    }
    quota.onsubmit=run(async()=>{
      const role=fields.role.value;
      if(global){
        if(!confirm('确认更新所有跟随默认额度的账号？'))return;
        await request('quota-update',{account,version:defaults.version,member:+fields.member.value,admin:+fields.admin.value});
      }else{
        if(role!==row.role&&!confirm('确认将「'+row.name+'」设为'+names[role]+'并让其重新登录？'))return;
        await request('account-update',{account,target:row.id,version:row.version,previous:row.role,role,
          custom:fields.custom.value===''?null:+fields.custom.value});
      }
      panelQuota.close();await refresh();await load();
    });
    open('policy-box');
  }
  el('default-quota').onclick=run(()=>policy());
  const gate=signupPanel({button,open,run,request,account:()=>view.staff(home().me)&&home().me?.role==='super'?user:null});
  const filter=el('list-filter'),roomPolicy=el('room-policy');
  roomPolicy.onclick=run(async()=>{
    const state=home(),enabled=state.roomsEnabled===false;
    if(!Number.isSafeInteger(state.roomVersion))throw Error('请先升级后端以管理排练室');
    const closing=state.roomsAllowed===undefined?'关闭排练室？所有房间将立即解散，房间内的临时录音将被清除。':
      '将排练室设为仅管理员可用？普通用户和访客会退出，未保存的房间录音将随他们移除。有管理员的房间会保留，必要时自动移交房主。';
    if(!confirm(enabled?'向所有人开放排练室？访客及登录用户都能创建和加入房间。':closing))return;
    await request('room-policy',{account:user,enabled,version:state.roomVersion});
    await refresh();
  });
  filter.onchange=run(()=>{offset=0;return load();});
  el('list-manage').onclick=run(()=>select('list'));
  function decision(row,action,text){
    return button(text,()=>{
      const box=el('decision-box'),reason=el('decision-reason'),type=kind;
      el('decision-title').textContent=text+' · '+row.name;
      reason.value=action==='approved'?'审核通过':'';
      reason.placeholder=['ticket','submission'].includes(type)?'回复将对提交者可见':'填写原因，封禁原因会在登录时显示';
      box.querySelector('form').onsubmit=run(async()=>{
        if(type==='submission'){
          const confirmed=action==='approved';
          if(confirmed&&!confirm('已核对《'+row.name+'》的原谱、来源及公开下载授权，确认上架？'))return;
          await request('judge-score',{account:user,id:row.id,sha:row.sha,decision:action,reason:reason.value,confirmed});
        }else await request('moderate',{revision:row.revision,kind:type,target:row.id,decision:action,previous:row.state,
          updated:row.updated,name:row.name,detail:row.detail,reason:reason.value});
        box.close();await load();await refresh();
        if(['submission','score'].includes(type))await app.refreshCatalog();
      });
      open('decision-box');
    });
  }
  function card(row){
    const item=node('article',''),buttons=node('div','');
    item.dataset.state=row.state;
    const badge=node('span',kind==='score'&&row.state==='approved'?'已上架':labels[row.state]||row.state);badge.className='audit-status';
    item.append(badge,node('strong',row.name),node('small',[row.author,labels[row.kind],row.updated&&date(row.updated)].filter(Boolean).join(' · ')),
      node('p',kind==='submission'?['投稿人 '+row.submitter,row.instrument,row.ext.toUpperCase(),row.difficulty?'难度 '+row.difficulty:'',row.tags].filter(Boolean).join(' · '):row.detail||row.id));
    if(row.reply)item.append(node('p',row.reply));
    const go=(k,id)=>button('查看'+labels[k],()=>select(k,id));
    if(kind==='submission'){
      const rights={original:'本人原创',licensed:'已取得授权','public-domain':'公有领域'};
      if(row.version||row.arranger||row.transcriber)item.append(node('p',[row.version,row.arranger&&'本版改编 '+row.arranger,row.transcriber&&'制谱 '+row.transcriber].filter(Boolean).join(' · ')));
      item.append(node('p','来源　'+row.source),node('p',rights[row.rights]+'　'+row.evidence),node('small','SHA-256　'+row.sha));
      buttons.append(go('user',row.uid));
      if(row.similar)item.append(node('strong','曲库已有相同曲名和作者的其他版本，请核对编配。'));
      if(row.score)buttons.append(go('score',row.score));
      if(row.state==='pending'){
        buttons.append(button('下载原谱核验',async()=>{
          const account=user,file=await request('review-file',{account,id:row.id});
          if(user===account)app.saveFile(file,row.name+'.'+row.ext);
        }));
        if(row.uid===user)buttons.append(node('small','本人投稿，请另一位管理员审核'));
        else buttons.append(decision(row,'approved','通过并上架'),decision(row,'rejected','驳回'));
      }
    }else if(kind==='score'){
      if(row.state==='approved')buttons.append(decision(row,'hidden','移入回收站'));
      else buttons.append(node('small','恢复上架请到「管理在线谱库」核对授权'));
      buttons.append(button('投稿来源',()=>select('submission',row.id)));
    }else if(kind==='event'){
      // Audit events are read-only.
    }else if(['ticket','log','history'].includes(kind)){
      if(row.target)buttons.append(go(['other','score-error','violation'].includes(row.kind)?'score':row.kind,row.target));
      if(row.state==='pending')buttons.append(decision(row,'resolved','处理并回复'),decision(row,'dismissed','驳回'));
    }else if(kind==='user'){
      item.append(node('p',names[row.role]+' · '+usage(row)+(row.custom==null?' · 跟随默认':' · 单独设置')));
      if(home().me?.role==='super')buttons.append(button('权限与额度',()=>policy(row)));
      if(!row.protected)buttons.append(row.state==='active'?decision(row,'banned','封禁'):decision(row,'active','解除封禁'));
      else if(row.locked)buttons.append(node('small','飞牛指定'));
    }else{
      if(kind==='list'){
        item.append(node('small',[row.tracks+' 首',row.stars+' 收藏',row.pin?'首页置顶':'',row.banned?'发布者已封禁':row.state==='hidden'?'已停止展示':'公开可见'].filter(Boolean).join(' · ')));
        if(home().me?.role==='super'&&row.state==='approved'&&!row.banned){
          buttons.append(button(row.pin?'取消置顶':'置顶到首页',async()=>{
            await request('list-pin',{account:user,target:row.id,previous:row.pin,updated:row.updated,pin:!row.pin});
            await refresh();await load();
          }));
        }
      }
      buttons.append(go('user',row.uid));
      if(row.state!=='approved')buttons.append(decision(row,'approved',row.state==='hidden'?'恢复展示':'通过'));
      if(row.state!=='hidden')buttons.append(decision(row,'hidden','下架'));
    }
    item.append(buttons);return item;
  }
  async function load(){
    if(!view.staff(home().me))return;
    const n=++queryId;
    rows.replaceChildren();el('audit-page').replaceChildren();
    el('audit-tip').textContent='正在加载…';
    for(const b of nav.children)b.setAttribute('aria-pressed',b.dataset.kind===kind);
    el('audit-title').textContent=labels[kind];
    el('list-manage').setAttribute('aria-pressed',kind==='list');
    filter.hidden=kind!=='list';
    search.placeholder=kind==='list'?'搜索歌单、作者、曲名或 ID':'查找昵称、内容或 ID';
    const result=await request('admin',{kind,offset,q:search.value.trim(),filter:kind==='list'?filter.value:undefined});
    if(n!==queryId)return;
    el('audit-tip').textContent=!result.items.length?'没有符合条件的记录':
      kind==='post'?'先审后发 · 编辑后需重新审核。审核期间不可申请或批准入队。':
      kind==='list'?'公开后审核 · 通过后超级管理员可置顶，最多 9 个。修改或下架后自动取消置顶。':'第 '+(offset/25+1)+' 页';
    rows.replaceChildren(...result.items.map(card));
    const page=el('audit-page');
    if(offset)page.append(button('上一页',()=>{offset-=25;return load();}));
    if(result.more)page.append(button('下一页',()=>{offset+=25;return load();}));
    el('admin-box').querySelector('.admin-main').scrollTop=0;
  }
  function select(k,q=''){kind=k;search.value=q;filter.value='';offset=0;return load();}
  for(const k of ['ticket','submission','score','user','list','post','log','history','event']){
    const b=button(labels[k],()=>select(k)),icon=node('i','');
    icon.dataset.lucide=({ticket:'message-square',submission:'inbox',score:'music-2',user:'users',list:'list-music',post:'megaphone',log:'clipboard-list',history:'history',event:'activity'})[k];
    b.prepend(icon);b.dataset.kind=k;nav.append(b);
  }
  function switchView(preview){
    if(!view.set(home().me,preview))return;
    redraw();
    app.message(preview?'普通用户视角 · 点击顶部「返回管理」即可恢复':'已恢复管理员视角');
  }
  el('preview-member').onclick=()=>switchView(true);
  el('admin-shortcut').onclick=el('admin-open').onclick=run(()=>{
    if(view.preview(home().me))return switchView(false);
    if(!view.staff(home().me))return;
    open('admin-box');return select('ticket');
  });
  el('audit-search').onsubmit=run(()=>select(kind,search.value));
  function render(){
    const me=home().me;
    const admin=view.staff(me),preview=view.preview(me);
    const shortcut=el('admin-shortcut'),profile=el('admin-open');
    shortcut.hidden=profile.hidden=!me?.admin;
    shortcut.classList.toggle('member-preview',preview);
    shortcut.title=preview?'普通用户视角 · 返回管理员视角':'管理后台';
    shortcut.setAttribute('aria-label',shortcut.title);
    shortcut.querySelector('span').textContent=preview?'返回管理':'管理后台';
    profile.querySelector('span').textContent=preview?'返回管理员视角':'进入管理后台';
    el('account-role').hidden=!me||!home().support;
    el('account-role').textContent=preview?'普通用户视角':names[me?.role]||'普通用户';
    const root=admin&&me?.role==='super';
    el('platform-tools').hidden=el('list-manage').hidden=!root;
    roomPolicy.disabled=!Number.isSafeInteger(home().roomVersion);
    el('signup-manage').disabled=!home().registration;
    roomPolicy.setAttribute('aria-pressed',String(home().roomsEnabled!==false));
    roomPolicy.querySelector('span').textContent=home().roomsEnabled===false?(home().roomsAllowed?'仅管理员':'已关闭'):'已开放';
    roomPolicy.title=home().roomsEnabled===false?'向所有人开放排练室':'关闭普通用户和访客的排练室入口';
    nav.querySelector('[data-kind="list"]').hidden=root;
    if(!root||user!==me?.id){panelQuota.close();gate.close();}
    el('account-role').classList.toggle('is-admin',admin);
    el('my-feedback').hidden=el('feedback').hidden=!home().support;
    if(!admin){
      queryId++;rows.replaceChildren();el('audit-page').replaceChildren();
      search.value='';el('audit-tip').textContent='';
      el('decision-box').close();el('admin-box').close();
    }
    if(user!==me?.id){
      user=me?.id;queryId++;chat(null);
      for(const id of ['decision-box','admin-box','support-box'])el(id).close();
      rows.replaceChildren();tickets.replaceChildren();
    }
  }
  return {submit,render,chat};
}

function signupPanel({button,open,run,request,account}){
  const box=el('signup-box'),mode=el('signup-mode'),message=el('signup-text'),filter=el('signup-filter');
  const output=el('signup-output'),results=el('signup-results'),rows=el('signup-rows'),pages=el('signup-pages');
  let version,offset=0,busy=false,session=0;
  const descriptions={open:'任何人通过验证码即可注册。',invite:'仅持有效平台邀请码者可以注册。每个码限一个账号。',closed:'暂停所有新账号注册，老用户仍可正常登录。'};
  mode.onchange=()=>{
    el('signup-text-field').hidden=mode.value==='open';
    el('signup-description').textContent=descriptions[mode.value];
  };
  const discard=()=>{output.value='';results.hidden=true;};
  function paint(data){
    const {total,used,revoked}=data.totals;
    el('signup-count').textContent='可用 '+(total-used-revoked)+' · 已使用 '+used+' · 已废弃 '+revoked;
    if(data.codes.length){
      results.dataset.batch=data.items[0].batch;
      output.value=data.codes.join('\n');results.hidden=false;
      el('signup-copy').textContent='复制全部';
      results.scrollIntoView({block:'nearest'});
    }
    rows.replaceChildren();pages.replaceChildren();
    let previous='';
    for(const r of data.items){
      if(previous!==r.batch){
        const head=node('div','');head.className='gate-line code-batch';
        head.append(node('small',date(r.created)+' · 批次 '+r.batch.slice(-6)));
        if(!filter.value||filter.value==='ready')head.append(button('整批废弃',()=>revoke(r,true)));
        rows.append(head);previous=r.batch;
      }
      const line=node('div','');line.className='gate-line code-row';
      line.append(node('code','•••• '+r.suffix));
      if(r.used_at)line.append(node('small','已使用 · '+r.recipient+' · '+date(r.used_at)));
      else if(r.revoked)line.append(node('small','已废弃 · '+date(r.revoked)));
      else line.append(node('span','可使用'),button('废弃',()=>revoke(r,false)));
      rows.append(line);
    }
    if(!data.items.length)rows.append(node('p','暂无符合条件的邀请码'));
    if(offset)pages.append(button('上一页',()=>load('admin',{},offset-20)));
    if(data.more)pages.append(button('下一页',()=>load('admin',{},offset+20)));
  }
  async function load(action='admin',payload={},next=0,initial=false){
    const owner=account(),epoch=session;
    if(!owner||busy)return;
    busy=true;filter.disabled=true;
    try{
      const data=await request('signup-'+action,{account:owner,filter:filter.value,offset:next,...payload});
      if(epoch!==session||owner!==account())return;
      offset=next;
      if(initial||action==='policy'){
        version=data.policy.version;mode.value=data.policy.mode;message.value=data.policy.message;mode.onchange();
        if(initial)open('signup-box');
        else el('signup-description').textContent='已保存 · '+descriptions[mode.value];
      }
      paint(data);
    }finally{if(epoch===session){busy=false;filter.disabled=false;}}
  }
  async function revoke(r,batch){
    if(!confirm(batch?'废弃本批次所有未使用的邀请码？已注册的账号不受影响。':'废弃尾号 '+r.suffix+' 的邀请码？'))return;
    await load('revoke',batch?{batch:r.batch}:{id:r.id},offset);
    if(!results.hidden&&results.dataset.batch===r.batch){
      const codes=output.value.split('\n');
      if(batch||codes.some(c=>c.endsWith(r.suffix))){
        output.value=batch?'':codes.filter(c=>!c.endsWith(r.suffix)).join('\n');
        if(!output.value)discard();
      }
    }
  }
  el('signup-manage').onclick=run(()=>{filter.value='';return load('admin',{},0,true);});
  el('signup-policy').onsubmit=run(()=>load('policy',{mode:mode.value,message:message.value,version}));
  el('signup-batch').onsubmit=run(()=>{
    if(busy||!results.hidden&&!confirm('上一批的完整邀请码不会再次显示。已保存并继续生成？'))return;
    filter.value='';return load('generate',{count:+el('signup-quantity').value});
  });
  el('signup-copy').onclick=run(async()=>{
    try{await navigator.clipboard.writeText(output.value);el('signup-copy').textContent='已复制';}
    catch{output.focus();output.select();el('signup-copy').textContent='已选中，请手动复制';}
  });
  el('signup-dismiss').onclick=discard;
  filter.onchange=run(()=>load());
  box.addEventListener('close',()=>{session++;busy=false;discard();rows.replaceChildren();pages.replaceChildren();});
  return box;
}
