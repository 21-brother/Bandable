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

// Keep one renderer and MIDI timeline. A page is a group of complete staff
// systems, so changing page or layout never reloads the score or moves playback.
export function scoreLayout(api,saved,remember){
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
  function arrange(){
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
        pages.push({top:pages.length?Math.floor(bounds.y):0});
      }
      pages.at(-1).height=bottom-pages.at(-1).top;
      for(const b of system.bars)byBar.set(b.index,pages.length-1);
    }
    follow(bar,true);
  }
  function configure(){
    const mode=select.value;
    const horizontal=mode==='horizontal';
    paper.dataset.layout=mode;
    paper.style.height='';
    paper.scrollTop=paper.scrollLeft=0;
    nav.hidden=mode!=='pages';
    byBar.clear();
    api.settings.display.layoutMode=horizontal?alphaTab.LayoutMode.Horizontal:alphaTab.LayoutMode.Page;
    api.settings.player.scrollMode=mode==='vertical'?defaults:alphaTab.ScrollMode.Off;
  }
  select.onchange=()=>{
    configure();
    remember(select.value);
    api.updateSettings();
    api.render();
  };
  configure();
  const resize=new ResizeObserver(()=>{if(select.value==='pages')arrange();});
  resize.observe(controls);
  window.addEventListener('resize',arrange);
  return {arrange,follow,dispose(){
    resize.disconnect();
    window.removeEventListener('resize',arrange);
    select.onchange=prev.onclick=next.onclick=null;
    delete paper.dataset.layout;
    paper.style.height='';
    paper.scrollTop=paper.scrollLeft=0;
  }};
}
