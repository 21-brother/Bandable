import {keyName} from './keys.js';
import {parseLabel,positionAt} from './chord-display.js';

const el=id=>document.getElementById('brush-'+id);
const at=(keys,i)=>keys.findLast(k=>k.start<=i);
const same=(a,b)=>a?.minor===b.minor&&a.fifths===b.fifths;

// Return only the changed interval. Keep the original chord on either side
// of a stroke, and the original key after the end of a key selection.
export function paintSpan(spans,start,end,name){
  const next=[];
  for(const s of spans){
    if(s.end<=start||s.start>=end){next.push(s);continue;}
    if(s.start<start)next.push({...s,end:start});
    if(s.end>end)next.push({...s,start:end});
  }
  if(name)next.push({name,start,end});
  const merged=[];
  for(const span of next.sort((a,b)=>a.start-b.start)){
    const prev=merged.at(-1);
    if(prev?.name===span.name&&prev.end===span.start)prev.end=span.end;
    else merged.push({...span});
  }
  return merged;
}
export function paintKeys(keys,start,last,count,key){
  const result=keys.filter(k=>k.start<start);
  const push=k=>{if(!same(result.at(-1),k))result.push(k);};
  push({...key,start,inferred:false});
  if(last+1<count)push({...at(keys,last+1),start:last+1});
  for(const k of keys)if(k.start>last+1)push(k);
  return result;
}

