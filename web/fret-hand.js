// alphaTab model ticks use 960 PPQ. Integrate tempo changes once, including
// changes inside a measure. Do not re-finger a score when the user slows playback.
export function scoreClock(score){
  const points=[{tick:0,ms:0,bpm:score?.tempo>0?score.tempo:120}];
  for(const bar of score?.masterBars??[]){
    for(const a of bar.tempoAutomations??[]){
      if(!(a.value>0))continue;
      const tick=bar.start+(a.ratioPosition||0)*(bar.calculateDuration?.()??bar.length??0);
      if(Number.isFinite(tick))points.push({tick,bpm:a.value});
    }
  }
  points.sort((a,b)=>a.tick-b.tick);
  for(let i=1;i<points.length;i++){
    const last=points[i-1],p=points[i];
    p.ms=last.ms+(p.tick-last.tick)*62.5/last.bpm;
  }
  return tick=>{
    let lo=0,hi=points.length;
    while(lo+1<hi){
      const mid=(lo+hi)>>1;
      if(points[mid].tick<=tick)lo=mid;
      else hi=mid;
    }
    const p=points[lo];
    return p.ms+(tick-p.tick)*62.5/p.bpm;
  };
}

// Estimate how well each four-fret position can cover the next phrase.
// Backward dynamic programming lets a difficult run influence earlier notes.
// A full rest resets the cost and longer intervals allow cheaper preparation.
export function phrasePlan(notes,tuning,capo,maxFret,score){
  const ms=scoreClock(score),frames=[],result=[];
  let end=-Infinity,frame;
  for(const note of notes){
    const tick=note.beat.absolutePlaybackStart;
    if(!frame||frame.tick!==tick){
      const time=ms(tick),gap=end<tick?time-ms(end):0;
      const dt=frame?time-frame.time:Infinity;
      frame={tick,time,gap,dt,urgency:Math.max(0,Math.min(1,(280-dt)/190)),
        pitches:[],frets:[],cost:new Float32Array(Math.max(1,Math.min(127,maxFret)-2))};
      frames.push(frame);
    }
    end=Math.max(end,tick+Math.max(1,note.beat.playbackDuration||1));
    if(!note.isDead&&!note.isTieDestination){
      const pitch=note.calculateRealValue(false,false)-capo;
      const frets=tuning.map(p=>pitch-p).filter(f=>f>=0&&f<=maxFret);
      frame.pitches.push(pitch);
      if(frets.length)frame.frets.push(frets);
    }
    result.push(frame);
  }
  for(let i=frames.length-1;i>=0;i--){
    const {frets,cost}=frames[i],next=frames[i+1];
    const prev=frames[i-1],pitches=frames[i].pitches;
    frames[i].repeat=pitches.length>1&&prev?.pitches.length===pitches.length&&pitches.every((p,j)=>p===prev.pitches[j]);
    frames[i].prepare=next?.urgency??0;
    // Two linear passes compute the cheapest shift from every position.
    if(next&&next.gap<350){
      const step=next.gap>100 ? .4 : next.dt>430 ? .7 : 1.25+next.urgency;
      for(let p=0;p<cost.length;p++)cost[p]=Math.min(.82*next.cost[p],p?cost[p-1]+step:Infinity);
      for(let p=cost.length-2;p>=0;p--)cost[p]=Math.min(cost[p],cost[p+1]+step);
    }
    let best=Infinity;
    for(let p=0;p<cost.length;p++){
      for(const choices of frets){
        let min=4;
        for(const f of choices)min=Math.min(min,f?Math.max(0,p+1-f,f-p-4):0);
        cost[p]+=min;
      }
      best=Math.min(best,cost[p]);
    }
    for(let p=0;p<cost.length;p++)cost[p]-=best;
  }
  return result;
}

export function positionCost(frame,low,high){
  let cost=Infinity;
  for(let p=Math.max(0,low-1);p<Math.min(frame.cost.length,high);p++)cost=Math.min(cost,frame.cost[p]);
  return Math.min(cost,5);
}

// Fingers 1–4 in ascending fret order. A lower fretted note or a ringing
// open string interrupts a barre. Preserve fingers assigned to held notes.
export function handShape(slots,prior,at,isBass,low,high){
  const groups=[];
  let count=0,first=-1,last=-1;
  for(let i=0;i<slots.length;i++){
    const pick=slots[i];
    if(!pick)continue;
    if(first<0)first=i;
    last=i;count++;
    if(pick.note.isDead||!pick.fret)continue;
    const held=pick.start<at||pick.note.isTieDestination;
    const fixed=held?(prior?.[i]||0):0;
    let shared;
    for(let j=groups.length-1;j>=0;j--){
      const g=groups[j];
      if(g.fret!==pick.fret)continue;
      let blocked=false;
      for(let k=g.last+1;k<i;k++){
        const s=slots[k];
        if(s&&!s.note.isDead&&s.fret<g.fret)blocked=true;
      }
      if(!blocked&&(!fixed||!g.fixed||g.fixed===fixed))shared=g;
      break;
    }
    if(shared){
      shared.last=i;
      shared.fixed||=fixed;
      shared.keys.push(i);
    }else groups.push({fret:pick.fret,first:i,last:i,fixed,keys:[i]});
  }
  const shape={first,last,count,gaps:last-first+1-count,fingers:null,cost:0};
  if(!groups.length)return shape;
  if(groups.length>4){shape.cost=30*(groups.length-4);return shape;}
  groups.sort((a,b)=>a.fret-b.fret||b.first-a.first);
  const base=Math.min(high,Math.max(low,groups[0].fret-1));
  let best=Infinity;
  const assignment=new Array(slots.length).fill(0);
  function visit(k,prev,cost){
    if(cost>=best)return;
    if(k===groups.length){best=cost;shape.fingers=assignment.slice();return;}
    const g=groups[k];
    for(let finger=prev+1;finger<=5-groups.length+k;finger++){
      if(g.fixed&&g.fixed!==finger)continue;
      let penalty=.18+.08*Math.abs(g.fret-base+1-finger);
      if(k){
        const span=g.fret-groups[k-1].fret;
        const stretch=Math.max(0,span-(finger-prev));
        penalty+=(isBass?1.7:1)*stretch*stretch;
        if(!span)penalty+=.25;
      }
      if(g.last>g.first){
        const width=g.last-g.first;
        const weight=[0,.05,.32,.17,.46][finger];
        penalty+=width*weight;
      }
      for(const i of g.keys)assignment[i]=finger;
      visit(k+1,finger,cost+penalty);
    }
  }
  visit(0,0,0);
  shape.cost=Number.isFinite(best)?best:12;
  return shape;
}
