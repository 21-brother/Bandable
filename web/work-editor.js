import {node,action,external,mbTypes,mbPattern} from './works.js';

const labels={title:'歌曲名',artist:'主艺人 / 乐队',album:'专辑',year:'发行年份',genre:'风格',composer:'作曲',lyricist:'作词',arranger:'原曲编曲',tonic:'原调',bpm:'原曲 BPM',mbid:'作品',recordingMbid:'录音',artistMbid:'艺人'};
function parseId(k,text){
  if(!text)return '';
  const id=text.replace(new RegExp('^https://musicbrainz\\.org/'+mbTypes[k]+'/','i'),'').replace(/\/$/,'');
  if(!mbPattern.test(id))throw Error('请检查 MusicBrainz '+labels[k]+'网址或编号');
  return id.toLowerCase();
}
export function workEditor({request,open,account,saved}){
  const dialog=document.getElementById('work-edit'),host=document.getElementById('work-form');
  let generation=0,saving=false;
  const clear=()=>{generation++;saving=false;host.replaceChildren();dialog.close();};
  dialog.onclose=()=>{if(!dialog.open)clear();};
  dialog.oncancel=e=>{if(saving)e.preventDefault();};
  function edit(rows,musicEnabled,profileOnly=false){
    if(!account()||!rows.length||!rows[0]?.work)return;
    const uid=account(),first=rows[0].work;
    const modes={edit:'歌曲资料',move:'归入已有歌曲',split:'独立成新歌'};
    const menu=node('div',null,'work-ops');
    const preview=node('details');
    preview.append(node('summary','已选 '+rows.length+' 份曲谱 · 查看明细'));
    for(const r of rows)preview.append(node('p',r.title+' · '+r.author+' · '+r.instrument));
    const main=node('div');
    dialog.querySelector('h2').textContent=profileOnly?'编辑歌曲资料':'歌曲管理';
    host.replaceChildren(...(profileOnly?[]:[menu,preview]),main);
    for(const [key,text] of Object.entries(modes)){
      if(key==='edit'&&rows.length!==1)continue;
      const b=action(text,()=>{if(!saving&&b.getAttribute('aria-pressed')!=='true')render(key);});
      b.dataset.mode=key;menu.append(b);
    }
    function render(mode){
      for(const b of menu.children)b.setAttribute('aria-pressed',b.dataset.mode===mode);
      const ticket=++generation,valid=()=>generation===ticket&&dialog.open&&uid===account();
      const move=mode==='move',shared=mode==='edit';
      let target=shared?first:null;
      const fields={},form=node('form'),body=node('div'),error=node('p',null,'work-error');
      const submit=node('button',move?'确认归组':shared?'保存歌曲资料':'建立新歌','primary');
      submit.type='submit';error.setAttribute('role','alert');
      const help=shared?'资料由 '+first.versions+' 份曲谱共享，含未上架版本。修改曲名或补齐艺人后，若同一艺人下只有一首资料兼容的同名歌曲，系统会自动归组。':
        move?'只移动勾选的曲谱，采用目标歌曲的资料。没有剩余版本的旧歌曲资料将被移除。':
        '将选中的曲谱合为一首独立歌曲，即使同名也分开显示。请重新核对歌曲资料。';
      main.replaceChildren(node('p',help+' 原谱文件与上下架状态不变。','work-hint'),form);
      form.append(body);
      const removed=[...new Map(rows.filter(r=>r.work.curated).map(r=>[r.work.id,r.work])).values()]
        .filter(w=>rows.filter(r=>r.work.id===w.id).length===w.versions);
      if(!shared&&removed.length){
        const warning=node('label',null,'work-discard'),ack=node('input');
        ack.type='checkbox';ack.required=true;
        warning.append(ack,node('span','确认移出最后一版时清除原歌曲资料（含关联编号）。涉及 '+removed.map(w=>w.title).join('、')+'，归入目标的资料保留。'));
        form.append(warning);
      }
      form.append(error,submit);
      const pending=new Set();
      async function task(b,fn){
        if(pending.size||saving||!valid())return;
        pending.add(b);b.disabled=submit.disabled=true;error.textContent='';
        try{await fn();}
        catch(e){if(valid())error.textContent=e.message;}
        finally{pending.delete(b);b.disabled=submit.disabled=false;}
      }
      if(move){
        const search=node('input');search.placeholder='输入歌曲名或艺人';search.maxLength=80;search.value=first.title.slice(0,80);
        search.setAttribute('aria-label','查询目标歌曲');
        const results=node('div',null,'work-results'),picked=node('p');
        const find=action('查找',()=>task(find,async()=>{
          const q=search.value.trim();
          const {items,total}=await request('catalog-admin',{groupWorks:true,q,limit:20});
          if(!valid()||q!==search.value.trim())return;
          results.replaceChildren();
          for(const {work:w,title,author} of items){
            const text=[w.title,w.artists?.map(a=>a.name).join('、')||w.artist,w.album,w.year,w.versions+' 版','示例谱 '+title+' · '+author].filter(Boolean).join(' · ');
            const b=action(text,()=>{
              target=w;
              picked.textContent='目标歌曲 · '+text;
              for(const r of results.children)r.setAttribute('aria-pressed',r===b);
            });
            b.disabled=rows.every(r=>r.work.id===w.id);results.append(b);
          }
          if(!total||total>items.length)results.append(node('p',total?'仅列出前 20 首，请缩小检索范围。':'没有找到匹配的歌曲'));
        }));
        search.oninput=()=>{target=null;picked.textContent='';results.replaceChildren();};
        search.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();find.click();}};
        const bar=node('div',null,'work-ops');bar.append(search,find);
        body.append(bar,results,picked);
      }else{
        const grid=node('div',null,'work-fields'),mb=node('details');
        mb.append(node('summary','MusicBrainz · 关联音乐资料'));
        body.append(grid,mb);
        const data=shared?first:{title:rows[0].title,artist:rows[0].author};
        for(const [k,text] of Object.entries(labels)){
          const label=node('label',text),input=node('input');
          fields[k]=input;input.name=k;input.value=data[k]??'';
          input.required=k==='title'||k==='artist';
          input.maxLength=({year:4,tonic:24,artist:100})[k]||150;
          if(k==='year')input.pattern='[0-9]{4}';
          if(k==='bpm'){input.type='number';input.min=1;input.max=1000;}
          if(mbTypes[k])input.placeholder='粘贴 '+mbTypes[k]+' 网址或 MBID';
          label.append(input);(mbTypes[k]?mb:grid).append(label);
        }
        if(Array.isArray(first.artists)){
          const guests=fields.guests=node('textarea');
          guests.rows=2;guests.maxLength=1515;
          guests.value=shared?first.artists.slice(1).map(a=>a.name).join('\n'):'';
          guests.placeholder='每行一位，按署名顺序填写，不重复填写主艺人';
          const label=node('label','合作艺人 · 可选','work-search-label');
          label.append(guests);mb.before(label);
        }
        const tags=fields.searchTags=node('textarea');
        tags.name='searchTags';tags.rows=2;tags.maxLength=2048;
        tags.value=shared?(first.searchTags||[first.alias]).filter(Boolean).join('，'):'';
        tags.placeholder='例如 未闻花名，花名未闻，Anohana';
        const tagLabel=node('label','关联标签','work-search-label');
        const help=node('p','同一首歌的所有版本共享。普通搜索可匹配，玩家看不到关联标签列表。多个别名、作品名用逗号或换行分隔。');
        const chips=node('div',null,'work-chips');
        function drawTags(){
          const values=new Map();
          for(const s of tags.value.split(/[,，;；\r\n]+/u)){
            const t=s.trim().replace(/\s+/gu,' '),k=t.normalize('NFKC').toLowerCase();
            if(t&&!values.has(k))values.set(k,t);
          }
          tags.setCustomValidity(values.size>64?'每首歌最多 64 个关联标签。':[...values.values()].some(t=>t.length>150)?'每个标签最多 150 个字符。':'');
          chips.replaceChildren();
          for(const [key,t] of values){
            const chip=action(t+' ×',()=>{
              values.delete(key);tags.value=[...values.values()].join('，');drawTags();tags.focus();
            });
            chip.setAttribute('aria-label','删除关联标签 '+t);chips.append(chip);
          }
        }
        tags.oninput=drawTags;drawTags();
        tagLabel.append(tags);mb.before(tagLabel,help,chips);
        const link=external('在 MusicBrainz 搜索作品 ↗','');
        const updateLink=()=>{link.href='https://musicbrainz.org/search?type=work&method=indexed&query='+encodeURIComponent(fields.title.value.trim());};
        fields.title.oninput=updateLink;updateLink();
        mb.append(node('p',musicEnabled?'在线查询会发送歌名与艺人或实体编号。核对候选后填入，保存才生效。':'未启用在线查询。可以手工粘贴网址或编号。'),link);
        if(musicEnabled){
          const choices=node('div',null,'work-results');
          const lookup=async params=>(await request('music-match',{account:uid,...params})).candidate;
          const offer=c=>{
            if(!valid())return;
            choices.replaceChildren();
            const pairs=Object.entries(c).filter(([k,v])=>fields[k]&&v);
            for(const [k,v] of pairs)choices.append(node('div',labels[k]+' · '+v));
            choices.append(action('将以上字段填入表单',()=>{
              for(const [k,v] of pairs)fields[k].value=v;
              updateLink();choices.replaceChildren(node('p','已填入，请检查其余字段和编号是否一致。'));
            }));
          };
          const match=action('查录音',()=>task(match,async()=>{
            const {items}=await request('music-match',{account:uid,title:fields.title.value.trim(),artist:fields.artist.value.trim()});
            if(!valid())return;
            choices.replaceChildren(node('p',items.length?'选择录音查看详情':'没有匹配录音'));
            for(const c of items){
              const b=action([c.title,c.artist,c.album,c.year,c.note].filter(Boolean).join(' · '),
                ()=>task(b,async()=>offer(await lookup({recordingMbid:c.recordingMbid}))));
              choices.append(b);
            }
          }));
          const credits=action('按作品编号查词曲',()=>task(credits,async()=>{
            const mbid=parseId('mbid',fields.mbid.value.trim());
            if(!mbid)throw Error('请先填写作品编号');
            offer(await lookup({mbid}));
          }));
          const bar=node('div',null,'work-ops');bar.append(match,credits);mb.append(bar,choices);
        }
      }
      form.onsubmit=async e=>{
        e.preventDefault();
        if(saving||pending.size||!valid())return;
        error.textContent='';
        const close=dialog.querySelector('[data-close]');
        try{
          if(move&&!target)throw Error('请先查找并选择目标歌曲');
          if(!move&&!Array.isArray(first.searchTags))throw Error('保存关联标签需要飞牛后端 0.13.0，请升级后重试。');
          const profile={};
          for(const [k,input] of Object.entries(fields)){
            const v=input.value.trim();
            profile[k]=k==='guests'?v.split(/\r?\n/u).map(s=>s.trim()).filter(Boolean):mbTypes[k]?parseId(k,v):k==='bpm'&&v?Number(v):v;
          }
          saving=submit.disabled=close.disabled=true;
          const items=rows.map(({id,revision})=>({id,revision}));
          const {affected,grouping}=await request('catalog-work',{account:uid,mode,items,workId:target?.id,revision:target?.revision,profile});
          if(valid()){clear();await saved(grouping==='merged'?'已将 '+affected+' 份曲谱归入同名歌曲':grouping==='conflict'?'已保存歌曲资料，归组需人工核对，已保留独立分组':(shared?'已更新歌曲资料':'已更新歌曲归组')+' · '+affected+' 份曲谱');}
        }catch(e){if(valid())error.textContent=e.message;}
        finally{saving=submit.disabled=close.disabled=false;}
      };
    }
    render(rows.length===1?'edit':'move');
    open('work-edit');
  }
  return {edit,clear};
}