export function createBrush(ctx,{read,display,problem}){
  const host=el('score'),layer=el('layer'),view=el('window'),data=ctx.draft;
  const palette=el('palette'),key=el('key'),grid=el('grid'),track=el('track');
  const undo=[],redo=[],cells=new Map(),buttons=new Map();
  let api,active=ctx.index,tool='select',symbol='',drag,focus=true;
  function select(mode,value=''){
    tool=mode;symbol=value;
    for(const [name,b] of buttons)b.setAttribute('aria-pressed',tool==='chord'&&name===value);
    for(const name of ['select','erase','tonic'])el(name).setAttribute('aria-pressed',tool===name);
    layer.classList.toggle('painting',mode!=='select');
    grid.disabled=mode==='tonic';
    el('hint').textContent=mode==='select'?'点小节定位，选笔刷后直接拖刷。':
      mode==='tonic'?'按小节刷调性，选区外保持原调。':(mode==='erase'?'擦除和弦':'当前笔刷 · '+value)+'　点击或拖动涂写';
  }
  function add(name){
    if(!name||buttons.has(name))return;
    const b=document.createElement('button');
    b.textContent=name;b.type='button';b.title='使用 '+name+' 笔刷';
    b.onclick=()=>select('chord',name);
    buttons.set(name,b);palette.append(b);
  }
  palette.replaceChildren();
  const counts=new Map();
  for(const bar of data.timeline)for(const s of bar.spans)counts.set(s.name,(counts.get(s.name)||0)+1);
  for(const [name] of [...counts].sort((a,b)=>b[1]-a[1]).slice(0,10))add(name);
  for(const name of ['C','Dm','Em','F','G','Am'])if(buttons.size<8)add(name);
  el('name').value='';
  el('add').onclick=()=>{
    const name=parseLabel(el('name').value,true);
    if(!name)return problem('输入和弦名称，例如 Dm7 或 G/B。');
    add(name);select('chord',name);problem('');el('name').value='';palette.scrollLeft=palette.scrollWidth;
  };
  el('name').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();el('add').click();}};
  el('select').onclick=()=>select('select');
  el('erase').onclick=()=>select('erase');
  el('tonic').onclick=()=>select('tonic');
  key.replaceChildren(new Option('未确定','unknown'));
  for(const minor of [false,true])for(let fifths=-7;fifths<=7;fifths++)
    key.add(new Option(keyName({minor,fifths}),fifths+':'+Number(minor)));
  const initial=at(data.keys,active);
  key.value=initial.fifths===null?'unknown':initial.fifths+':'+Number(initial.minor);
  key.onchange=()=>select('tonic');
  grid.value='bar';
  select('select');
  function history(){
    el('undo').disabled=!undo.length;el('redo').disabled=!redo.length;
  }
  function refresh(start,last){
    for(let i=start;i<=last;i++){
      const c=cells.get(i);if(!c)continue;
      const {node,bounds}=c,{duration,spans}=data.timeline[i];
      node.replaceChildren();
      const label=document.createElement('small');
      label.textContent=(i+1)+' · '+keyName(at(data.keys,i)).replace(' 大调','').replace(' 小调','m');
      node.append(label);
      for(const s of spans){
        const left=positionAt(bounds,s.start,duration),right=positionAt(bounds,s.end,duration);
        const badge=document.createElement('b');
        badge.textContent=s.name;
        badge.style.left=left-bounds.lineAlignedBounds.x+'px';
        badge.style.width=Math.max(1,right-left)+'px';
        node.append(badge);
      }
      node.title='第 '+(i+1)+' 小节 · '+keyName(at(data.keys,i))+' · '+spans.map(s=>s.name).join(' / ');
    }
  }
  function current(i,reveal=false){
    cells.get(active)?.node.classList.remove('current');
    active=i;
    const node=cells.get(i)?.node;
    if(!node)return;
    node.classList.add('current');
    if(reveal&&(node.offsetTop<view.scrollTop||node.offsetTop+node.offsetHeight>view.scrollTop+view.clientHeight))
      view.scrollTop=Math.max(0,node.offsetTop-24);
  }
  function render(){
    if(!api)return;
    cells.clear();layer.replaceChildren();
    for(const system of api.boundsLookup?.staffSystems??[])for(const bounds of system.bars){
      const i=bounds.index,node=document.createElement('div');
      const {x,y,w,h}=bounds.lineAlignedBounds;
      node.dataset.bar=i;
      Object.assign(node.style,{left:x+'px',top:(y-20)+'px',width:w+'px',height:(h+45)+'px'});
      cells.set(i,{node,bounds});layer.append(node);
    }
    refresh(0,data.timeline.length-1);current(active,focus);focus=false;
  }
  function snapshot(start,last,keys){
    return {start,last,keys:keys?data.keys.slice():null,spans:keys?null:data.timeline.slice(start,last+1).map(b=>b.spans.slice())};
  }
  function revert(from,to){
    if(!from.length)return;
    try{
      read();
      const item=from.pop(),{start,last,keys,spans}=item;
      to.push(snapshot(start,last,keys));
      if(keys)data.keys=keys;
      else spans.forEach((s,n)=>{data.timeline[start+n].spans=s;});
      refresh(start,last);display(start);history();
    }catch(e){problem(e.message);}
  }
  el('undo').onclick=()=>revert(undo,redo);
  el('redo').onclick=()=>revert(redo,undo);
  history();
  function point(e){
    const node=document.elementFromPoint(e.clientX,e.clientY)?.closest('[data-bar]');
    if(!node||node.parentElement!==layer)return;
    const i=+node.dataset.bar,{duration}=data.timeline[i];
    if(!duration)return;
    if(tool==='tonic'||grid.value==='bar')return {i,from:0,to:duration};
    const step=3840/ctx.bars[i].timeSignatureDenominator/(grid.value==='half'?2:1);
    const x=e.clientX-layer.getBoundingClientRect().left;
    const {bounds}=cells.get(i);
    let start=0;
    while(start+step<duration&&positionAt(bounds,start+step,duration)<=x)start+=step;
    return {i,from:start,to:Math.min(start+step,duration)};
  }
  function range(){
    const {a,b}=drag;
    return a.i<b.i||a.i===b.i&&a.from<=b.from?[a,b]:[b,a];
  }
  function highlight(){
    const [a,b]=range();
    for(const n of drag.highlights)n.remove();
    drag.highlights=[];
    for(let i=a.i;i<=b.i;i++){
      const c=cells.get(i);if(!c)continue;
      const {duration}=data.timeline[i];
      const x=t=>positionAt(c.bounds,t,duration)-c.bounds.lineAlignedBounds.x;
      const left=x(i===a.i?a.from:0),right=x(i===b.i?b.to:duration);
      const mark=document.createElement('i');
      Object.assign(mark.style,{left:left+'px',width:(right-left)+'px'});
      c.node.append(mark);drag.highlights.push(mark);
    }
  }
  function cancel(){
    if(drag)for(const n of drag.highlights)n.remove();
    drag=null;
  }
  layer.onpointerdown=e=>{
    if(e.button!==0||!e.isPrimary)return;
    const a=point(e);if(!a)return;
    try{read();}catch(err){return problem(err.message);}
    if(tool==='select'){display(a.i);return;}
    e.preventDefault();layer.setPointerCapture(e.pointerId);
    drag={a,b:a,id:e.pointerId,highlights:[]};highlight();
  };
  layer.onpointermove=e=>{
    if(e.pointerId!==drag?.id)return;
    const p=point(e);
    if(p&&(p.i!==drag.b.i||p.from!==drag.b.from)){drag.b=p;highlight();}
  };
  layer.onpointercancel=layer.onlostpointercapture=cancel;
  layer.onpointerup=e=>{
    if(e.pointerId!==drag?.id)return;
    drag.b=point(e)??drag.b;
    const [a,b]=range();cancel();
    undo.push(snapshot(a.i,b.i,tool==='tonic'));if(undo.length>40)undo.shift();
    redo.length=0;
    if(tool==='tonic'){
      const [f,m]=key.value.split(':');
      data.keys=paintKeys(data.keys,a.i,b.i,data.timeline.length,{fifths:f==='unknown'?null:+f,minor:m==='1'});
    }else for(let i=a.i;i<=b.i;i++){
      const bar=data.timeline[i];
      bar.spans=paintSpan(bar.spans,i===a.i?a.from:0,i===b.i?b.to:bar.duration,symbol);
    }
    refresh(a.i,b.i);display(a.i);history();
  };
  function mount(){
    const score=ctx.original();
    track.replaceChildren(...score.tracks.map((t,i)=>new Option(t.name||'声部 '+(i+1),i)));
    track.value=String(Math.max(0,ctx.track));
    const root=document.createElement('div');host.replaceChildren(root);
    api=new alphaTab.AlphaTabApi(root,{
      core:{fontDirectory:'/alpha/dist/font/',scriptFile:new URL('/alpha/dist/alphaTab.min.js',location.href).href},
      display:{systemPaddingBottom:56,lastSystemPaddingBottom:60,scale:.94},
      player:{enablePlayer:false,enableUserInteraction:false}
    });
    for(const name of ['ScoreTitle','ScoreArtist','ChordDiagrams','EffectChordNames'])
      api.settings.notation.elements.set(alphaTab.NotationElement[name],false);
    api.postRenderFinished.on(render);
    api.error.on(()=>problem('谱面载入失败，仍可用小节表单校对。'));
    api.updateSettings();
    track.onchange=()=>{focus=true;api.renderTracks([score.tracks[+track.value]]);};
    api.renderScore(score,[+track.value]);
  }
  return {mount,current,refresh,dispose(){
    cancel();api?.destroy();api=null;cells.clear();host.replaceChildren();layer.replaceChildren();
    layer.onpointerdown=layer.onpointermove=layer.onpointerup=layer.onpointercancel=layer.onlostpointercapture=null;
    for(const id of ['add','undo','redo','select','tonic','erase'])el(id).onclick=null;
    key.onchange=track.onchange=el('name').onkeydown=null;
    palette.replaceChildren();
  }};
}
