import {analyseSections} from './sections.js';

const el=id=>document.getElementById(id);
const families=[
  [/前奏|intro|开头/i,'intro'],[/预副歌|pre.?chorus/i,'bridge'],[/副歌|chorus|refrain/i,'chorus'],
  [/主歌|verse/i,'verse'],[/独奏|solo/i,'solo'],[/间奏|桥段|bridge|interlude/i,'bridge'],[/尾奏|outro|ending/i,'outro']
];
const themes=['verse','chorus','solo','bridge','intro','outro'];

export function mountSections(score,harmony,{stored,seek,loop,melody,fixed,official}) {
  const {sections,source,density}=fixed??analyseSections(score,harmony,melody,official);
  const count=density.length;
  const strip=el('section-strip');
  let items,active=null,bar=0,buttons=[];
  const toIndex=i=>items[i+1]?.start??count;
  const activeIndex=()=>items.findLastIndex(s=>s.start<=bar);
  let anchor=null,drag,frame,suppressClick=false,pending=null;
  const wholeButton=el('whole-song'),repeat=el('repeat-section'),applySelection=el('loop-selection');
  function range(a,b){
    return {first:items[Math.min(a,b)].start,last:toIndex(Math.max(a,b))};
  }
  function paint(candidate=pending) {
    const looping=el('loop').checked;
    const first=looping?+el('loop-from').value-1:0,last=looping?+el('loop-to').value:count;
    const exact=looping&&el('loop').hasAttribute('data-exact');
    const whole=!exact&&first===0&&last===count;
    const changed=candidate&&(exact||candidate.first!==first||candidate.last!==last);
    const selected=changed?candidate:{first,last};
    const measures=r=>(r.first+1)+(r.last===r.first+1?'':'–'+r.last)+' 小节';
    const current=looping?(whole?'整首循环':(exact?'选区循环 ':'循环 ')+measures({first,last})):'';
    wholeButton.setAttribute('aria-pressed',whole&&!changed);
    repeat.setAttribute('aria-pressed',looping);
    repeat.querySelector('span').textContent=looping?'取消循环':changed?'循环选段':'循环整首';
    repeat.title=looping?'取消'+current:changed?'循环 '+measures(candidate):'从当前位置开始整首循环';
    applySelection.hidden=!(looping&&changed);
    applySelection.title=changed?'切换为循环 '+measures(candidate):'';
    el('selection-summary').textContent=[current,changed?'已选 '+measures(candidate):''].filter(Boolean).join(' · ')||'点击跳转，拖动选段';
    strip.classList.toggle('has-range',!!changed||looping&&!whole);
    strip.classList.toggle('pending-range',!!changed);
    buttons.forEach((button,i)=>{
      const included=items[i].start<selected.last&&toIndex(i)>selected.first;
      button.setAttribute('aria-pressed',included);
      button.classList.toggle('range-start',included&&items[i].start<=selected.first);
      button.classList.toggle('range-end',included&&toIndex(i)>=selected.last);
    });
  }
  function syncLoop(applied=false) {
    if(applied)pending=null;
    if(!drag)paint();
  }
  function select(a,b) {
    anchor=a;
    const next=range(a,b);
    // A seek outside a partial range must release it first. A full loop stays intact.
    if(el('loop').checked&&(el('loop').hasAttribute('data-exact')||next.first<+el('loop-from').value-1||next.first>=+el('loop-to').value))loop(null);
    pending=next;
    seek(next.first);
    paint();
  }
  function confirmSelection(){
    const {first,last}=pending??{first:0,last:count};
    pending=null;
    loop(first,last);
    if(first!==0||last!==count)seek(first);
  }
  function trace() {
    if(!drag) return;
    const box=strip.getBoundingClientRect();
    const x=drag.x;
    const speed=x<box.left+18?-10:x>box.right-18?10:0;
    const before=strip.scrollLeft;
    if(speed) strip.scrollLeft+=speed;
    const offset=x-box.left+strip.scrollLeft;
    let end=buttons.findIndex(b=>b.offsetLeft+b.offsetWidth>=offset);
    if(end<0) end=buttons.length-1;
    const a=drag.a;
    if(end!==drag.b) {
      drag.b=end;
      paint(range(a,end));
    }
    if(before!==strip.scrollLeft) frame=requestAnimationFrame(trace);
  }
  function cancelDrag() {
    cancelAnimationFrame(frame);
    drag=null;
    syncLoop();
  }
  strip.onpointermove=e=>{
    if(drag?.id!==e.pointerId) return;
    if(!drag.moved && Math.abs(e.clientX-drag.start)<5) return;
    drag.moved=true;
    drag.x=e.clientX;
    cancelAnimationFrame(frame);
    trace();
  };
  strip.onpointerup=e=>{
    if(drag?.id!==e.pointerId) return;
    const {a,b,moved}=drag;
    cancelDrag();
    if(moved) {
      suppressClick=true;
      select(a,b);
    }
  };
  strip.onpointercancel=strip.onlostpointercapture=()=>{if(drag) cancelDrag();};
  function update(index,offset=0) {
    bar=index;
    const i=activeIndex();
    if (i<0 || !buttons[i]) return;
    const current=buttons[i],start=items[i].start,end=toIndex(i);
    if (active!==current) {
      active?.removeAttribute('aria-current');
      active=current;
      active.setAttribute('aria-current','true');
      el('section-position').textContent=items[i].name+' · '+(start+1)+'–'+end+' 小节';
      syncLoop();
      reveal();
    }
    const duration=harmony.timeline[bar]?.duration || 1;
    const fraction=(bar-start+Math.min(1,offset/duration))/(end-start);
    current.style.setProperty('--played',(fraction*100).toFixed(2)+'%');
  }
  function reveal() {
    if (drag || !active || !strip.clientWidth) return;
    const x=active.offsetLeft-strip.scrollLeft;
    if (x<0 || x+active.offsetWidth>strip.clientWidth) strip.scrollLeft=active.offsetLeft-8;
  }
  function expand(open) {
    el('sections-toggle').setAttribute('aria-expanded',open);
    strip.hidden=!open;
    reveal();
  }
  const badge=el('section-source');
  const mixed=!fixed&&sections.some(p=>p.inferred);
  let includeGuesses=true;
  function draw(custom) {
    items=custom??(includeGuesses?sections:sections.filter(p=>!p.inferred));
    active=null;
    badge.textContent=custom?'手动':source;
    if(mixed&&!custom){
      const toggle=document.createElement('button');
      toggle.type='button';
      toggle.textContent=includeGuesses?'仅看原标记':'补全段落';
      toggle.onclick=()=>{
        includeGuesses=!includeGuesses;
        draw(null);
        badge.querySelector('button')?.focus?.();
      };
      badge.replaceChildren(toggle);
    }
    anchor=null;pending=null;
    const peak=density.reduce((a,b)=>Math.max(a,...b),1);
    const kinds=[...new Set(items.map(part=>part.kind))];
    buttons=items.map(({name,kind,start},i)=>{
      const end=toIndex(i);
      const btn=document.createElement('button');
      btn.className='segment '+(families.find(([pattern])=>pattern.test(kind))?.[1]??themes[kinds.indexOf(kind)%themes.length]);
      btn.style.flexGrow=end-start;
      const hint=items[i].inferred&&!custom?' · 推测':'';
      btn.title=name+' · 第 '+(start+1)+'–'+end+' 小节'+hint;
      btn.setAttribute('aria-label','跳转到'+btn.title);
      btn.title+=' · 点击跳转，拖动或 Shift 点击连选，再点循环选段';
      const label=document.createElement('b'),range=document.createElement('small');
      label.textContent=name;
      range.textContent=(start+1)+'–'+end+hint;
      const graph=document.createElement('span');
      graph.className='section-density';
      graph.setAttribute('aria-hidden','true');
      // Four samples per measure, binned for long sections.
      const samples=density.slice(start,end).flat();
      const columns=Math.min(48,samples.length);
      for (let n=0;n<columns;n++) {
        const col=document.createElement('i');
        const left=Math.floor(n*samples.length/columns),right=Math.floor((n+1)*samples.length/columns);
        const value=samples.slice(left,right).reduce((sum,v)=>sum+v,0)/(right-left);
        col.style.height=Math.round(1+14*value/peak)+'px';
        graph.append(col);
      }
      btn.append(label,range,graph);
      btn.onpointerdown=e=>{
        if(e.button!==0 || !e.isPrimary) return;
        suppressClick=false;
        drag={id:e.pointerId,a:e.shiftKey && anchor!==null?anchor:i,start:e.clientX};
        btn.setPointerCapture(e.pointerId);
      };
      btn.onclick=e=>{
        if(suppressClick && e.detail) {suppressClick=false;return;}
        select(e.shiftKey && anchor!==null?anchor:i,i);
      };
      return btn;
    });
    strip.replaceChildren(...buttons);
    expand(items.length>1);
    update(bar);
  }

  el('sections-toggle').onclick=()=>expand(strip.hidden);
  wholeButton.onclick=()=>{
    anchor=pending=null;
    if(el('loop').checked&&(el('loop').hasAttribute('data-exact')||+el('loop-from').value!==1||+el('loop-to').value!==count))loop(0,count);
    paint();
  };
  repeat.onclick=()=>{
    if(el('loop').checked){anchor=pending=null;loop(null);}
    else confirmSelection();
  };
  applySelection.onclick=confirmSelection;

  const valid=Array.isArray(stored) && stored[0]?.start===0 && stored.every((s,i)=>
    typeof s?.name==='string' && s.name && Number.isInteger(s.start) && s.start<count && (!i || s.start>stored[i-1].start));
  draw(valid?stored:null);
  function dispose() {
    cancelDrag();
    strip.onpointermove=strip.onpointerup=strip.onpointercancel=strip.onlostpointercapture=null;
    strip.replaceChildren();
    badge.replaceChildren();
    for (const id of ['sections-toggle','whole-song','repeat-section','loop-selection']) el(id).onclick=null;
  }
  return {update,syncLoop,reveal,dispose,snapshot:()=>({sections:items,density})};
}
