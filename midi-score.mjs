import {readMidi,checkMidi} from './midi.mjs';

// 24 slots per quarter represent straight 32nds and triplet 16ths exactly.
// Quantize musical time, independent of tempo and the recording's resolution.
const Q=24;
const sortTime=(a,b)=>a[0]-b[0];
const nearest=(t,step)=>Math.round(t/step)*step;
const ordered=map=>[...map].sort(sortTime);
const tooDense='MIDI 谱面过于密集，请减少声部或分段打开。';

function measureMap(source){
  const {ppq,parts}=source;
  let last=0;
  for(const part of parts)for(const note of part.notes)last=Math.max(last,note.end);
  const times=map=>ordered(map).map(([tick,value])=>[tick*Q/ppq,value]);
  const signatures=times(source.meters),keys=times(source.keys);
  const tempos=times(source.tempos),markers=times(source.markers);
  const bars=[];
  let s=0,k=0,t=0,m=0,start=0,num=4,den=4,key=[0,0],tempo=0;
  while(start<last*Q/ppq+Q){
    checkMidi(bars.length<4096&&bars.length*parts.length<24000,tooDense);
    while(s<signatures.length&&signatures[s][0]<=start+1)[num,den]=signatures[s++][1];
    while(k<keys.length&&keys[k][0]<=start+1)key=keys[k++][1];
    let size=num*96/den,signature=[num,den];
    // A meter change may follow a short pickup instead of a complete bar.
    const next=signatures[s];
    if(next&&next[0]<start+size-1){
      size=Math.max(3,nearest(next[0]-start,3));
      let unit=32,n=size/3;
      while(n%2===0&&unit>den){n/=2;unit/=2;}
      signature=[n,unit];
    }
    const end=start+size,changes=[];
    while(t<tempos.length&&tempos[t][0]<end){
      const [at,value]=tempos[t++];
      if(value!==tempo)changes.push([(at-start)/size,value]);
      tempo=value;
    }
    let marker='';
    while(m<markers.length&&markers[m][0]<end)marker=markers[m++][1];
    bars.push({start,end,signature,key,changes,marker});
    start=end;
  }
  return bars;
}

// Fit the coarsest grid that explains the attacks. Pay a penalty for
// collapsing distinct notes, and avoid triplets based on a lone late note.
function gridLoss(points,step){
  let loss=0,previous=-1;
  for(const x of points){
    const point=nearest(x,step);
    loss+=(x-point)**2+(point===previous?12:0);
    previous=point;
  }
  return loss;
}

