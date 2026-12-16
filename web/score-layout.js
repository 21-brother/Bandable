const el=id=>document.getElementById(id);

// Touch screens need a way to select without intercepting normal scrolling.
// In this mode two taps can span different pages. Desktop drag stays native.
export function loopPicker(api,apply,enabled){
  const paper=el('paper'),button=el('pick-loop'),caption=button.querySelector('span');
  let active=false,first=null;
  function set(value){
    active=value;
    first=null;
    button.setAttribute('aria-pressed',value);
    paper.classList.toggle('picking',value);
    caption.textContent=value?'选起点':'框选';
    button.setAttribute('aria-label',value?'选起点':'框选循环');
  }
  const cancel=()=>{if(active)set(false);};
  button.onclick=()=>set(!active&&enabled());
  function press(event){
    if(active&&event.isPrimary&&event.button===0)event.preventDefault();
  }
  // A swipe for scrolling sends pointercancel, so commit only on release.
  function pick(event){
    if(!active||!event.isPrimary||event.button!==0)return;
    if(!enabled())return cancel();

    const surface=paper.querySelector('.at-surface');
    if(!surface)return;
    const box=surface.getBoundingClientRect();
    const beat=api.boundsLookup?.getBeatAtPos(event.clientX-box.left,event.clientY-box.top);
    if(!beat)return;
    if(!first){
      first=beat;
      caption.textContent='选终点';
      button.setAttribute('aria-label','选终点');
      return;
    }
    if(first===beat){
      const cache=api.tickCache;
      const startTick=cache.getBeatStart(beat);
      apply({startTick,endTick:startTick+Math.max(1,beat.playbackDuration-1)});
    }else{
      api.highlightPlaybackRange(first,beat);
      api.applyPlaybackRangeFromHighlight();
      if(api.playbackRange)apply(api.playbackRange);
    }
    cancel();
  }
  paper.addEventListener('pointerdown',press);
  paper.addEventListener('pointerup',pick);
  return {cancel,dispose(){
    cancel();
    button.onclick=null;
    paper.removeEventListener('pointerdown',press);
    paper.removeEventListener('pointerup',pick);
  }};
}

// Resize notation in the renderer so hit testing, looping and overlays use
// the new coordinates. Dragging previews the percentage without re-engraving.
function zoomControls(api,readPref,writePref,render){
  const slider=el('score-zoom'),density=el('score-density'),label=el('zoom-tools');
  const less=el('zoom-less'),more=el('zoom-more'),reset=el('zoom-reset');
  const stretch={compact:.65,normal:1,loose:1.6};
  const pref=readPref('scoreZoom',{});
  slider.value=Number.isFinite(pref.percent)?pref.percent:100;
  density.value=Object.hasOwn(stretch,pref.density)?pref.density:'normal';
  const display=api.settings.display;
  const bottom=display.systemPaddingBottom,last=display.lastSystemPaddingBottom;
  let timer;
  function preview(){
    const value=slider.valueAsNumber;
    label.textContent=value+'%';
    label.setAttribute('aria-label','谱面缩放 '+value+'%，密度'+density.selectedOptions[0].text);
    slider.setAttribute('aria-valuetext',value+'%');
    less.disabled=value<=Number(slider.min);
    more.disabled=value>=Number(slider.max);
    reset.disabled=value===100&&density.value==='normal';
  }
  function apply(){
    const percent=slider.valueAsNumber,scale=percent/100;
    display.scale=scale;
    display.stretchForce=stretch[density.value];
    // Chord badges are placed in CSS pixels below the staff.
    display.systemPaddingBottom=bottom/Math.min(1,scale);
    display.lastSystemPaddingBottom=last/Math.min(1,scale);
    return {percent,density:density.value};
  }
  function commit(){
    preview();
    clearTimeout(timer);
    timer=setTimeout(()=>{
      writePref('scoreZoom',apply());
      render();
    },100);
  }
  less.onclick=()=>{slider.stepDown();commit();};
  more.onclick=()=>{slider.stepUp();commit();};
  slider.oninput=preview;
  density.onchange=slider.onchange=commit;
  reset.onclick=()=>{slider.value=100;density.value='normal';commit();};
  preview();apply();
  return ()=>{
    clearTimeout(timer);
    less.onclick=more.onclick=slider.oninput=slider.onchange=density.onchange=reset.onclick=null;
  };
}

