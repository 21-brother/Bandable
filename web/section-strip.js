import {analyseSections} from './sections.js';

const el=id=>document.getElementById(id);
const families=[
  [/前奏|intro|开头/i,'intro'],[/预副歌|pre.?chorus/i,'bridge'],[/副歌|chorus|refrain/i,'chorus'],
  [/主歌|verse/i,'verse'],[/独奏|solo/i,'solo'],[/间奏|桥段|bridge|interlude/i,'bridge'],[/尾奏|outro|ending/i,'outro']
];
const themes=['verse','chorus','solo','bridge','intro','outro'];

export function mountSections(score,harmony,{stored,save,seek,loop,melody,fixed}) {
  const {sections,source,density}=fixed??analyseSections(score,harmony,melody);
  const count=density.length;
  const strip=el('section-strip');
  let items,active=null,bar=0,buttons=[];
  const toIndex=i=>items[i+1]?.start??count;
  const activeIndex=()=>items.findLastIndex(s=>s.start<=bar);
  let anchor=null,drag,frame,suppressClick=false;
  function paint(first,last,looping,preview=false) {
    const whole=first===0 && last===count;
    el('whole-song').setAttribute('aria-pressed',whole);
    el('repeat-section').setAttribute('aria-pressed',looping);
    el('repeat-section').querySelector('span').textContent=looping?'取消循环':'循环';
    el('selection-summary').textContent=looping?(first+1)+'–'+last+' 小节': '拖选连续段落循环';
    strip.classList.toggle('has-range',looping || preview);
    buttons.forEach((button,i)=>{
      const selected=items[i].start<last && toIndex(i)>first;
      button.setAttribute('aria-pressed',selected);
      button.classList.toggle('range-start',selected && items[i].start<=first);
      button.classList.toggle('range-end',selected && toIndex(i)>=last);
    });
  }
  function syncLoop() {
    if(drag) return;
    const enabled=el('loop').checked;
    paint(enabled?+el('loop-from').value-1:0,enabled?+el('loop-to').value:count,enabled);
  }
  function select(a,b) {
    const first=items[Math.min(a,b)].start;
    anchor=a;
    loop(first,toIndex(Math.max(a,b)));
    seek(first);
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
      paint(items[Math.min(a,end)].start,toIndex(Math.max(a,end)),true,true);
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
  function draw(custom) {
    items=custom??sections;
    active=null;
    el('section-source').textContent=custom?'手动':source;
    anchor=null;
    const peak=density.reduce((a,b)=>Math.max(a,...b),1);
    const kinds=[...new Set(items.map(part=>part.kind))];
    buttons=items.map(({name,kind,start},i)=>{
      const end=toIndex(i);
      const btn=document.createElement('button');
      btn.className='segment '+(families.find(([pattern])=>pattern.test(kind))?.[1]??themes[kinds.indexOf(kind)%themes.length]);
      btn.style.flexGrow=end-start;
      btn.title=name+' · 第 '+(start+1)+'–'+end+' 小节';
      btn.setAttribute('aria-label','循环'+btn.title);
      btn.title+=' · 拖动或 Shift 点击选择连续段落';
      const label=document.createElement('b'),range=document.createElement('small');
      label.textContent=name;
      range.textContent=(start+1)+'–'+end;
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
  el('whole-song').onclick=()=>{
    anchor=null;
    loop(null);
    seek(0);
  };
  el('repeat-section').onclick=()=>{
    if(el('loop').checked) {anchor=null;loop(null);}
    else {loop(0,count);seek(0);}
  };

  const editor=el('section-editor'),rows=el('section-rows');
  function addRow(start,name) {
    const row=document.createElement('div');
    row.className='section-row';
    const at=document.createElement('input'),title=document.createElement('input'),remove=document.createElement('button');
    const first=!rows.childElementCount;
    Object.assign(at,{type:'number',min:first?1:2,max:count,required:true,value:start+1,readOnly:first});
    at.setAttribute('aria-label','起始小节');
    Object.assign(title,{type:'text',value:name,required:true,maxLength:40});
    title.setAttribute('aria-label','段落名称');
    Object.assign(remove,{type:'button',textContent:'×',disabled:first,title:'删除段落'});
    remove.setAttribute('aria-label','删除段落');
    remove.onclick=()=>row.remove();
    row.append(at,title,remove);
    rows.append(row);
    return title;
  }
  function fill(parts) {
    rows.replaceChildren();
    el('section-error').textContent='';
    for (const {start,name} of parts) addRow(start,name);
  }
  el('edit-sections').onclick=()=>{fill(items); editor.showModal();};
  el('close-sections').onclick=()=>editor.close();
  el('restore-sections').onclick=()=>fill(sections);
  el('add-section').onclick=()=>{
    const starts=new Set([...rows.children].map(row=>Number(row.children[0].value)-1));
    let start=bar;
    while (starts.has(start) && start<count) start++;
    if (start===count) {start=1;while (starts.has(start)) start++;}
    if (start>=count) {el('section-error').textContent='每个小节都已有段落。';return;}
    addRow(start,'新段落').select();
  };
  el('section-form').onsubmit=event=>{
    event.preventDefault();
    const draft=[...rows.children].map(({children})=>{
      const name=children[1].value.trim();
      return {start:Number(children[0].value)-1,name,kind:name.replace(/\s*\d+$/,'')};
    }).sort((a,b)=>a.start-b.start);
    if (draft.some((part,i)=>!part.name || draft[i-1]?.start===part.start)) {
      el('section-error').textContent='请填写段落名称，并检查是否有重复的起始小节。';
      return;
    }
    const original=draft.length===sections.length && draft.every((p,i)=>p.start===sections[i].start && p.name===sections[i].name);
    const custom=original?null:draft;
    if (el('loop').checked) loop(null);
    save(custom);
    draw(custom);
    editor.close();
  };
  const valid=Array.isArray(stored) && stored[0]?.start===0 && stored.every((s,i)=>
    typeof s?.name==='string' && s.name && Number.isInteger(s.start) && s.start<count && (!i || s.start>stored[i-1].start));
  draw(valid?stored:null);
  function dispose() {
    editor.close();
    cancelDrag();
    strip.onpointermove=strip.onpointerup=strip.onpointercancel=strip.onlostpointercapture=null;
    strip.replaceChildren();
    rows.replaceChildren();
    el('section-form').onsubmit=null;
    for (const id of ['sections-toggle','whole-song','repeat-section','edit-sections','close-sections','add-section','restore-sections']) el(id).onclick=null;
  }
  return {update,syncLoop,reveal,dispose,snapshot:()=>({sections:items,density})};
}