function chooseGrid(cells,base){
  const cell=cells.get(base),full=cell.end===base+Q;
  const neighbors=[cells.get(base-Q),cells.get(base+Q)].filter(other=>
    other&&other.points.length===cell.points.length);
  let best=6,cost=Infinity;
  for(const step of full?[6,8,4,3]:[6,3]){
    const triplet=step===8||step===4;
    if(triplet&&cell.points.length<2)continue;
    const raw=gridLoss(cell.points,step);
    // Never smooth away an exact change of subdivision.
    if(raw<1e-6)return step;
    const penalty=step===6?0:step===8?1.4:step===4?5:4.5;
    let loss=raw+penalty;
    for(const other of neighbors)loss+=.75*Math.min(9,gridLoss(other.points,step)+penalty);
    if(loss<cost){cost=loss;best=step;}
  }
  return best;
}
// Keep source gates and velocity outside the notation model. Rebuild keys
// from the live score so transposition and fingering stay in sync.
const performanceNotes=new WeakMap();
export function applyMidiPerformance(score,midi,types,levels){
  const attacks=new Map();
  for(const track of score.tracks){
    if(levels&&levels[track.index]!==2)continue;
    for(const staff of track.staves)for(const bar of staff.bars)
      for(const voice of bar.voices)for(const beat of voice.beats)for(const note of beat.notes){
        const source=performanceNotes.get(note);
        if(!source)continue;
        const key=track.index*128+note.realValue;
        const id=beat.absolutePlaybackStart+'/'+key;
        if(!attacks.has(id))attacks.set(id,[]);
        attacks.get(id).push(source);
      }
  }
  if(!attacks.size)return;
  for(const track of midi.tracks){
    const pending=new Map();
    // Adjacent notes may move from the lower to the upper staff. Process
    // releases before fresh attacks of the same key at the same tick.
    const events=track.events;
    const priority=e=>e.type===types.NoteOff?0:1;
    events.sort((a,b)=>a.tick-b.tick||priority(a)-priority(b));
    let changed=false;
    for(const event of track.events){
      const key=event.track*128+event.noteKey;
      if(event.type===types.NoteOn){
        const list=attacks.get(event.tick+'/'+key);
        const source=list?.shift();
        if(!source)continue;
        event.noteVelocity=source.velocity;
        const end=event.tick+Math.max(1,Math.round(source.gate*midi.division/Q));
        if(!pending.has(key))pending.set(key,[]);
        pending.get(key).push(end);
      }else if(event.type===types.NoteOff&&pending.has(key)){
        // Same-pitch strings can have different release times.
        const ends=pending.get(key);
        const end=Math.min(...ends);
        ends.splice(ends.indexOf(end),1);
        if(!ends.length)pending.delete(key);
        if(end<event.tick){event.tick=end;changed=true;}
      }
    }
    if(changed)events.sort((a,b)=>a.tick-b.tick||priority(a)-priority(b));
  }
}

// MIDI carries gate lengths, not guitar techniques. Look for a recurring
// short strum or a clipped string between sustained chord tones. A short
// melody note alone is never enough evidence for a dead note.
function inferArticulations(part,ppq,tempos){
  const attacks=[];
  let tempo=0;
  for(const note of part.notes){
    note.gate=(note.end-note.start)*Q/ppq;
    if(part.drums||note.program<24||note.program>=40)continue;
    while(tempo+1<tempos.length&&tempos[tempo+1][0]<=note.start)tempo++;
    const ms=note.gate*60000/(Q*tempos[tempo][1]);
    let a=attacks.at(-1);
    if(!a||note.start-a.tick>ppq/32||note.program!==a.program){
      a={tick:note.start,program:note.program,notes:[]};
      attacks.push(a);
    }
    a.notes.push({note,ms});
  }
  for(let i=0;i<attacks.length;i++){
    const a=attacks[i],next=attacks[i+1];
    const gap=next?Math.min(Q,(next.tick-a.tick)*Q/ppq):Q;
    a.short=a.notes.filter(({ms,note})=>ms>=22&&ms<=42&&note.gate<=gap*.36);
    a.palm=a.notes.filter(({ms,note})=>Math.abs(ms-83)<4&&note.gate<=gap*.73&&
      (note.program===28||Math.abs(note.gate-nearest(note.gate,3))>.25));
    a.chord=a.notes.length>=2&&a.notes.length<=8;
  }
  for(const [i,a] of attacks.entries()){
    if(!a.short.length&&!a.palm.length)continue;
    const near=attacks.slice(Math.max(0,i-6),i+7).filter(b=>b!==a&&b.program===a.program&&Math.abs(a.tick-b.tick)<=ppq*4);
    const strum=a.chord&&a.short.length>=2;
    const mixed=a.chord&&a.notes.length>=3&&a.short.length&&a.notes.some(({ms})=>ms>85);
    const contrast=mixed||a.short.some(({ms})=>Math.abs(ms-31.25)<3)||near.some(b=>b.notes.some(({ms})=>ms>85));
    if((strum||mixed)&&contrast&&near.some(b=>b.chord&&b.short.length)){
      for(const {note} of a.short)note.dead=true;
    }
    // A muted guitar patch or repeated, contrasted clipped downstrokes
    // support palm muting. Preserve isolated short notes without guessing.
    if(a.palm.length&&(a.program===28||(
      near.filter(b=>b.palm.length).length>=2&&near.some(b=>b.notes.some(({ms})=>ms>140))
    )))for(const {note} of a.palm)note.palm=true;
  }
}

