// The chord legend switches between a list of colors and a clickable
// progression. Scroll the actual overflowing node in either mode.
function mountRail(nav) {
  const host=document.getElementById(nav.dataset.scroll);
  const [prev,next]=nav.children;
  let list,frame,lastWidth=0;
  function update(){
    frame=0;
    const width=list.clientWidth, max=list.scrollWidth-width;
    // Playback can move while analysis is collapsed.
    if(!lastWidth&&width&&list!==host){
      const current=list.querySelector('[aria-current=true]');
      if(current){
        const x=current.getBoundingClientRect().left-list.getBoundingClientRect().left;
        if(x<0||x+current.offsetWidth>width)list.scrollLeft+=x-width/3;
      }
    }
    lastWidth=width;
    // Add the occupied button space back when deciding if both fit.
    const reserved=host.id==='chord-legend'?nav.offsetWidth:0;
    const needsScroll=width>0 && max>reserved+1;
    nav.hidden=!needsScroll;
    prev.disabled=list.scrollLeft<=1;
    next.disabled=list.scrollLeft+list.clientWidth>=list.scrollWidth-1;
  }
  function queue(){
    if(!frame)frame=requestAnimationFrame(update);
  }
  const resize=new ResizeObserver(queue);
  function connect(){
    const target=host.querySelector('.chord-run')??host;
    if(target!==list){
      if(list){
        list.removeEventListener('scroll',queue);
        resize.unobserve(list);
      }
      list=target;
      lastWidth=0;
      list.addEventListener('scroll',queue,{passive:true});
      resize.observe(list);
    }
    if(host.id==='chord-legend'&&list===host)list.scrollLeft=0;
    queue();
  }
  for(const [i,button] of [prev,next].entries())button.onclick=()=>{
    const step=Math.max(80,list.clientWidth*.75);
    list.scrollBy({left:i?step:-step,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
  };
  new MutationObserver(connect).observe(host,{childList:true});
  connect();
  document.fonts.ready.then(queue);
}
document.querySelectorAll('#controls .rail-nav').forEach(mountRail);
const help=document.getElementById('annotation-help');
const hint=document.getElementById('annotation-hint');
help.onclick=()=>{
  hint.hidden=!hint.hidden;
  help.setAttribute('aria-expanded',String(!hint.hidden));
};
