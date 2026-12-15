import {createBrush} from './brush.js';
import {maxExtra,validateExtra} from './edition.js';
import {keyName} from './keys.js';
import {parseLabel} from './chord-display.js';

const el=id=>document.getElementById('review-'+id);
const at=(list,i)=>list.findLast(item=>item.start<=i);
function replace(list,start,item){
  const idx=list.findIndex(x=>x.start===start);
  if(idx>=0)list.splice(idx,1);
  if(item)list.push({start,...item});
  list.sort((a,b)=>a.start-b.start);
}
function field(label,value){
  const input=document.createElement('input');
  input.setAttribute('aria-label',label);
  input.value=value;
  return input;
}
export function reviewEditor({start,commit,reset,editions,apply,setOfficial}){
  const dialog=el('box'),rows=el('chords'),key=el('key'),section=el('section');
  let ctx,data,i,unit,brush,baseline,busy=false;
  const fingerprint=()=>JSON.stringify(data,(k,v)=>['inferred','kind'].includes(k)?undefined:v);
  const problem=message=>{el('error').textContent=message;};
  const partRows=document.getElementById('section-rows');
  let editingParts=false,original=[];
  function addRow(start,name) {
    const count=ctx.bars.length;
    const row=document.createElement('div');
    row.className='section-row';
    const at=document.createElement('input'),title=document.createElement('input'),remove=document.createElement('button');
    const first=!partRows.childElementCount;
    Object.assign(at,{type:'number',min:first?1:2,max:count,required:true,value:start+1,readOnly:first});
    at.setAttribute('aria-label','起始小节');
    Object.assign(title,{type:'text',value:name,required:true,maxLength:128});
    title.setAttribute('aria-label','段落名称');
    Object.assign(remove,{type:'button',textContent:'×',disabled:first,title:'删除段落'});
    remove.setAttribute('aria-label','删除段落');
    remove.onclick=()=>row.remove();
    row.append(at,title,remove);
    partRows.append(row);
    return title;
  }
  function fill(parts) {
    partRows.replaceChildren();
    problem('');
    for (const {start,name} of parts) addRow(start,name);
  }
  function readParts(){
    const changes=Array.from(partRows.children,({children})=>({
      start:Number(children[0].value)-1,name:children[1].value.trim()
    })).sort((a,b)=>a.start-b.start);
    if(changes[0]?.start!==0||changes.some((s,n)=>!s.name||!Number.isInteger(s.start)||s.start<0||
      s.start>=ctx.bars.length||changes[n-1]?.start===s.start))throw Error('请填写段落名称，起始小节需有效且不能重复。');
    data.sections=changes;
  }
  function switchTo(parts,initial=false){
    if(!ctx||busy||(!initial&&editingParts===parts))return;
    try{
      if(!initial)editingParts?readParts():read();
      editingParts=parts;
      el('parts-tab').setAttribute('aria-pressed',parts);
      el('bars-tab').setAttribute('aria-pressed',!parts);
      el('parts').hidden=!parts;el('bars').hidden=parts;
      if(parts)fill(data.sections);
      else{
        display(i);
        if(!brush){
          brush=createBrush(ctx,{read,display,problem});
          brush.mount();
        }
      }
    }catch(e){problem(e.message);}
  }
  el('parts-tab').onclick=()=>switchTo(true);
  el('bars-tab').onclick=()=>switchTo(false);
  document.getElementById('restore-sections').onclick=()=>fill(original);
  document.getElementById('add-section').onclick=()=>{
    const used=new Set([...partRows.children].map(row=>+row.children[0].value-1));
    let start=i;
    while(used.has(start)&&start<ctx.bars.length)start++;
    if(start===ctx.bars.length){start=1;while(used.has(start))start++;}
    if(start>=ctx.bars.length)return problem('每个小节都已有段落。');
    addRow(start,'新段落').select();
  };
  function beat(tick){return String(+(1+tick/unit).toFixed(6));}
  function row(name,from,to){
    const line=document.createElement('div');
    line.className='review-grid';
    const symbol=field('和弦名称',name),a=field('起拍',beat(from)),b=field('止拍',beat(to));
    symbol.maxLength=40;
    symbol.placeholder='如 Dm7';
    for(const input of [a,b]){
      input.type='number';input.step='any';input.min='1';
    }
    const remove=document.createElement('button');
    remove.setAttribute('aria-label','删除和弦');
    remove.textContent='×';
    remove.onclick=()=>line.remove();
    line.append(symbol,a,b,remove);
    rows.append(line);
    return symbol;
  }
  function display(index){
    i=index;
    const bar=ctx.bars[i],{duration,spans}=data.timeline[i];
    unit=3840/bar.timeSignatureDenominator;
    el('bar').value=i+1;
    el('bar').max=ctx.bars.length;
    el('prev').disabled=i===0;
    el('next').disabled=i===ctx.bars.length-1;
    el('meter').textContent=bar.timeSignatureNumerator+'/'+bar.timeSignatureDenominator+' 拍';
    const point=at(data.keys,i),part=at(data.sections,i);
    key.replaceChildren();
    if(i)key.add(new Option('沿用 '+keyName(at(data.keys,i-1)),'same'));
    key.add(new Option('未确定','unknown'));
    for(const minor of [false,true])for(let fifths=-7;fifths<=7;fifths++)
      key.add(new Option(keyName({minor,fifths}),fifths+':'+Number(minor)));
    key.value=point.start!==i?'same':point.fifths===null?'unknown':point.fifths+':'+Number(point.minor);
    section.value=part.start===i?part.name:'';
    section.placeholder=i?'沿用 '+at(data.sections,i-1).name:'请输入段落名';
    el('beats').textContent='第 1 拍开始，第 '+beat(duration)+' 拍为小节末。可填半拍，留空区间不标和弦。';
    rows.replaceChildren();
    for(const s of spans)row(s.name,s.start,s.end);
    brush?.current(i,true);
    problem('');
  }
  function read(){
    if(!i && !section.value.trim())throw Error('第 1 小节需要段落名称。');
    const bar=data.timeline[i];
    const spans=Array.from(rows.children,({children:[input,a,b]})=>{
      const name=parseLabel(input.value,true);
      if(name===null)throw Error('请填写和弦名称，或删除空行。');
      const tick=x=>{
        if(!x.value || !Number.isFinite(+x.value))throw Error('请填写起拍和止拍。');
        const value=(+x.value-1)*unit;
        return Math.abs(value-bar.duration)<.005?bar.duration:Math.round(value);
      };
      return {start:tick(a),end:tick(b),name};
    }).sort((a,b)=>a.start-b.start);
    for(const [n,s] of spans.entries()){
      if(s.start<0 || s.end<=s.start || s.end>bar.duration)throw Error('请检查拍位，止拍应大于起拍且不超过小节末。');
      if(n && spans[n-1].end>s.start)throw Error('和弦的拍位有重叠，请调整起拍和止拍。');
    }
    const [f,m]=key.value.split(':');
    const old=at(data.keys,i);
    replace(data.keys,i,f==='same'?null:{fifths:f==='unknown'?null:+f,minor:m==='1'});
    const name=section.value.trim();
    replace(data.sections,i,name?{name}:null);
    bar.spans=spans.filter(s=>s.name);
    const now=at(data.keys,i);
    brush?.refresh(i,old.fifths===now.fifths&&old.minor===now.minor?i:(data.keys.find(k=>k.start>i)?.start??data.timeline.length)-1);
  }
  function move(n){
    try{
      if(!Number.isInteger(n)||n<0||n>=data.timeline.length)throw Error('小节号超出范围。');
      read();display(n);
    }catch(e){problem(e.message);el('bar').value=i+1;}
  }
  el('prev').onclick=()=>move(i-1);
  el('next').onclick=()=>move(i+1);
  el('bar').onchange=e=>move(+e.target.value-1);
  el('bar').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();e.target.blur();}};
  el('add').onclick=()=>{
    const duration=data.timeline[i].duration;
    let from=0;
    if(rows.lastChild){
      const [,a,b]=rows.lastChild.children;
      const end=(+b.value-1)*unit;
      from=end;
      if(end>=duration-.005){
        from=Math.round(((+a.value-1)*unit+duration)/2);
        b.value=beat(from);
      }
    }
    row('',from,duration).focus();
  };
  el('close').onclick=()=>dialog.close();
  dialog.onclose=()=>{
    brush?.dispose();brush=null;
    ctx=data=baseline=null;
  };
  function confirmOfficial(ctx,mode){
    const change=mode==='remove'?'撤销官方精校，恢复原谱和自动分析':
      mode==='sections'?'仅将当前段落设为官方精校，和弦与调性按原谱或自动分析显示':'将当前段落、和弦和调性设为官方精校';
    const replace=mode!=='remove'&&(ctx.official.extra||ctx.official.sections)?'将替换已有官方精校。':'';
    return confirm('《'+ctx.title+'》'+change+'？'+replace+'对打开此版本的用户生效，已有个人精校优先。');
  }
  function share(write){
    if(!ctx||busy)return;
    try{
      editingParts?readParts():read();
      const source=ctx;
      editions({write,sha:ctx.sha256,account:ctx.account,title:ctx.title,
        adopt:source.staff?async extra=>{
          if(ctx!==source||!confirmOfficial(source,'full'))return false;
          if(fingerprint()!==baseline&&!confirm('关闭编辑窗口将放弃未保存的修改，继续吗？'))return false;
          await setOfficial(source,'full',validateExtra(extra,source.sha256,source.bars));
          dialog.close();return true;
        }:null,
        publish:input=>commit(source,false,false,{...input,base:source.digest??null}),
        done:()=>dialog.close(),
        apply(extra,author){
          if(ctx!==source)throw Error('曲谱已变化，请重新选择');
          if(fingerprint()!==baseline&&!confirm('应用将替换本次未保存的修改，已保存的个人精校不变。继续吗？'))return false;
          apply(source,extra,author);dialog.close();return true;
        }
      });
    }catch(e){problem(e.message);}
  }
  el('community').onclick=()=>share(false);
  el('publish').onclick=()=>share(true);
  el('open').onclick=()=>{
    try{
      ctx=start();
      if(!ctx)return;
      data=ctx.draft;i=ctx.index;
      baseline=fingerprint();
      original=data.sections.map(s=>({...s}));
      el('community').hidden=!ctx.community;
      el('publish').hidden=!ctx.community||!ctx.ref?.account||!ctx.editable;
      el('title').textContent='精校 · '+ctx.title;
      el('info').textContent=(ctx.fixed?'已精校 · 不再自动识别':'请核对自动分析结果')+' · 共 '+ctx.bars.length+' 小节，按原调编辑。';
      const defaults=!!(ctx.official?.extra||ctx.official?.sections);
      el('official').hidden=!ctx.staff;
      el('official').value='';
      el('official').querySelector('[value="remove"]').hidden=!defaults;
      el('reset').textContent=defaults?'恢复默认标注':'恢复自动分析';
      el('reset').hidden=!ctx.canReset;
      el('save').hidden=!ctx.editable;
      el('cloud').hidden=!ctx.personalCopy;
      el('import').hidden=!ctx.editable&&!ctx.personalCopy;
      el('save').textContent=ctx.ref?.band?'保存到乐队':ctx.ref?.account?'保存到个人云':'保存到本机';
      el('info').textContent=(ctx.guestCopy?'本机访客记录':ctx.scope)+' · '+el('info').textContent;
      el('help').textContent=ctx.offlineReview?'暂时无法同步，可先导出精校，稍后重新打开原谱。':ctx.ref?.account?'仅上传曲名和标注，下次打开同一份原谱时自动应用。':
        ctx.ref?.band&&ctx.editable?'保存到乐队后所有队员可见。另存到个人云可在个人曲库使用。':
        ctx.editable?'访客精校只保存在本机。登录后重新打开同一份原谱即可保存到个人云。':
        ctx.personalCopy?'当前共享谱只读。可将标注另存到个人云，原有个人精校将被覆盖。':'当前曲谱只读，可导出精校。';
      if(ctx.officialActive)el('info').textContent=(ctx.official.extra?'官方精校 · 全谱':'官方精校 · 仅段落')+' · 共 '+ctx.bars.length+' 小节';
      el('community').lastChild.textContent='社区精校';
      if(ctx.preview)el('info').textContent='社区精校 · 仅本次应用，保存后将替换对应范围的精校。';
      dialog.showModal();
      switchTo(false,true);
    }catch(e){alert(e.message);}
  };
  el('import').onclick=()=>el('file').click();
  el('file').onchange=async e=>{
    const file=e.target.files[0],active=ctx;
    e.target.value='';
    if(!file||!active||busy)return;
    try{
      if(file.size>maxExtra)throw Error('精校文件不能超过 4 MB。');
      const obj=JSON.parse(await file.text());
      if(active!==ctx||busy)return;
      data=ctx.draft=validateExtra(obj,ctx.sha256,ctx.bars);
      brush?.dispose();brush=null;
      switchTo(editingParts,true);
      el('help').textContent='已载入整首标注，点击保存后生效。';
    }catch(err){problem(err instanceof SyntaxError?'无法读取，请选择导出的精校文件。':err.message);}
  };
  async function submit(action){
    if(busy||!ctx)return;
    const active=ctx;
    try{
      const official=['full','sections','remove'].includes(action);
      if(action!=='reset'&&action!=='remove')editingParts?readParts():read();
      if(official&&(!ctx.staff||!confirmOfficial(ctx,action)))return;
      busy=true;
      dialog.inert=true;
      if(official)await setOfficial(ctx,action);
      else if(action==='reset')await reset(ctx);
      else await commit(ctx,action==='export',action==='cloud');
      if(active===ctx && action!=='export')dialog.close();
      else if(active===ctx)problem('');
    }catch(e){problem(e.message);}
    finally{busy=false;dialog.inert=false;}
  }
  el('official').onchange=e=>{
    const mode=e.target.value;e.target.value='';
    if(mode)submit(mode);
  };
  el('cloud').onclick=()=>{if(confirm('将这份标注另存到个人云？同一原谱已有的个人精校会被覆盖。'))submit('cloud');};
  el('save').onclick=()=>{
    if(!ctx.preview||confirm('将这份社区精校保存到'+ctx.scope+'？该范围内已有的精校会被替换。'))submit('save');
  };
  el('export').onclick=()=>submit('export');
  el('reset').onclick=()=>{
    if(confirm('删除'+(ctx.guestCopy?'当前浏览器':ctx.scope)+'的整首精校数据并恢复默认标注？'+(ctx.ref?.account&&!ctx.guestCopy?'对应的社区发布也会撤回。':'')+'此操作无法撤销。'))submit('reset');
  };
}