function quantize(part,bars,ppq,tempos){
  inferArticulations(part,ppq,tempos);
  const cells=new Map(),tuplets=new Map();
  let b=0;
  // Group slightly staggered fingers, keeping repeated strikes distinct.
  let anchor=-Infinity,aligned=0;
  const cluster=new Set();
  for(const note of part.notes){
    const delay=(note.start-anchor)*Q/ppq;
    // Allow a rolled chord to spread; do not collapse fast moving runs.
    const width=cluster.size>1?2.55:note.gate<4.5?1.05:1.65;
    if(delay>width||cluster.has(note.pitch)){
      anchor=note.start;
      cluster.clear();
    }
    cluster.add(note.pitch);
    let x=anchor*Q/ppq;
    while(x>=bars[b].end)b++;
    const edge=Math.min(bars[b].end,bars[b].start+(Math.floor((x-bars[b].start)/Q)+1)*Q);
    if(edge-x<=2.05&&note.gate>=4.5)x=edge;
    x=Math.max(x,aligned);
    aligned=x;
    note.start=x;
    const bar=x===bars[b].end?bars[b+1]:bars[b],base=bar.start+Math.floor((x-bar.start)/Q)*Q;
    if(!cells.has(base))cells.set(base,{points:[],end:Math.min(base+Q,bar.end)});
    const points=cells.get(base).points;
    if(points.at(-1)!==x-base)points.push(x-base);
  }
  for(const [base,cell] of cells){
    cell.step=chooseGrid(cells,base);
    // An entire beat of evenly spaced subdivisions gives an unambiguous
    // ordering even when a rushed attack falls nearer its neighbor.
    if(cell.end===base+Q&&cell.points.length*cell.step===Q&&
       cell.points.every((x,i)=>Math.abs(x-i*cell.step)<=2.1)){
      cell.ordered=new Map(cell.points.map((x,i)=>[x,i*cell.step]));
    }
    if(cell.step===8||cell.step===4)tuplets.set(base,cell.step);
  }

  function snap(tick,onset){
    const x=onset?tick:tick*Q/ppq;
    let i=b;
    // Durations overlap, so releases are not necessarily chronological.
    if(!onset){
      let lo=b,hi=bars.length-1;
      while(lo<hi){const mid=(lo+hi)>>1;if(bars[mid].end<=x)lo=mid+1;else hi=mid;}
      i=lo;
    }
    const bar=bars[i],base=bar.start+Math.floor((x-bar.start)/Q)*Q;
    const cell=cells.get(base);
    if(onset&&cell?.ordered?.has(x-base))return base+cell.ordered.get(x-base);
    const step=cell?.step??((bar.end-base)%6===0?6:3);
    return Math.min(bar.end,base+nearest(x-base,step));
  }
  b=0;
  const groups=[];
  for(const note of part.notes){
    while(note.start>=bars[b].end)b++;
    const start=snap(note.start,true),release=snap(note.end,false);
    // Keep a muted string distinct from a ringing unison in the same chord.
    const slot=note.pitch+(note.dead?128:0);
    let group=groups.at(-1);
    if(group&&start===group.start){
      const same=group.notes.get(slot);
      if(same){
        same.velocity=Math.max(same.velocity,note.velocity);
        same.gate=Math.max(same.gate,note.gate);
        same.release=Math.max(same.release,note.end*Q/ppq);
        same.end=Math.max(same.end,release);
        continue;
      }
    }else{
      const bar=start===bars[b].end?bars[b+1]:bars[b];
      // An early attack can land on the next beat, outside the previous tuplet.
      const base=start-(start-bar.start)%Q;
      const beatEnd=Math.min(bar.end,base+Q);
      const step=cells.get(base)?.step??((beatEnd-base)%6===0?6:3);
      group={start,step,beatEnd,barEnd:bar.end,notes:new Map()};
      groups.push(group);
    }
    note.start=start;
    note.release=note.end*Q/ppq;
    note.end=Math.max(Math.min(start+group.step,group.beatEnd),release);
    note.slot=slot;
    group.notes.set(slot,note);
  }
  // Close very short gaps between attacks, but never sustain drum hits or
  // let the same key sound twice. Durations are based on key-up, not CC64.
  const nextKey=new Map();
  for(let i=groups.length-1;i>=0;i--){
    const {start,notes,step}=groups[i],next=groups[i+1]?.start??Infinity;
    // A programmed kit often uses a fixed tiny gate for every hit. Only
    // trust a written release shared by the whole chord on the beat grid.
    let drumEnd;
    if(part.drums){
      const release=notes.values().next().value.end;
      const aligned=release<=groups[i].barEnd&&release<=next&&
        [...notes.values()].every(n=>Math.abs(n.release-release)<.1);
      drumEnd=aligned?release:Math.min(next,groups[i].beatEnd);
    }
    for(const n of notes.values()){
      if(part.drums)n.end=drumEnd;
      else if(next-start<=Q&&n.release<=next+1.65&&Math.abs(next-n.end)<=step){
        // Do not erase an intentional, grid-aligned rest after a short note.
        const writtenRest=next-n.end>=step&&n.gate>=step-.5&&Math.abs(n.release-n.end)<.5;
        if(!writtenRest||n.dead||n.palm)n.end=next;
      }
      n.end=Math.min(n.end,nextKey.get(n.pitch)??Infinity);
      // A half-length gate at a regular subdivision suggests staccato.
      // Avoid marking rests, isolated grace notes or rapid repeated picking.
      const prev=groups[i-1];
      if(!part.drums&&!n.dead&&!n.palm&&prev&&next-start>=6&&next-start<=Q&&
         start-prev.start===next-start&&n.end===next&&Math.abs(n.gate/(next-start)-.5)<.035){
        n.staccato=true;
      }
    }
    for(const n of notes.values()){
      nextKey.set(n.pitch,start);
    }
  }
  return {groups,tuplets};
}

