// Sheet difficulty is a heuristic on the original score, before practice edits.
// Values are in approximate attacks/second plus movement and coordination costs.
const QUARTER=960; // alphaTab playback ticks
const clamp=(x,min,max)=>Math.max(min,Math.min(max,x));
const fraction=x=>clamp(x,0,1);

// Integrate tempo changes once per master bar, including changes within a bar.
function timeline(score,count){
  let bpm=clamp(Number(score.tempo)||100,20,400),start=0;
  return Array.from({length:count},(_,i)=>{
    const m=score.masterBars?.[i]??score.tracks[0]?.staves[0]?.bars[i]?.masterBar;
    const nominal=(m?.timeSignatureNumerator*4/m?.timeSignatureDenominator||4)*QUARTER;
    const ticks=m?.isAnacrusis||m?.isFreeTime?m.calculateDuration?.()||nominal:nominal;
    const segments=[{tick:0,time:start,step:60/(bpm*QUARTER)}];
    const changes=m?.tempoAutomations??[];
    for(const change of changes){
      if(!(change.value>0))continue;
      const prev=segments.at(-1);
      const tick=clamp((Number(change.ratioPosition)||0)*nominal,prev.tick,ticks);
      bpm=clamp(change.value,20,400);
      segments.push({tick,time:prev.time+(tick-prev.tick)*prev.step,step:60/(bpm*QUARTER)});
    }
    function at(tick){
      let lo=0,hi=segments.length;
      while(lo+1<hi){
        const mid=(lo+hi)>>1;
        if(segments[mid].tick<=tick)lo=mid;
        else hi=mid;
      }
      const s=segments[lo];
      return s.time+(tick-s.tick)*s.step;
    }
    const seconds=at(ticks)-start;
    start+=seconds;
    return {at,seconds:Math.max(.1,seconds)};
  });
}

// Use the original instrument, never a practice sound or the presence of tab
// alone. GP files can store a piano part on a six-string staff.
function instrument(track){
  if(track.isPercussion)return 'drums';
  const p=track.playbackInfo?.program,name=(track.name||'').trim();
  if(/^(?:vocals?|voice|sing)\b|^(?:人声|主唱|演唱)/i.test(name))return 'other';
  if(/piano|keyboard|\bkeys\b|钢琴|键盘|电子琴/i.test(name))return 'keys';
  if(/\bbass\b|贝斯|贝司/i.test(name))return 'bass';
  if(/guitar|吉他/i.test(name))return 'guitar';
  // A single visible six-string tab with a generic name can use a piano
  // sound for playback. Hidden tab on piano staves is not evidence of guitar.
  const staff=track.staves[0];
  if(p>=0&&p<=7&&track.staves.length===1&&staff.showTablature&&
    staff.isStringed&&staff.tuning?.length===6)return 'guitar';
  if(p>=0&&p<=7||p>=16&&p<=20)return 'keys';
  if(p>=32&&p<=37)return 'bass';
  if(p>=24&&p<=31||p==null&&track.staves.some(s=>s.isStringed))return 'guitar';
  return 'other';
}

// Small additions in grade points. A chord/duplicated voice only contributes
// its strongest marking per family. Avoid summing related effects per finger.
function technique(n,b,fretted){
  let ornament=0,control=0,attack=0;
  if(b.graceType)ornament=.25;
  if(n.isTrill||b.isTremolo)ornament=.65;
  if(n.isStaccato||n.isDead)control=.12;
  if(fretted){
    if(n.isLetRing||b.isLetRing)control=Math.max(control,.06);
    if(n.isPalmMute||b.isPalmMute)control=Math.max(control,.15);
    if(n.vibrato||b.vibrato)control=Math.max(control,.24);
    if(n.isHammerPullOrigin||n.hammerPullDestination)ornament=Math.max(ornament,.35);
    if(n.slideTarget||n.slideInType||n.slideOutType)ornament=Math.max(ornament,.4);
    if(n.isHarmonic)attack=.55;
    if(b.slap||b.pop||b.deadSlapped||b.tap||b.hasRasgueado)attack=.65;
    if(n.hasBend||b.hasWhammyBar)control=.8;
  }
  const peak=Math.max(ornament,control,attack);
  return Math.min(1,peak+.25*(ornament+control+attack-peak));
}

