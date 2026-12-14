const el=id=>document.getElementById(id);
const node=(tag,text='',cls='')=>Object.assign(document.createElement(tag),{textContent:text,className:cls});
const avatars=['','🎸','🥁','🎤','🎹','🎧','🎺','🎻','🎷','🎵','🪕'];
const avatarField=['avatar','头像',avatars];
const instrument=['instrument','常用乐器 / 声部',32];
const city=['city','城市',32];
const bio=['bio','简介',180];
const states={accepted:'已通过',declined:'未通过',pending:'待审批'};
const date=stamp=>new Date(stamp).toLocaleDateString('zh-CN');

export function createSocial({app,support,home,band,enterBand,open,button,run,request,refresh}){
  const dialog=el('social-editor'),form=el('social-form'),more=el('social-more');
  let revision=0,searchTimer,offset=0,fetchId=0;
  const loggedIn=()=>{if(home().me)return true;open('account-box');return false;};
  function edit(title,tip,fields,source,submit,save='保存',actions=[]){
    const version=++revision;
    el('social-title').textContent=title;
    el('social-tip').textContent=tip;
    const inputs=el('social-fields');
    inputs.replaceChildren();
    for(const [name,text,spec,required=false] of fields){
      const label=node('label',text);
      const field=node(Array.isArray(spec)?'select':spec>100&&name!=='current'&&name!=='next'?'textarea':'input');
      field.name=name;
      field.required=required;
      if(Array.isArray(spec)){
        for(const value of spec){
          field.add(typeof value==='string'?new Option(value||'默认头像',value):new Option(value.name,value.id));
        }
      }else{
        field.maxLength=spec;
        if(name==='current'||name==='next'){
          field.type='password';
          field.minLength=8;
          field.autocomplete=name==='current'?'current-password':'new-password';
        }
      }
      if(source[name]!=null)field.value=source[name];
      label.append(field);inputs.append(label);
    }
    more.replaceChildren(...actions);
    el('social-save').textContent=save;
    el('social-save').className=save==='解散乐队'?'danger':'primary';
    form.onsubmit=run(async()=>{
      const data=Object.fromEntries(new FormData(form));
      for(const key in data)if(!['current','next'].includes(key))data[key]=data[key].trim();
      await submit(data);
      if(revision===version)dialog.close();
    });
    open('social-editor');
    inputs.querySelector('input,textarea,select')?.focus();
  }
  dialog.addEventListener('close',()=>{if(!dialog.open){form.reset();form.onsubmit=null;more.replaceChildren();}});
  function row(title,detail,actions=[]){
    const r=node('div','','social-row'),main=node('div');
    main.append(node('strong',title),node('p',detail));
    r.append(main,...actions);
    return r;
  }
  async function update(action,data,notice='已保存'){
    await request(action,data);
    await refresh();
    app.message(notice);
  }
  el('edit-profile').onclick=()=>{
    edit('编辑乐手资料','公开昵称可以重名，改名不影响登录。只填昵称，无需输入 # 和六位编号。',
      [['nickname','公开昵称',24,true],avatarField,instrument,city,bio],{...home().me,nickname:home().me.nick},d=>update('profile',d));
  };
  el('password-change').onclick=()=>edit('修改密码','保存后，其他设备需要重新登录。',
    [['current','当前密码',128,true],['next','新密码（至少 8 位）',128,true]],{},d=>update('password',d,'密码已更新'));
  function drawProfile(){
    const {me,teams,archive=[],applications=[],bands}=home();
    el('private-login').hidden=!me.login;
    el('private-login').querySelector('strong').textContent=me.login||'';
    el('nick-tip').hidden=me.nick!=='乐手';
    el('edit-profile').disabled=!home().handles;
    el('profile-details').hidden=el('password-change').hidden=el('inbox').hidden=!teams;
    el('archive-panel').hidden=!archive.length;
    if(me.avatar)el('profile-avatar').textContent=me.avatar;
    el('profile-part').textContent=[me.instrument,me.city].filter(Boolean).join(' · ');
    el('profile-bio').textContent=me.bio||'添加常用乐器、城市和个人简介。';
    el('usage').textContent=((me.bytes||0)/1048576).toFixed(2)+' / '+(me.quota/1048576)+' MB';
    el('capacity').max=Math.max(1,me.quota);
    el('capacity').value=me.bytes||0;
    const list=el('application-list');
    list.replaceChildren();
    for(const b of bands.filter(x=>x.requests?.length)){
      list.append(row(b.name,b.requests.length+' 条入队申请待处理',[button('查看',()=>enterBand(b.id))]));
    }
    for(const a of applications){
      list.append(row(a.name+' · '+a.part,states[a.status],a.status==='pending'?[button('撤回',()=>{
        if(confirm('撤回加入「'+a.name+'」的申请？'))return update('withdraw',{post:a.post},'已撤回');
      })]:[]));
    }
    if(!list.childElementCount)list.append(node('p','暂无入队申请。去组队社区看看谁在招募队友。'));
    el('archive-list').replaceChildren(...archive.map(a=>row(a.name,date(a.until)+' 前可恢复',[button('恢复',async()=>{
      if(!confirm('恢复「'+a.name+'」的成员和曲库？将生成新邀请码。'))return;
      await update('restore',{band:a.id},'乐队已恢复');
      enterBand(a.id);
    })])));
  }
  function roleEditor(b,m){
    const actions=[];
    if(b.mine&&!m.captain){
      actions.push(button('转让队长',async()=>{
        if(!confirm('将「'+b.name+'」转让给 '+m.name+'？你将成为普通成员，邀请码会更新。'))return;
        await update('transfer',{band:b.id,target:m.id},'已转让队长');dialog.close();
      }),button('移除成员',async()=>{
        if(!confirm('将 '+m.name+' 移出乐队？邀请码将重置，队内共享曲谱与录音保留。'))return;
        await update('kick',{band:b.id,target:m.id},'已移除并重置邀请码');dialog.close();
      }));
    }
    edit('成员分工 · '+m.name,'填写乐队中的声部，例如主音吉他、贝斯或鼓。',[['role','队内分工',32]],m,
      d=>update('role',{...d,band:b.id,target:m.id}),'保存分工',actions);
  }
  el('my-role').onclick=()=>{const b=band();roleEditor(b,b.roster.find(m=>m.id===(home().me.ref??home().me.id)));};
  el('band-settings').onclick=()=>{
    const b=band(),id=b.id;
    if(!b.mine){
      edit('退出「'+b.name+'」','退出后无法访问队内曲库，个人进度和队内练习设置将清除。共享曲谱、标注和录音会保留。',[],{},
        ()=>update('leave',{band:id},'已退出乐队'),'确认退出');
      return;
    }
    const reset=button('重置邀请码',async()=>{
      if(!confirm('旧邀请码将立即失效，确定重置？'))return;
      await update('rotate',{band:id},'已生成新邀请码');dialog.close();
    });
    const archive=button('解散乐队',()=>edit('解散乐队','队员将失去访问权限，招募和申请会立即清除。30 天内可从个人主页恢复乐队与曲库，逾期永久清理。',
      [['name','输入完整名称「'+b.name+'」确认',40,true]],{},d=>update('archive',{band:id,...d},'乐队已解散，可在个人主页恢复'),'解散乐队'));
    edit('乐队设置','简介与公告仅队内可见。转让队长或移除成员，请点击成员旁的管理。',
      [['name','乐队名称',40,true],avatarField,bio,['notice','队内公告',280]],b,d=>update('band-edit',{band:id,...d}),'保存',[reset,archive]);
  };
  function drawSpace(b){
    const enabled=!!(b&&home().teams);
    el('band-settings').hidden=el('my-role').hidden=!enabled;
    el('band-recruit').hidden=!enabled||!b.mine;
    support.chat(b);
    el('band-news').hidden=!enabled||(!b.notice&&!home().support);
    el('band-news').querySelector('p').textContent=b?.notice||'暂无公告';
    el('edit-notice').hidden=!b?.mine||!home().support;
    el('edit-notice').onclick=()=>edit('乐队公告','全体成员可见，清空内容后保存可撤下公告。',[['body','公告内容',280]],{body:b.notice},d=>update('notice',{band:b.id,...d}),'发布');
    el('request-list').replaceChildren();
    if(!enabled)return;
    el('band-settings').textContent=b.mine?'乐队设置':'退出乐队';
    if(b.avatar)el('space-title').prepend(b.avatar+' ');
    if(b.bio)el('space-summary').append(node('span',b.bio,'band-bio'));
    el('people').replaceChildren(...b.roster.map((m,i)=>{
      const person=node('div','','person');
      const info=node('div');
      info.append(node('strong',m.name+(m.id===(home().me.ref??home().me.id)?'（我）':'')),node('p',[m.captain?'队长':'',m.role||m.instrument||'未设置分工'].filter(Boolean).join(' · ')));
      person.append(node('span',m.avatar||Array.from(m.name)[0].toUpperCase(),'badge shade'+i%4),info);
      if(b.mine&&!m.captain)person.append(button('管理',()=>roleEditor(b,m)));
      if(home().support&&m.id!==(home().me.ref??home().me.id))person.append(button('反馈',()=>support.submit('user',m.id,m.name)));
      return person;
    }));
    if(!b.mine)return;
    el('manage-post').textContent=b.post?'编辑招募':'发布招募';
    const approved=b.post?.state==='approved';
    el('manage-post').disabled=b.post?.state==='hidden';
    const status=approved?'招募中':b.post?.state==='hidden'?'已下架':'待平台审核 · 暂未公开';
    el('recruit-tip').textContent=b.post?status+' · '+b.post.part+' · '+b.requests.length+' 条待审批':'提交后由平台审核，通过后在组队社区展示。';
    el('close-post').hidden=!b.post;
    for(const r of b.requests){
      const decide=status=>update('review-request',{band:b.id,post:b.post.id,target:r.uid,status},status==='accepted'?'新队友已加入':'已拒绝申请');
      el('request-list').append(row([r.name,r.instrument].filter(Boolean).join(' · '),r.body,[
        button('拒绝',()=>{if(confirm('拒绝 '+r.name+' 的入队申请？'))return decide('declined');}),
        ...(approved?[button('同意',()=>{if(confirm('允许 '+r.name+' 加入乐队并访问队内曲谱与录音？'))return decide('accepted');})]:[])
      ]));
    }
  }
  function postEditor(b){
    const data=b.post||{city:home().me.city||''};
    edit((b.post?'编辑招募 · ':'发布招募 · ')+b.name,'审核通过后公开乐队名称、头像、人数和下列信息。编辑后需重新审核。请勿填写邀请码、手机号或私人地址。每支乐队可发布一条有效招募。',
      [['part','招募声部',40,true],['mode','排练方式',['线上','线下','均可']],city,['body','风格、排练时间与要求',360,true]],data,
      d=>update('post',{band:b.id,post:b.post?.id,...d},'招募已提交，审核通过后将在组队社区展示'),'提交审核');
  }
  el('manage-post').onclick=()=>postEditor(band());
  el('close-post').onclick=run(()=>{
    const b=band();
    if(confirm('结束本次招募并清除相关申请？已加入的队友会保留。'))return update('close-post',{band:b.id,post:b.post.id},'招募已结束');
  });
  el('post-new').onclick=()=>{
    if(!loggedIn())return;
    const owned=home().bands.filter(b=>b.mine);
    if(!owned.length){open('band-new');return;}
    if(owned.length===1)return postEditor(owned[0]);
    edit('选择招募乐队','每支乐队独立管理招募。',[['band','乐队',owned]],{},d=>postEditor(owned.find(b=>b.id===d.band)),'下一步');
  };
  el('my-applications').onclick=()=>{if(loggedIn()){el('menu-profile').click();el('inbox').scrollIntoView({block:'center'});}};
  el('see-board').onclick=()=>el('community-open').click();
  function card(o){
    const tile=node('article','','opening');
    const team=node('div','','person');
    team.append(node('span',o.avatar||'♫','badge shade0'),node('strong',o.name),node('small',o.total+' 人'));
    const meta=[o.mode==='均可'?'线上 / 线下':o.mode,o.city,date(o.updated)].filter(Boolean).join(' · ');
    const apply=button(o.joined?'已在队内':states[o.status]||'申请加入',()=>{
      if(!loggedIn())return;
      edit('申请加入 · '+o.name,'队长将看到你的昵称、头像、常用乐器及留言。通过后即可访问队内空间。',
        [['body','介绍一下你的乐器、经验和排练时间',240,true]],{},d=>update('apply',{post:o.id,...d},'申请已提交，可在个人主页查看进度'),'提交申请');
    });
    apply.disabled=!!(o.joined||o.status);
    apply.className=apply.disabled?'wide':'primary';
    tile.append(team,node('h3','招募 '+o.part),node('small',meta),node('p',o.body),apply);
    if(home().support&&!o.joined)tile.append(button('反馈',()=>support.submit('post',o.id,o.name)));
    return tile;
  }
  async function loadBoard(more=false){
    const id=++fetchId,items=el('board-items'),status=el('board-state');
    clearTimeout(searchTimer);
    if(!more){offset=0;items.replaceChildren();}
    status.textContent='正在加载招募…';
    el('board-more').hidden=true;
    try{
      const result=await request('board',{q:el('board-query').value.trim(),mode:el('board-mode').value,offset});
      if(id!==fetchId)return;
      items.append(...result.items.map(card));
      offset+=result.items.length;
      status.textContent=offset?'':el('board-query').value||el('board-mode').value?'没有匹配的招募，试试其他条件。':'还没有公开招募。队长可以发布第一条招募。';
      el('board-more').hidden=!result.more;
    }catch(err){if(id===fetchId)status.textContent=err.message;}
  }
  el('board-more').onclick=()=>loadBoard(true);
  el('board-query').maxLength=40;
  el('board-query').oninput=()=>{clearTimeout(searchTimer);searchTimer=setTimeout(loadBoard,250);};
  el('board-mode').onchange=()=>loadBoard();
  el('board-reload').onclick=run(refresh);
  el('community-open').onclick=run(async()=>{app.selectLibrary('community');await refresh();});
  function board(){
    if(el('community').hidden)return;
    const {teams,me,bands}=home();
    el('post-new').disabled=el('my-applications').disabled=!teams;
    el('post-new').textContent=me&&!bands.some(b=>b.mine)?'先创建乐队':'发布招募';
    if(teams)loadBoard();
    else el('board-state').textContent='组队社区需要连接 0.7.0 或更新的服务器。';
  }
  function reset(){
    ++fetchId;
    dialog.close();
    for(const id of ['profile-part','profile-bio','application-list','request-list','archive-list','board-items'])el(id).replaceChildren();
  }
  return {drawProfile,drawSpace,board,reset};
}