// A fixed middle-C split fails as soon as both hands move up or down.
// Use overlapping voices to detect two hands, and the nearby register to
// follow their position. An unaccompanied run stays on one staff.
function splitHands(part,groups){
  const all=groups.flatMap(g=>[...g.notes.values()]);
  const pitches=all.map(n=>n.pitch).sort((a,b)=>a-b);
  const bass=part.program>=32&&part.program<40;
  const low=!part.drums&&(bass||((part.program<24||part.program>=40)&&pitches[pitches.length>>1]<55));
  const single=[{notes:all,low}];
  if(part.drums||part.program>=8||all.length<4||all.some(n=>n.program>=8))return single;
  const frames=[];
  let held=[],overlaps=0;
  for(const {start,notes} of groups){
    const chord=[...notes.values()].sort((a,b)=>a.pitch-b.pitch);
    held=held.filter(n=>n.end>start).concat(chord);
    const keys=held.map(n=>n.pitch);
    const lo=Math.min(...keys),hi=Math.max(...keys);
    if(hi-lo>=12)overlaps++;
    frames.push({start,chord,lo,hi});
  }
  if(overlaps<(all.length>16?2:1)||pitches.at(-1)-pitches[0]<15)return single;

  const left={notes:[],low:true},right={notes:[],low:false};
  const voices=[left,right];
  const last=[null,null];
  let sounding=[[],[]];
  for(const [index,{start,chord}] of frames.entries()){
    const window=frames.slice(Math.max(0,index-6),index+7).filter(f=>Math.abs(f.start-start)<=Q*4);
    const lo=Math.min(...window.map(f=>f.lo)),hi=Math.max(...window.map(f=>f.hi));
    const middle=(lo+hi)/2;
    sounding=sounding.map(keys=>keys.filter(n=>n.end>start));
    let best=Infinity,cut=0;
    // Try each non-crossing partition, including a one-handed chord.
    for(let i=0;i<=chord.length;i++){
      const split=[chord.slice(0,i),chord.slice(i)];
      let cost=0;
      for(let h=0;h<2;h++){
        const added=split[h];
        if(!added.length)continue;
        const keys=sounding[h].concat(added).map(n=>n.pitch);
        const width=Math.max(...keys)-Math.min(...keys);
        const center=(added[0].pitch+added.at(-1).pitch)/2;
        const prev=last[h];
        cost+=.75*Math.max(0,width-9)**2+5*Math.max(0,keys.length-5);
        cost+=.48*Math.max(0,(center-middle)*(h?-1:1));
        if(prev&&start-prev.start<=2*Q)cost+=.16*Math.min(15,Math.abs(center-prev.center));
        if(sounding[h].length)cost+=2.3;
      }
      if(i&&i<chord.length){
        const gap=chord[i].pitch-chord[i-1].pitch;
        const continuing=last.every(hand=>hand&&start-hand.start<=Q);
        cost+=chord.length===2&&hi-lo>=13?(continuing?-2.4:-.65):1.5;
        cost-=.22*gap;
      }
      // Keep the other hand free to follow its line through a held bass.
      if(chord.length===1&&sounding[0].length&&!sounding[1].length&&
         chord[0].pitch>Math.max(...sounding[0].map(n=>n.pitch)))cost+=i?2:0;
      if(cost<best){best=cost;cut=i;}
    }
    for(let h=0;h<2;h++){
      const added=h?chord.slice(cut):chord.slice(0,cut);
      if(!added.length)continue;
      voices[h].notes.push(...added);
      sounding[h].push(...added);
      last[h]={start,center:(added[0].pitch+added.at(-1).pitch)/2};
    }
  }
  return left.notes.length&&right.notes.length?[right,left]:single;
}