// Voices are notation layers. Merge simultaneous hits across the same player's
// staves and de-duplicate pitches/strings without collapsing a real chord.
function onsets(track,i,drums,fretted,keys){
  const byTick=new Map();
  for(const staff of track.staves){
    for(const voice of staff.bars[i]?.voices??[]){
      let cursor=0;
      for(const beat of voice.beats){
        const tick=beat.playbackStart??beat.displayStart??cursor;
        cursor=tick+(beat.playbackDuration||4*QUARTER/(beat.duration||4));
        if(beat.isRest)continue;
        for(const n of beat.notes){
          if(n.isTieDestination)continue;
          let hit=byTick.get(tick);
          if(!hit){
            hit={tick,notes:new Map(),ranges:keys?new Map():null,tech:0,tuplet:false};
            byTick.set(tick,hit);
          }
          const string=fretted&&n.string>0&&n.fret>=0?n.string:0;
          const pitch=drums?(track.percussionArticulations?.[n.percussionArticulation]?.outputMidiNumber
            ??n.realValue??n.percussionArticulation):n.realValue;
          const key=string?string+':'+n.fret:pitch??hit.notes.size;
          hit.notes.set(key,{string,fret:n.fret,pitch});
          if(keys&&Number.isFinite(pitch)){
            const range=hit.ranges.get(staff);
            if(range){range.low=Math.min(range.low,pitch);range.high=Math.max(range.high,pitch);}
            else hit.ranges.set(staff,{low:pitch,high:pitch});
          }
          hit.tech=Math.max(hit.tech,technique(n,beat,fretted));
          hit.tuplet||=!!beat.hasTuplet;
        }
      }
    }
  }
  return [...byTick.values()].sort((a,b)=>a.tick-b.tick);
}

// Use the actual staff for leaps. A chord spanning both piano staves
// should not count as a stretch for a single hand.
function keyboardMovement(hit,positions,prev,gap){
  let cost=.15*Math.min(6,hit.notes.size-1),leap=0,stretch=0;
  for(const [staff,{low,high}] of hit.ranges){
    const last=positions.get(staff),center=(high+low)/2;
    if(last&&hit.time-last.time<=1.25){
      const distance=Math.abs(center-last.center);
      leap=Math.max(leap,.095*clamp(distance-5,0,14)*fraction(.36/Math.max(.01,hit.time-last.time)));
    }
    stretch=Math.max(stretch,.13*clamp(high-low-7,0,6));
    positions.set(staff,{time:hit.time,center});
  }
  if(hit.ranges.size>1)cost+=.32;
  if(prev&&gap<=1.25&&(hit.notes.size>1||prev.notes.size>1)){
    let common=0;
    for(const k of hit.notes.keys())if(prev.notes.has(k))common++;
    cost+=.6*(1-common/Math.max(hit.notes.size,prev.notes.size))*fraction(.36/Math.max(.01,gap));
  }
  return cost+leap+stretch;
}

function movement(hit,prev,gap,drums){
  const size=hit.notes.size;
  const urgency=fraction(.36/Math.max(.01,gap));
  if(drums){
    let feet=0;
    for(const {pitch} of hit.notes.values())if(pitch===35||pitch===36||pitch===44)feet++;
    const hands=size-feet;
    // GM kick and pedal hi-hat require foot coordination with the hands.
    hit.feet=feet;
    const alternate=prev&&gap<.3&&prev.feet!==feet;
    return .35*Math.min(3,size-1)+(hands&&feet ? .65 : 0)+(feet>1 ? .45 : 0)+(alternate ? .25 : 0);
  }
  let low=Infinity,high=0,sum=0,strings=0,common=0;
  for(const [key,n] of hit.notes){
    if(prev?.notes.has(key))common++;
    if(!n.string)continue;
    sum+=n.string;strings++;
    if(n.fret>0){low=Math.min(low,n.fret);high=Math.max(high,n.fret);}
  }
  hit.center=strings?sum/strings:0;
  hit.position=high?(low+high)/2:0;
  const span=high?high-low:0;
  let cost=.18*Math.min(size-1,4)+.28*clamp(span-3,0,4);
  if(!prev||gap>1.25)return cost;
  if(prev.position&&hit.position)cost+=.27*clamp(Math.abs(hit.position-prev.position)-3,0,6)*urgency;
  if(size===1&&prev.notes.size===1&&prev.center&&hit.center){
    const cross=hit.center-prev.center;
    hit.cross=cross;
    if(cross)cost+=(.14+.34*(Math.abs(cross)-1))*urgency;
    if(prev.cross&&cross*prev.cross<0)cost+=.16*urgency;
  }
  if(size>1||prev.notes.size>1){
    const change=1-common/Math.max(size,prev.notes.size);
    cost+=1.1*change*urgency;
  }
  return cost;
}

