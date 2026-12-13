import {maxExtra,validateExtra} from './edition.js';
import {keyName} from './keys.js';
import {parseLabel} from './chords.js';

const el=id=>document.getElementById('review-'+id);
const at=(list,i)=>list.findLast(item=>item.start<=i);
function replace(list,start,item){
  const idx=list.findIndex(x=>x.start===start);
  if(idx>=0)list.splice(idx,1);
  if(item)list.push({...item,start});
  list.sort((a,b)=>a.start-b.start);
}
function field(label,value){
  const input=document.createElement('input');
  input.setAttribute('aria-label',label);
  input.value=value;
  return input;
}
export function reviewEditor({start,commit,reset}){
  const dialog=el('box'),rows=el('chords'),key=el('key'),section=el('section');
  let ctx,data,i,unit,busy=false;
  const problem=message=>{el('error').textContent=message;};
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
      return {name,start:tick(a),end:tick(b)};
    }).sort((a,b)=>a.start-b.start);
    for(const [n,s] of spans.entries()){
      if(s.start<0 || s.end<=s.start || s.end>bar.duration)throw Error('请检查拍位，止拍应大于起拍且不超过小节末。');
      if(n && spans[n-1].end>s.start)throw Error('和弦的拍位有重叠，请调整起拍和止拍。');
    }
    const [f,m]=key.value.split(':');
    replace(data.keys,i,f==='same'?null:{fifths:f==='unknown'?null:+f,minor:m==='1'});
    const name=section.value.trim();
    replace(data.sections,i,name?{name}:null);
    bar.spans=spans.filter(s=>s.name);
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
  dialog.onclose=()=>{ctx=data=null;};
  el('open').onclick=()=>{
    try{
      ctx=start();
      if(!ctx)return;
      data=ctx.draft;
      el('info').textContent=(ctx.fixed?'已精校 · 不再自动识别':'请核对自动分析结果')+' · 共 '+ctx.bars.length+' 小节，按原调编辑。';
      el('reset').hidden=!ctx.canReset;
      el('save').hidden=el('import').hidden=!ctx.editable;
      el('info').textContent=ctx.scope+' · '+el('info').textContent;
      el('help').textContent=ctx.editable?
        (ctx.ref?.band?'保存后所有队员可见。':'')+'只保存精校数据，原谱保持不变。再次保存将覆盖当前标注。':
        '仅可导出标注。若要保存自己的修改，请下载原谱并在个人曲库导入 JSON。';
      display(ctx.index);
      dialog.showModal();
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
      display(i);
      el('help').textContent='已载入整首标注，点击保存精校后生效。';
    }catch(err){problem(err instanceof SyntaxError?'无法解析 JSON 文件。':err.message);}
  };
  async function submit(action){
    if(busy||!ctx)return;
    const active=ctx;
    try{
      if(action!=='reset')read();
      busy=true;
      dialog.inert=true;
      if(action==='reset')await reset(ctx);
      else await commit(ctx,action==='export');
      if(active===ctx && action!=='export')dialog.close();
      else if(active===ctx)problem('');
    }catch(e){problem(e.message);}
    finally{busy=false;dialog.inert=false;}
  }
  el('save').onclick=()=>submit('save');
  el('export').onclick=()=>submit('export');
  el('reset').onclick=()=>{
    if(confirm('删除'+ctx.scope+'的整首精校数据并恢复自动分析？此操作无法撤销。'))submit('reset');
  };
}