// Prefer a single dotted value to a chain of ties. Off-beat notes split at
// the beat when necessary. Keep complete triplet groups together.
const lengths=[[96,1],[72,2,1],[48,2],[36,4,1],[24,4],[18,8,1],[12,8],[9,16,1],[6,16],[3,32]];
function writeStaff(hand,bars,tuplets,emit){
  const active=new Map();
  let cursor=0;
  for(const bar of bars){
    let at=bar.start;
    while(at<bar.end){
      for(const [pitch,n] of active)if(n.end<=at)active.delete(pitch);
      while(cursor<hand.notes.length&&hand.notes[cursor].start===at){
        const n=hand.notes[cursor++];active.set(n.slot,n);
      }
      const base=bar.start+Math.floor((at-bar.start)/Q)*Q;
      const step=tuplets.get(base),rest=!active.size;
      let until=Math.min(bar.end,hand.notes[cursor]?.start??Infinity);
      for(const n of active.values())until=Math.min(until,n.end);
      checkMidi(until>at);
      if(rest&&at===bar.start&&until===bar.end){
        emit(bar,at,active,1,0,false,true);
        break;
      }
      if(step){
        emit(bar,at,active,step===8?8:16,0,true,false);
        at+=step;
        continue;
      }
      for(let q=base+Q;q<until;q+=Q)if(tuplets.has(q)){until=q;break;}
      const offset=at-base;
      if(offset&&until>base+Q&&(rest||until-at!==12))until=base+Q;
      const span=until-at;
      const value=lengths.find(([size])=>size<=span&&(!offset||size<=12||size===span));
      checkMidi(value,'MIDI 节奏无法整理，请检查拍号和音符位置。');
      emit(bar,at,active,value[1],value[2]||0,false,false);
      at+=value[0];
    }
  }
  checkMidi(cursor===hand.notes.length);
}