// Score a phrase by its own duration, never its share of the arrangement.
// Every bar boundary can end a phrase. Try every contiguous suffix up to
// eight seconds, so a lead-in or a quiet ending cannot bury a short run.
// The first bar crossing the limit is kept whole. At most 81 bars are
// examined per endpoint (the timeline enforces a 100 ms minimum).
function considerPhrases(bars,peak,trackIndex,endBar){
  let seconds=0,work=0,tech=0;
  for(let j=bars.length-1;j>=0&&seconds<8-1e-8;j--){
    const bar=bars[j];
    seconds+=bar.seconds;
    work+=bar.value*bar.seconds;
    tech+=bar.tech*bar.seconds;
    // Brief fills have less endurance cost. Do not discount technique.
    const effort=.5+.5*Math.sqrt(fraction(seconds/8));
    // A tiny pickup alone is not a sustained stream of attacks.
    const value=(work*effort+tech)/Math.max(.5,seconds);
    if(value>peak.value){
      peak.value=value;
      peak.trackIndex=trackIndex;
      peak.startBar=endBar-(bars.length-1-j);
      peak.endBar=endBar;
    }
  }
}

function scanTrack(track,times,peak,trackIndex){
  const kind=instrument(track),drums=kind==='drums',keys=kind==='keys';
  const fretted=kind==='guitar'||kind==='bass';
  // Two hands can share fast keyboard runs. Chords, leaps and coordination
  // are charged separately. Keep the pace correction small at high speeds.
  const pace=keys ? -.12 : kind==='guitar' ? .05 : kind==='bass' ? .03 : 0;
  const positions=new Map();
  let prev=null,run=0;
  const bars=[],motifs=new Set();
  for(let i=0;i<times.length;i++){
    const hits=onsets(track,i,drums,fretted,keys);
    if(!hits.length){
      positions.clear();motifs.clear();
      prev=null;run=0;bars.length=0;
      continue;
    }
    const {at,seconds}=times[i];
    let cost=0,fast=0,stamina=0,burst=0,techSum=0,repeated=0;
    for(const [index,hit] of hits.entries()){
      hit.time=at(hit.tick);
      const gap=prev?hit.time-prev.time:Infinity;
      // Require a run of four attacks, not a single grace note.
      const first=hits[index-3];
      if(first)burst=Math.max(burst,3/Math.max(.18,hit.time-first.time));
      run=gap>0&&gap<=.25?run+gap:0;
      stamina+=fraction((run-2)/6);
      fast+=fraction((.20-gap)/.12);
      cost+=keys?keyboardMovement(hit,positions,prev,gap):movement(hit,prev,gap,drums);
      if(hit.tuplet)cost+=.35;
      techSum+=hit.tech;
      // A fast repeated strum or single drum roll has fewer independent
      // movements than a change of shape or a coordinated kit pattern.
      // Keep full speed for melodic runs and full stamina for all players.
      const simple=fretted&&hit.notes.size>1||drums&&hit.notes.size===1;
      if(simple&&index>0&&gap<=.5&&prev.notes.size===hit.notes.size&&
        [...hit.notes.keys()].every(k=>prev.notes.has(k)))repeated++;
      prev=hit;
    }
    const n=hits.length;
    // Familiar figures reduce the coordination cost, never the speed or stamina cost.
    if(n<=64){
      const pattern=hits.map(h=>h.tick+'@'+[...h.notes.keys()].sort().join(',')).join(';');
      if(motifs.has(pattern))cost*=.85;
      else if(motifs.size<256)motifs.add(pattern);
    }
    const density=n/seconds;
    const speed=density+.25*clamp(burst-density,0,5);
    const paceLoad=speed+pace*Math.min(6,speed);
    const value=paceLoad*(1-.26*repeated/n)+(cost+.65*fast+.50*stamina)/n;
    bars.push({seconds,value,tech:techSum/n});
    considerPhrases(bars,peak,trackIndex,i+1);
  }
}

// Every player has to execute their hardest passage, regardless of who
// plays before or after them. Return a single difficulty for the chart.
// For local review, retain the single winning passage (1-based bar numbers).
export function difficultyPeak(score){
  let count=score.masterBars?.length||0;
  for(const t of score.tracks)for(const s of t.staves)count=Math.max(count,s.bars.length);
  const times=timeline(score,count);
  const peak={value:0,trackIndex:null,startBar:null,endBar:null};
  score.tracks.forEach((track,i)=>scanTrack(track,times,peak,i));
  return peak;
}

export function difficultyScore(score){
  return difficultyPeak(score).value;
}

export function estimateDifficulty(score){
  const value=difficultyScore(score);
  // Thresholds for peak phrase load, not the old whole-song mean.
  return value>0?1+[2.5,4.2,6,9].filter(n=>value>=n).length:0;
}