// Keep one renderer and MIDI timeline. A page is a group of complete staff
// systems, so changing page or layout never reloads the score or moves playback.
export function scoreLayout(api,readPref,writePref){
  const saved=readPref('layout','vertical');
  const paper=el('paper'),controls=el('controls'),select=el('score-layout');
  const nav=el('page-turn'),prev=el('score-prev'),next=el('score-next');
  const defaults=api.settings.player.scrollMode;
  let pages=[],byBar=new Map(),page=-1,bar=0,lastX=null,tracks,beat;
  select.value=['vertical','horizontal','pages'].includes(saved)?saved:'vertical';
  function turn(index){
    const target=pages[index];
    if(!target)return;
    page=index;
    paper.style.height=target.height+2+'px';
    paper.scrollTop=target.top;
    prev.disabled=index===0;
    next.disabled=index===pages.length-1;
    el('score-page').textContent=(index+1)+' / '+pages.length;
  }
  prev.onclick=()=>turn(page-1);
  next.onclick=()=>turn(page+1);
  function follow(index,force=false,tick=api.tickPosition){
    bar=index;
    const item=byBar.get(index);
    if(item===undefined)return;
    if(select.value==='pages'){
      if(force||item!==page)turn(item);
    }else if(select.value==='horizontal'){
      // The animated DOM cursor is a frame behind after a seek. Resolve the
      // actual note from the timeline, including when playback is paused.
      beat=api.tickCache?.findBeat(tracks,tick,beat);
      const note=beat?.beat;
      const x=note?.voice.bar.index===index?api.boundsLookup.findBeat(note)?.onNotesX??item.x:item.x;
      if(!force&&x===lastX)return;
      const width=paper.clientWidth;
      const visible=x>=paper.scrollLeft+8&&x<paper.scrollLeft+width*.86;
      if(force||!visible)paper.scrollLeft=Math.max(0,x-width*.17);
      lastX=x;
    }
  }
  let anchor=null;
  function capture(){
    const systems=api.boundsLookup?.staffSystems;
    if(!systems?.length||api.playerState===1)return null;
    if(select.value==='pages')return null;
    if(select.value==='horizontal'){
      const first=systems[0].bars.find(b=>b.realBounds.x+b.realBounds.w>paper.scrollLeft);
      return first?{index:first.index,offset:first.realBounds.x-paper.scrollLeft}:null;
    }
    const top=paper.getBoundingClientRect().top-paper.scrollTop;
    const edge=controls.getBoundingClientRect().bottom;
    if(top>=edge)return null;
    const first=systems.find(s=>top+s.realBounds.y+s.realBounds.h>edge);
    return first?{index:first.bars[0]?.index,offset:top+first.realBounds.y}:null;
  }
  function arrange(){
    // Opening a panel changes the available page height. Keep the first
    // measure of a manually turned page in view across all reflows.
    const keep=api.playerState!==1?pages[page]?.first:undefined;
    pages=[];byBar.clear();lastX=null;beat=null;
    tracks=new Set(api.tracks.map(t=>t.index));
    if(select.value==='vertical')return;
    const systems=api.boundsLookup?.staffSystems??[];
    const height=Math.max(170,window.innerHeight-controls.offsetHeight-52);
    for(const system of systems){
      if(select.value==='horizontal'){
        for(const b of system.bars)byBar.set(b.index,b.realBounds);
        continue;
      }
      const bounds=system.realBounds;
      const bottom=Math.ceil(bounds.y+bounds.h);
      if(!pages.length||bottom-pages.at(-1).top>height){
        pages.push({top:pages.length?Math.floor(bounds.y):0,first:system.bars[0]?.index});
      }
      pages.at(-1).height=bottom-pages.at(-1).top;
      for(const b of system.bars)byBar.set(b.index,pages.length-1);
    }
    if(keep!==undefined&&byBar.has(keep))turn(byBar.get(keep));
    else follow(bar,true);
  }
  function configure(){
    const mode=select.value;
    const horizontal=mode==='horizontal';
    paper.dataset.layout=mode;
    paper.style.height='';
    paper.scrollTop=paper.scrollLeft=0;
    nav.hidden=mode!=='pages';
    byBar.clear();pages=[];page=-1;
    api.settings.display.layoutMode=horizontal?alphaTab.LayoutMode.Horizontal:alphaTab.LayoutMode.Page;
    api.settings.player.scrollMode=mode==='vertical'?defaults:alphaTab.ScrollMode.Off;
  }
  function rendered(){
    arrange();
    const keep=anchor;
    anchor=null;
    if(!keep||api.playerState===1)return;
    if(select.value==='horizontal'){
      const item=byBar.get(keep.index);
      if(item)paper.scrollLeft=item.x-keep.offset;
      return;
    }
    const line=api.boundsLookup?.staffSystems.find(s=>s.bars.some(b=>b.index===keep.index));
    if(line)window.scrollBy(0,paper.getBoundingClientRect().top-paper.scrollTop+line.realBounds.y-keep.offset);
  }
  const disposeZoom=zoomControls(api,readPref,writePref,()=>{
    anchor=capture();
    api.updateSettings();
    api.render();
  });
  select.onchange=()=>{
    anchor=null;
    configure();
    writePref('layout',select.value);
    api.updateSettings();
    api.render();
  };
  configure();
  const resize=new ResizeObserver(()=>{if(select.value==='pages')arrange();});
  resize.observe(controls);
  window.addEventListener('resize',arrange);
  return {arrange:rendered,follow,dispose(){
    disposeZoom();
    resize.disconnect();
    window.removeEventListener('resize',arrange);
    select.onchange=prev.onclick=next.onclick=null;
    delete paper.dataset.layout;
    paper.style.height='';
    paper.scrollTop=paper.scrollLeft=0;
  }};
}