// GP stores an index into the track's kit, not the MIDI note number.
// Declare the kit explicitly so a GP round trip keeps each strike intact.
const lines={35:8,36:7,37:3,38:3,39:2,40:3,41:7,42:-1,43:6,44:9,45:5,46:-1,47:4,48:2,49:-2,50:1,51:0,52:-2,53:0,55:-2,57:-1,59:0};
function drumKit(m,track){
  const indices=new Map(),sym=m.MusicFontSymbol;
  return pitch=>{
    if(!indices.has(pitch)){
      const x=pitch===46?sym.NoteheadCircleX:sym.NoteheadXBlack;
      const heads=[37,42,44,46,49,51,52,53,55,57,59].includes(pitch)
        ?[x,x,x]:[sym.NoteheadBlack,sym.NoteheadHalf,sym.NoteheadWhole];
      const art=m.InstrumentArticulation.create(pitch,'GM '+pitch,lines[pitch]??0,pitch,...heads);
      indices.set(pitch,track.getOrRegisterPercussionArticulation(art));
    }
    return indices.get(pitch);
  };
}

const families=['钢琴','键盘打击乐','风琴','吉他','贝斯','弦乐','合奏','铜管','簧管','木管','合成主音','合成铺底','合成效果','民族乐器','打击乐','音效'];
function nameOf(part,sharedTitle){
  const family=part.drums?'鼓组':families[part.program>>3];
  const name=sharedTitle?'':part.info.name||part.info.instrument;
  if(!name||/^(track|channel|音轨)\s*\d*$/i.test(name))return family;
  return name;
}

// Validation, grading and rendering share the same quantization, hand split
// and notation budget. A plan is consumed once, in staff order.
function prepareMidi(bytes){
  const input=readMidi(bytes),bars=measureMap(input);
  let last=0,beats=0,notes=0;
  const tempos=ordered(input.tempos);
  // A format-0 sequence name belongs to the song, not every MIDI channel.
  const sharedTitle=input.parts.length>1&&input.parts.every(p=>p.info===input.parts[0].info);
  const names=new Map();
  const parts=input.parts.map(part=>{
    const {groups,tuplets}=quantize(part,bars,input.ppq,tempos);
    const hands=splitHands(part,groups);
    for(const hand of hands)for(const n of hand.notes)last=Math.max(last,n.end);
    const name=nameOf(part,sharedTitle),count=(names.get(name)||0)+1;
    names.set(name,count);
    return {name:name+(count>1?' '+count:''),program:part.program,drums:part.drums,hands,tuplets};
  });
  while(bars.length>1&&bars.at(-1).start>=last)bars.pop();
  function walk(part,hand,emit){
    writeStaff(hand,bars,part.tuplets,(measure,at,active,duration,dots,triplet,empty)=>{
      notes+=active.size;
      checkMidi(++beats<=120000&&notes<=110000&&active.size<=32,tooDense);
      emit(measure,at,active,duration,dots,triplet,empty);
    });
  }
  return {title:input.title,bars,parts,walk};
}

