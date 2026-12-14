import {notifications} from './notifications.js';
import {createSocial} from './social.js';
import {difficultyBadge} from './difficulty.js';
const el=id=>document.getElementById(id);
const node=(tag,text='',cls='')=>Object.assign(document.createElement(tag),{textContent:text,className:cls});
const icon=name=>{
  const i=node('i');
  i.dataset.lucide=name;
  return i;
};
const initial=name=>Array.from(name.trim())[0]?.toUpperCase()||'♪';
const matches=(song,q)=>[song.title,song.author,song.ext].some(s=>s?.toLowerCase().includes(q));
const term=id=>el(id).value.trim().toLowerCase();

export function createWorkspace({app,loadBand,support,button,run,open,home,refresh,request,base,bandSong,upload,hide,openPublic}){
  let active='',scope='',tab='local',showInvite=false;
  let ordered=false;
  const band=()=>home().bands.find(b=>b.id===active)??home().bands[0];
  const social=createSocial({app,support,home,band,enterBand,open,button,run,request,refresh});
  const news=notifications({home,open,request,refresh,enterBand,run});
  const soundprint=document.querySelector('.soundprint');
  for(const height of [6,10,8,15,25,16,34,23,13,19,9,18,27,46,25,60,36,50,21,29,14,11,28,18,40,60,32,73,47,30,43,19,36,22,12,20,8,16]){
    const bar=node('i');
    bar.style.setProperty('--amp',height+'%');
    soundprint.append(bar);
  }
  function item(title,subtitle,art,action,tail='chevron-right'){
    const row=node('div','','entry');
    const link=button('',action);
    link.className='entry-link';
    const info=node('span','','entry-label');
    info.title=title;
    info.append(node('b',title),node('small',subtitle));
    link.append(art,info,icon(tail));
    row.append(link);
    return row;
  }
  function empty(target,symbol,title,tip,cta,fn){
    const box=node('div','','blank');
    box.append(icon(symbol),node('strong',title),node('p',tip));
    if(cta)box.append(button(cta,fn));
    target.append(box);
  }
  const cover=i=>node('i','','cover c'+[6,1,2,4,3][i%5]);
  function drawLists(){
    const {lists,publications}=home();
    const local=app.collections.created();
    const shared=tab==='public';
    el('public-tab').setAttribute('aria-pressed',shared);
    el('local-tab').setAttribute('aria-pressed',!shared);
    const rows=el('profile-lists');
    rows.replaceChildren();
    if(shared){
      publications.forEach((p,i)=>{
        const list=lists.find(x=>x.id===p.id);
        const row=item(p.name,list?(list.count??list.songs.length)+' 首 · '+list.stars+' 收藏':'已公开',cover(i),
          ()=>openPublic(list??p));
        row.append(button('取消公开',()=>hide(p)));
        rows.append(row);
      });
      if(!publications.length)empty(rows,'globe','还没有公开歌单','打开一张歌单，选择「公开歌单」即可分享给其他乐手。','管理我的歌单',()=>app.selectLibrary('playlists'));
    }else{
      local.forEach((g,i)=>rows.append(item(g.name,g.ids.length+' 首 · '+(publications.some(p=>p.local===g.id)?'已公开':'私人'),cover(i),()=>app.selectLibrary('playlists',g.id))));
      if(!local.length)empty(rows,'list-music','整理第一张歌单','把想练的曲子加入歌单，按排练顺序排列。','浏览在线谱库',()=>app.selectLibrary(false));
    }
    lucide.createIcons();
  }
  function drawProfile(){
    const {me,bands,publications}=home();
    el('profile-name').textContent=me.name;
    el('profile-avatar').textContent=initial(me.name);
    for(const [key,n] of Object.entries({scores:app.savedCount(),local:app.collections.created().length,shared:publications.length,teams:bands.length})){
      el('profile-'+key).querySelector('b').textContent=n;
    }
    const teams=el('profile-bands');
    teams.replaceChildren();
    bands.forEach((b,i)=>{
      const art=node('span','','badge shade'+i%4);
      art.append(icon('audio-lines'));
      teams.append(item(b.name,(b.mine?'队长':'成员')+' · '+b.people.length+' 人 · '+(b.songs?.length??b.songCount)+' 首',art,()=>enterBand(b.id)));
    });
    if(!bands.length)teams.append(node('p','加入乐队，与队友共享曲谱和标注，保存自己的练习设置。'));
    social.drawProfile();
    drawLists();
  }
  function selectTab(value){
    tab=value;
    drawLists();
  }
  el('local-tab').onclick=el('profile-local').onclick=()=>selectTab('local');
  el('public-tab').onclick=el('profile-shared').onclick=()=>selectTab('public');
  el('profile-scores').onclick=()=>app.selectLibrary(true);
  el('profile-create').onclick=()=>{app.selectLibrary('playlists');el('create-list').click();};
  el('profile-join').onclick=el('band-manage').onclick=()=>open('band-new');
  el('profile-settings').onclick=()=>el('settings').click();
  el('profile-space').onclick=el('profile-teams').onclick=()=>el('space-open').click();
  const account=el('account'),menu=el('account-menu');
  function closeMenu(focus=false){
    menu.hidden=true;
    if(home().me)account.setAttribute('aria-expanded','false');
    else account.removeAttribute('aria-expanded');
    if(focus)account.focus({preventScroll:true});
  }
  function positionMenu(){
    if(menu.hidden)return;
    const rect=account.getBoundingClientRect();
    if(rect.bottom<=0||!rect.width)return closeMenu();
    const x=Math.max(10,Math.min(rect.right-menu.offsetWidth,document.documentElement.clientWidth-menu.offsetWidth-10));
    menu.style.left=x+'px';
    menu.style.top=rect.bottom+9+'px';
  }
  function showMenu(){
    if(!home().me)return open('account-box');
    menu.hidden=false;
    account.setAttribute('aria-expanded','true');
    positionMenu();
    el('menu-profile').focus({preventScroll:true});
  }
  account.onclick=()=>menu.hidden?showMenu():closeMenu();
  account.onkeydown=e=>{
    if(e.key==='ArrowDown'&&home().me){e.preventDefault();showMenu();}
  };
  menu.onkeydown=e=>{
    if(e.key==='Escape'){e.preventDefault();closeMenu(true);return;}
    if(!['ArrowUp','ArrowDown','Home','End'].includes(e.key))return;
    e.preventDefault();
    const items=[...menu.querySelectorAll('button:not([hidden])')];
    const i=items.indexOf(document.activeElement)+(e.key==='ArrowUp'?-1:1);
    items[e.key==='Home'?0:e.key==='End'?items.length-1:(i+items.length)%items.length].focus();
  };
  function outsideMenu(e){
    if(!menu.hidden&&!menu.contains(e.target)&&!account.contains(e.target))closeMenu();
  }
  document.addEventListener('pointerdown',outsideMenu);
  document.addEventListener('focusin',outsideMenu);
  window.addEventListener('scroll',positionMenu,{passive:true});
  window.addEventListener('resize',positionMenu);
  for(const option of menu.querySelectorAll('[data-action]')){
    option.onclick=()=>{
      closeMenu(true);
      if(home().me)el(option.dataset.action).click();
    };
  }
  el('menu-profile').onclick=run(async()=>{
    closeMenu(true);
    if(!home().me)return open('account-box');
    tab=home().publications.length?'public':'local';
    app.selectLibrary('profile');
    await refresh().catch(err=>app.message(err.message));
  });

  function selectBand(id){
    if(active!==id){
      ordered=false;
      active=id;
      showInvite=false;
      el('space-search').value='';
      if(scope&&id){
        try{localStorage.setItem('riffroom:band:'+scope,id);}catch{}
      }
    }
  }
  function drawBandSwitch(bands){
    const list=el('band-select');
    list.parentElement.hidden=bands.length<2;
    if(bands.length<2){list.replaceChildren();return;}
    const focused=list.contains(document.activeElement);
    list.replaceChildren(...bands.map(b=>{
      const choice=node('button');
      choice.type='button';
      choice.setAttribute('aria-pressed',String(b.id===active));
      choice.title=b.name+' · '+(b.mine?'队长':'成员')+' · '+b.people.length+' 人';
      const avatar=node('span',b.avatar||initial(b.name),'switch-avatar');
      avatar.setAttribute('aria-hidden','true');
      choice.append(avatar,node('b',b.name),node('small',b.mine?'队长':'成员'));
      if(b.id===active)choice.append(icon('check'));
      choice.onclick=()=>{
        if(active===b.id)return;
        selectBand(b.id);
        drawSpace();
      };
      return choice;
    }));
    const current=list.querySelector('[aria-pressed=true]');
    if(focused)current?.focus({preventScroll:true});
    if(current)list.scrollLeft=current.offsetLeft-(list.clientWidth-current.offsetWidth)/2;
  }
  function enterBand(id){
    selectBand(id);
    app.selectLibrary('space');
  }
  function invite(){
    const code=band()?.invite;
    el('band-invite').hidden=!code;
    el('band-invite').querySelector('code').textContent=code?(showInvite?code:'••••••••'):'';
    const toggle=el('invite-show');
    toggle.setAttribute('aria-pressed',showInvite);
    toggle.setAttribute('aria-label',showInvite?'隐藏邀请码':'显示邀请码');
    toggle.replaceChildren(icon(showInvite?'eye-off':'eye'));
    el('invite-copy').textContent='复制';
  }
  function setlistActions(b,raw,row,song){
    const pos=b.setlist.indexOf(raw.id);
    function control(symbol,label,fn){
      const btn=button('',async()=>{
        const songs=[...b.setlist];
        fn(songs);
        await request('setlist',{band:b.id,songs,previous:b.setlist});
        await refresh();
      });
      btn.title=label+' · '+song.title;
      btn.setAttribute('aria-label',btn.title);
      btn.className='set-action';
      btn.append(icon(symbol));row.append(btn);
      return btn;
    }
    if(ordered){
      for(const dir of [-1,1]){
        const to=pos+dir;
        control(dir<0?'chevron-up':'chevron-down',dir<0?'上移':'下移',songs=>{
          [songs[pos],songs[to]]=[songs[to],songs[pos]];
        }).disabled=to<0||to>=b.setlist.length||!!term('space-search');
      }
    }
    if(pos<0)control('list-plus','加入排练单',songs=>songs.push(raw.id));
    else control('list-minus','移出排练单，保留原谱',songs=>songs.splice(pos,1)).classList.add('listed');
  }
  function switchSongs(value){
    ordered=value;
    el('space-search').value='';
    drawSongs();
  }
  el('setlist-tab').onclick=()=>switchSongs(true);
  el('all-team-songs').onclick=()=>switchSongs(false);
  function drawSongs(){
    const b=band(),rows=el('band-items'),q=term('space-search');
    rows.replaceChildren();
    if(!b)return;
    el('band-add').disabled=!b.songs;
    if(!b.songs){
      el('song-tabs').hidden=el('setlist-tip').hidden=true;
      el('band-count').textContent=b.songCount;
      rows.textContent='正在加载乐队曲谱…';
      loadBand(b).then(()=>{if(b===band()&&b.songs)drawSongs();}).catch(e=>{
        if(b!==band())return;
        rows.replaceChildren(node('p',e.message),button('重新加载',drawSongs));
      });
      return;
    }
    const hasSet=Array.isArray(b.setlist);
    if(!hasSet)ordered=false;
    el('song-tabs').hidden=!hasSet;
    el('all-team-songs').setAttribute('aria-pressed',!ordered);
    el('setlist-tab').setAttribute('aria-pressed',ordered);
    el('setlist-tab').textContent='排练单 · '+(b.setlist?.length||0);
    el('setlist-tip').hidden=!ordered;
    el('setlist-tip').textContent=b.mine?'用上下箭头调整曲序，排练时按此顺序选谱。':'队长安排的排练曲序。';
    const shown=ordered?b.setlist.map(id=>b.songs.find(x=>x.id===id)).filter(Boolean):b.songs;
    el('band-add').hidden=ordered;
    el('band-rehearse').disabled=!shown.some(x=>!x.unavailable&&base(x).ext!=='pdf');
    shown.forEach((raw,i)=>{
      const s=bandSong(b,raw);
      if(!matches(s,q))return;
      const desc=[s.author||s.source,s.ext.toUpperCase(),raw.reviewed?'已精校':''].filter(Boolean).join(' · ');
      const row=item((ordered?(i+1)+'. ':'')+s.title,desc,cover(i),()=>app.show(s),'book-open');
      if(raw.unavailable)row.querySelector('button').disabled=true;
      const label=row.querySelector('.entry-label');
      label.lastChild.prepend(difficultyBadge(s));
      if(home().teams){
        const level=node('select','','practice-state');
        level.setAttribute('aria-label',s.title+' 我的练习进度');
        level.replaceChildren(...['未练习','练习中','已掌握'].map((v,i)=>new Option(v,i,false,i===raw.progress)));
        level.title='队内已有 '+raw.mastered+' 人掌握';
        level.onchange=run(async()=>{
          level.disabled=true;
          try{await request('practice',{band:b.id,id:raw.id,level:Number(level.value)});await refresh();}
          finally{level.disabled=false;level.value=String(raw.progress);}
        });
        label.lastChild.append(' · '+raw.mastered+'/'+b.people.length+' 人掌握');
        row.append(level);
      }
      if(hasSet&&b.mine)setlistActions(b,raw,row,s);
      if(!ordered&&raw.removable){
        const remove=button('',async()=>{
          if(!confirm('从乐队移除《'+s.title+'》及其队内标注、录音和练习设置？'))return;
          await request('remove',{band:b.id,id:raw.id});await refresh();
        });
        remove.title='移除 '+s.title;
        remove.setAttribute('aria-label',remove.title);
        remove.append(icon('trash-2'));
        row.append(remove);
      }
      rows.append(row);
    });
    el('band-count').textContent=q?rows.childElementCount+' / '+shown.length:shown.length;
    el('space-search').parentElement.hidden=!shown.length;
    if(ordered&&!shown.length)empty(rows,'list-music','排练单还是空的',b.mine?'在全部曲谱中点击每首歌旁的列表加号。':'请队长添加本次排练曲目。','查看全部曲谱',()=>switchSongs(false));
    else if(!b.songs.length)empty(rows,'music','添加第一份乐队曲谱',(home().roomsAllowed??home().roomsEnabled)===false?'队友可以在谱上标注。':'队友可以在谱上标注，也可以一起进入排练室。','选择曲谱',pick);
    else if(!rows.childElementCount)empty(rows,'search','没有匹配的曲谱','试试其他曲名、作者或格式。','清空搜索',()=>{el('space-search').value='';drawSongs();});
    lucide.createIcons();
  }
  function drawSpace(){
    const {me,bands}=home(),b=band();
    selectBand(b?.id||'');
    el('space-content').hidden=!b;
    el('space-intro').hidden=!!b;
    el('space-login').hidden=!!me;
    el('band-manage').hidden=!me;
    el('band-role').textContent=b?(b.mine?'队长':'成员'):'';
    el('space-title').textContent=b?.name||'和队友一起练歌';
    el('space-summary').textContent=b?b.people.length+' 位成员　·　'+(b.songs?.length??b.songCount)+' 首曲谱　·　仅队内可见':
      me?'创建一支乐队，或用队友发来的邀请码加入。':'登录后即可组建乐队，或用邀请码加入已有乐队。';
    drawBandSwitch(bands);
    el('band-rehearse').hidden=!b||(home().roomsAllowed??home().roomsEnabled)===false;
    el('band-rehearse').disabled=!b?.songs?.some(s=>base(s).ext!=='pdf');
    el('band-rehearse').title=el('band-rehearse').disabled?'先添加一份可排练的曲谱':'从乐队曲谱中选择排练曲目';
    const people=el('people');
    people.replaceChildren();
    el('people-count').textContent=b?.people.length??0;
    if(!home().teams)b?.people.forEach((name,i)=>{
      const entry=node('div','','person');
      entry.append(node('span',initial(name),'badge shade'+i%4),node('strong',name));
      if(name===me.name)entry.append(node('small',b.mine?'我 · 队长':'我'));
      people.append(entry);
    });
    social.drawSpace(b);
    invite();
    drawSongs();
  }
  el('space-open').onclick=run(async()=>{
    showInvite=false;
    enterBand(band()?.id||'');
    await refresh().catch(err=>app.message(err.message));
  });
  el('space-login').onclick=()=>open('account-box');
  el('space-search').oninput=drawSongs;
  el('invite-show').onclick=()=>{showInvite=!showInvite;invite();lucide.createIcons();};
  el('invite-copy').onclick=run(async()=>{
    try{await navigator.clipboard.writeText(band().invite);}
    catch{showInvite=true;invite();lucide.createIcons();app.message('请手动复制已显示的邀请码');return;}
    el('invite-copy').textContent='已复制';
    setTimeout(()=>el('invite-copy').textContent='复制',1600);
  });
  for(const action of ['create','join']){
    const form=el('band-'+action);
    form.onsubmit=run(async()=>{
      const value=form.querySelector('input').value.trim();
      const result=await request(action,action==='create'?{name:value}:{invite:value});
      form.reset();
      await refresh();
      el('band-new').close();
      enterBand(result.id);
    });
  }
  let pickerVersion=0,pickerTimer;
  async function drawPicker(offset=0){
    const n=++pickerVersion;
    const b=band(),q=term('picker-search'),rows=el('band-catalog');
    rows.replaceChildren();
    if(!b)return;
    const existing=new Set(b.songs.map(x=>x.id));
    rows.textContent='查找曲谱中…';
    const result=await app.searchChoices(q,offset).catch(e=>({items:[],total:0,error:e.message}));
    if(n!==pickerVersion||!el('band-picker').open||b.id!==band()?.id)return;
    rows.replaceChildren();
    if(result.error)rows.append(node('p',result.error));
    const personal=offset?[]:app.personal().filter(s=>matches(s,q));
    const choices=new Map([...personal,...result.items].map(s=>[s.id,s]));
    [...choices.values()].forEach((song,i)=>{
      const added=existing.has(song.id);
      const row=item(song.title,[song.author||song.source,song.ext.toUpperCase(),added?'已添加':''].filter(Boolean).join(' · '),cover(i),async()=>{
        if(rows.dataset.busy||!confirm('分享《'+song.title+'》和当前账号对应的精校数据给乐队「'+b.name+'」？成员可以查看、下载和排练。'))return;
        rows.dataset.busy='1';
        try{
          const asset=await upload(song);
          await request('add',{band:b.id,...asset});
          if(active===b.id)el('space-search').value='';
          await refresh();
          el('band-picker').close();
          app.message('已添加到「'+b.name+'」');
        }finally{delete rows.dataset.busy;}
      },added?'check':'plus');
      row.firstChild.disabled=added;
      rows.append(row);
    });
    if(!rows.childElementCount)rows.append(node('p','没有找到可添加的曲谱。'));
    const turn=next=>{el('band-picker').scrollTop=0;return drawPicker(next);};
    if(offset)rows.append(button('上一页',()=>turn(offset-24)));
    if(offset+24<result.total)rows.append(button('下一页',()=>turn(offset+24)));
    lucide.createIcons();
  }
  function pick(){
    el('picker-search').value='';
    open('band-picker');
    drawPicker();
    el('picker-search').focus();
  }
  el('picker-search').oninput=()=>{
    pickerVersion++;clearTimeout(pickerTimer);pickerTimer=setTimeout(()=>drawPicker(),200);
  };
  el('band-add').onclick=pick;
  el('band-rehearse').onclick=()=>app.openRoom((ordered?'set:':'band:')+active);

  return function render(){
    const {me}=home();
    news.sync();
    menu.querySelector('b').textContent=account.querySelector('b').textContent;
    menu.querySelector('strong').textContent=me?.name||'';
    menu.querySelector('small').textContent=me?el('account-role').textContent:'';
    menu.querySelector('[data-action="my-feedback"]').hidden=!home().support;
    menu.querySelector('[data-action="password-change"]').hidden=!home().teams;
    if(scope!==(me?.id||'')){
      closeMenu();
      social.reset();
      scope=me?.id||'';
      selectBand('');
      if(scope){
        let previous;
        try{previous=localStorage.getItem('riffroom:band:'+scope);}catch{}
        if(home().bands.some(b=>b.id===previous))selectBand(previous);
      }
      tab='local';
      for(const id of ['band-picker','band-new'])el(id).close();
      for(const id of ['band-create','band-join'])el(id).reset();
      el('private-login').querySelector('strong').textContent='';
      for(const id of ['profile-name','profile-avatar','profile-bands','profile-lists','band-catalog','people','band-items','band-select','space-title'])el(id).replaceChildren();
      el('band-invite').querySelector('code').textContent='';
      if(!me&&!el('profile').hidden)return app.selectLibrary(false);
    }
    social.board();
    if(!el('profile').hidden&&me)drawProfile();
    if(!el('space-box').hidden)drawSpace();
  };
}