// Only attacks contribute to difficulty. Do not retain a rendering object
// graph for rests, sustained notes, playback automation or engraving.
const ticksPerSlot=960/Q;
export function midiRatingScore(bytes){
  const {bars,parts,walk}=prepareMidi(bytes);
  const masterBars=bars.map(({signature:[timeSignatureNumerator,timeSignatureDenominator],changes})=>({
    timeSignatureNumerator,timeSignatureDenominator,
    tempoAutomations:changes.map(([ratioPosition,value])=>({ratioPosition,value})),
    calculateDuration(){return 3840*this.timeSignatureNumerator/this.timeSignatureDenominator;}
  }));
  const tracks=parts.map(part=>{
    const staves=part.hands.map(hand=>{
      const staff={bars:[]};
      let beats;
      walk(part,hand,(bar,at,active,duration,dots,triplet)=>{
        if(at===bar.start){
          beats=[];
          staff.bars.push({voices:[{beats}]});
        }
        let notes;
        for(const n of active.values()){
          if(n.start!==at)continue;
          if(!notes){
            notes=[];
            beats.push({playbackStart:(at-bar.start)*ticksPerSlot,hasTuplet:triplet,notes});
          }
          notes.push({realValue:n.pitch,isDead:!!n.dead,isPalmMute:!!n.palm,isStaccato:!!n.staccato});
        }
      });
      return staff;
    });
    return {name:part.name,isPercussion:part.drums,playbackInfo:{program:part.program},staves};
  });
  return {tempo:masterBars[0]?.tempoAutomations[0]?.value??120,masterBars,tracks};
}

export function midiScore(bytes,alpha){
  const {title,bars,parts,walk}=prepareMidi(bytes);
  const m=alpha?.model,score=m&&new m.Score();
  if(score){
    score.title=title;
    for(const bar of bars){
      const master=new m.MasterBar();
      [master.timeSignatureNumerator,master.timeSignatureDenominator]=bar.signature;
      if(bar.marker){
        master.section=new m.Section();
        master.section.text=bar.marker;
      }
      for(const [offset,value] of bar.changes)
        master.tempoAutomations.push(m.Automation.buildTempoAutomation(false,offset,value,2,offset===0));
      score.addMasterBar(master);
    }
  }
  let channel=0;
  for(const part of parts){
    const track=m&&new m.Track();
    if(track){
      track.name=part.name;
      if(channel===9)channel++;
      const id=part.drums?9:channel++;
      Object.assign(track.playbackInfo,{program:part.program,primaryChannel:id,secondaryChannel:id});
      score.addTrack(track);
    }
    const drum=track&&part.drums?drumKit(m,track):null;
    for(const hand of part.hands){
      const staff=m&&new m.Staff();
      if(staff){
        track.addStaff(staff);
        staff.isPercussion=part.drums;
        staff.showTablature=false;
        if(!part.drums&&part.program>=24&&part.program<40)staff.displayTranspositionPitch=-12;
      }
      let voice,program=part.program;
      walk(part,hand,(measure,at,active,duration,dots,triplet,empty)=>{
        if(!staff)return;
        if(at===measure.start){
          const bar=new m.Bar();
          [bar.keySignature,bar.keySignatureType]=measure.key;
          bar.clef=part.drums?m.Clef.Neutral:hand.low?m.Clef.F4:m.Clef.G2;
          staff.addBar(bar);
          voice=new m.Voice();bar.addVoice(voice);
        }
        const beat=new m.Beat();
        voice.addBeat(beat);
        beat.duration=duration;beat.dots=dots;beat.isEmpty=empty;
        if(triplet){beat.tupletNumerator=3;beat.tupletDenominator=2;}
        for(const n of active.values()){
          if(n.start===at&&n.program!==program){
            program=n.program;
            beat.automations.push(m.Automation.buildInstrumentAutomation(false,(at-measure.start)/(measure.end-measure.start),program));
          }
          const note=new m.Note();
          if(part.drums)note.percussionArticulation=drum(n.pitch);
          else{note.octave=Math.floor(n.pitch/12);note.tone=n.pitch%12;}
          note.isTieDestination=n.start<at;
          if(!note.isTieDestination){
            performanceNotes.set(note,{velocity:n.velocity,gate:n.gate});
            note.isDead=!!n.dead;
            note.isPalmMute=!!n.palm;
            note.isStaccato=!!n.staccato;
          }
          note.dynamics=Math.min(7,Math.floor(n.velocity/16));
          beat.addNote(note);
        }
      });
    }
  }
  if(score)score.finish(new alpha.Settings());
  return score;
}
