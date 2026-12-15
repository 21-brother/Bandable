import {refine} from './harmony-refine.js';
import {role} from './arrangement.js';

// alphaTab display times are in ticks, independent of tempo and playback speed.
const quarter=960;
const sharp='C C# D D# E F F# G G# A A# B'.split(' ');
const flat='C Db D Eb E F Gb G Ab A Bb B'.split(' ');
export const forms=[
  ['',4,7],['m',3,7],['dim',3,6],['aug',4,8],['5',7],
  ['sus2',2,7],['sus4',5,7],['6',4,7,9],['m6',3,7,9],
  ['7',4,7,10],['maj7',4,7,11],['m7',3,7,10],['mMaj7',3,7,11],
  ['m7b5',3,6,10],['dim7',3,6,9],['7sus4',5,7,10],
  ['add9',4,7,2],['madd9',3,7,2],['9',4,7,10,2],
  ['maj9',4,7,11,2],['m9',3,7,10,2],['7b9',4,7,10,1],
  ['7#9',4,7,10,3],['7b5',4,6,10],['7#5',4,8,10]
];
const bit=p=>1<<(p%12);
const maskOf=pitches=>pitches.reduce((m,p)=>m|bit(p),0);
const models=Array.from({length:12},(_,root)=>forms.map(([quality,...steps])=>{
  const pcs=[root,...steps.map(n=>(root+n)%12)];
  const mask=maskOf(pcs);
  // The perfect fifth is optional in extended chords, never the defining alterations.
  const required=pcs.length>=4 ? mask & ~bit(root+7) : mask;
  const minimum=quality==='' || quality==='m' ? required & ~bit(root+7) : required;
  return {root,quality,pcs,mask,required,minimum,core:maskOf(pcs.slice(0,3))};
})).flat();

const byRoot=Array.from({length:12},()=>new Map());
for(const model of models)byRoot[model.root].set(model.quality,model);

// There are only 4096 possible pitch-class sets. Cache viable shapes, never
// the result: timing, bass, voicing and key are different for each occurrence.
const shapes=[];
function shapesFor(mask) {
  return shapes[mask] ??= models.filter(m=>(mask&m.minimum)===m.minimum);
}

// Track names can identify a sung melody even when the MIDI patch is guitar.
function harmonyRole(track) {
  return /vocal|voice|melody|chant|gesang|主唱|人声|旋律|メロディ/i.test(track.name)
    ? '主音' : role(track);
}

function readBar(master,staves) {
  const duration=master.calculateDuration();
  const unit=quarter*4/master.timeSignatureDenominator;
  const pulse=unit*(master.timeSignatureNumerator>=6 && master.timeSignatureNumerator%3===0 ? 3 : 1);
  const notes=[];
  for (const {staff,kind,upper,electric,guitar} of staves) {
    for (const voice of staff.bars[master.index]?.voices ?? []) {
      for (const beat of voice.beats) {
        if (beat.isRest || beat.graceType) continue;
        const start=Math.max(0,beat.displayStart);
        const end=Math.min(duration,start+beat.displayDuration);
        if (end<=start) continue;
        // Only simultaneous, distinct pitch classes form a voicing. Muted
        // strings and octave doublings do not turn a bass line into chords.
        const played=beat.notes.filter(n=>!n.isDead && !n.isPercussion && Number.isInteger(n.realValue) && n.realValue>=0);
        const voicing=played.reduce((m,n)=>m|bit(n.realValue),0);
        const chord=(voicing & (voicing-1))!==0;
        for (const note of played) {
          const pitch=note.realValue;
          notes.push({start,end,pitch,pc:pitch%12,kind,upper,attack:!note.isTieDestination,
            chord,voicing,electric,guitar});
        }
      }
    }
  }
  notes.sort((a,b)=>a.start-b.start || a.pitch-b.pitch);
  const hasLower=notes.some(n=>!n.upper);
  const backing=notes.some(n=>n.chord && !n.upper && n.kind!=='主音');
  for (const n of notes) {
    // A solo instrument carries the whole harmony when there is no accompaniment.
    let weight=1;
    if (n.upper && hasLower) weight=n.chord ? .48 : .28;
    else if (n.kind==='主音' && backing) weight=.18;
    else if (n.kind==='和弦') weight=1.35;
    else if (n.kind==='贝斯') weight=1.15;
    else if (backing && !n.chord) weight=.34;
    if (n.start%pulse===0) weight*=1.18;
    if (!n.chord && n.start%pulse && n.end-n.start<=pulse/2) weight*=.72;
    n.weight=weight;
  }
  const attacks=new Set(notes.filter(n=>n.attack && !n.upper && (n.chord || n.kind==='贝斯')).map(n=>n.start));
  return {notes,pulse,duration,key:master.keySignature,minor:master.keySignatureType===1,attacks};
}

// Prefer written key changes. Some GP files use a default C signature even
// when the notes consistently outline another scale, so also score the pitches.
function tonality(bars) {
  const scales=Array.from({length:12},(_,tonic)=>maskOf([0,2,4,5,7,9,11].map(p=>p+tonic)));
  const histograms=bars.map(({notes})=>{
    const h=new Float64Array(12);
    for (const n of notes) h[n.pc]+=n.weight*(n.end-n.start);
    return h;
  });
  for (const [i,bar] of bars.entries()) {
    const written=((bar.key||0)*7+60)%12;
    let tonic=written;
    if (!bar.key) {
      const h=new Float64Array(12);
      for (let b=Math.max(i-4,0);b<Math.min(i+5,bars.length);b++) {
        for (let p=0;p<12;p++) h[p]+=histograms[b][p];
      }
      const total=h.reduce((a,b)=>a+b,0);
      let best=0;
      for (let t=0;t<12;t++) {
        let fit=total*(t===written ? .065 : 0)+.08*h[t];
        for (let p=0;p<12;p++) if (scales[t]&bit(p)) fit+=h[p];
        if (fit>best) { best=fit; tonic=t; }
      }
    }
    bar.scale=scales[tonic];
    bar.tonic=(tonic+(bar.minor?9:0))%12;
    bar.names=bar.key<0 || (!bar.key && [1,3,5,8,10].includes(tonic)) ? flat : sharp;
  }
}

function evidence(bar,start,end) {
  const weights=new Float64Array(12);
  // Keep pitches played together separate from the union of a whole phrase.
  const voicings=new Map();
  let bassOnly=true,guitarBlock=false;
  let total=0,bass=null,low=Infinity,mask=0,simultaneous=0,attacks=0;
  let strongestBass=0,firstAttack=Infinity,stable=0,emphasis=0,until=start;
  let lastBassOnset=-1,bassMotion=0,firstBass=null,backing=0;
  for (const n of bar.notes) {
    if (n.start>=end) break;
    const span=Math.min(n.end,end)-Math.max(n.start,start);
    if (span<=0) continue;
    if (n.start>until && (until===start || n.start-until>=bar.pulse/2)) return null;
    until=Math.max(until,n.end);
    if (n.kind!=='贝斯' || n.chord) bassOnly=false;
    const value=n.weight*span;
    weights[n.pc]+=value;
    total+=value;
    low=Math.min(low,n.pitch);
    mask|=bit(n.pc);
    if (!n.upper && n.kind!=='主音') backing|=bit(n.pc);
    if (n.chord && n.weight>=.5) {
      if(n.guitar&&n.kind!=='主音')guitarBlock=true;
      simultaneous|=bit(n.pc);
      voicings.set(n.voicing,(voicings.get(n.voicing)||0)+value);
    }
    if (n.weight>=1 && (n.chord || span>=bar.pulse || n.start%bar.pulse===0)) emphasis|=bit(n.pc);
    if (n.attack && n.start>=start) attacks++;
    const onset=Math.max(n.start,start);
    firstAttack=Math.min(firstAttack,onset);
    // Prefer the bass player's downbeat over a passing low note later on.
    const priority=n.kind==='贝斯' ? 5 : n.upper ? .15 : 1;
    const strength=priority*(onset===firstAttack ? 3 : 1)*Math.min(span,bar.pulse);
    if (strength>strongestBass || (strength===strongestBass && n.pitch<bass.pitch)) {
      strongestBass=strength;
      bass=n;
    }
    if ((n.chord || n.kind==='贝斯') && span>=Math.min(end-start,bar.pulse)*.75) {
      stable|=bit(n.pc);
      // A sustained change in the bottom of a voicing can be a new inversion
      // even if all pitch classes stay the same.
      if (!n.upper && n.kind!=='主音' && n.start>=start && n.start!==lastBassOnset) {
        firstBass ??= n.pc;
        if (n.pc!==firstBass && span>=bar.pulse*.75) bassMotion+=span;
        lastBassOnset=n.start;
      }
    }
  }
  if (until<end && total) return null;
  const bassNote=bass && (bass.kind==='贝斯' || bass.chord || bass.pitch===low) ? bass.pc : null;
  return {bassOnly,guitarBlock,voicings,weights,total,mask,simultaneous,attacks,stable,emphasis,bassMotion,backing,bass:bassNote};
}

function fitChord(model,data,bar) {
  const {root,pcs,quality,required,core}=model;
  const {weights,total,mask,simultaneous,attacks,bass,stable,emphasis,backing,voicings}=data;
  const incomplete=(mask&required)!==required;
  // The third below the root determines a first inversion even if the
  // guitarist omitted the fifth. Require a stable, simultaneous dyad.
  const shell=incomplete && data.guitarBlock && (quality===''||quality==='m') && bass===pcs[1] &&
    mask===model.minimum && simultaneous===mask && stable===mask && voicings.has(mask);
  if (incomplete && !shell && !(root===bass && attacks>=4 && weights[root]>=total*.38)) return null;
  let matched=0;
  for (const pc of pcs) matched+=weights[pc];
  const coverage=matched/total;
  if (coverage<.67 || (quality==='5' && coverage<.78)) return null;
  if (quality==='5' && bass!==root && !simultaneous) return null;
  let fit=3.4*(coverage-.62);
  // Reward a complete accompaniment pattern even under a different melody.
  if (pcs.length===3 && core===backing && mask!==backing) fit+=.3;
  // A player sounding this shape is stronger evidence than an accidental
  // match assembled from unrelated attacks. Scale the bonus by its duration and weight.
  const voiced=voicings.get(model.mask);
  if (voiced) fit+=.2+.8*voiced/total;
  if (incomplete) fit-=.28;
  if (quality==='5') fit-=.10;
  if (quality.startsWith('sus')) fit-=.07;
  if (pcs.length>=4) {
    if (model.mask===mask) fit+=.36;
    if (!simultaneous && pcs.length>4 && !stable) return null;
    if (!(mask&bit(root+7)) && (model.mask&bit(root+7))) {
      if (!simultaneous && quality.includes('add')) return null;
      fit-=.11;
    }
    // Extensions need more evidence than a short melodic passing tone.
    for (const pc of pcs.slice(3)) {
      if ((backing&core)===core && !(backing&bit(pc))) fit-=.85;
      else if (simultaneous&bit(pc)) fit-=.2;
      else fit-=(emphasis&bit(pc)) ? .55 : .8;
      if (weights[pc]<total*.09) fit-=.2;
    }
  }
  if ((model.mask&bar.scale)===model.mask) fit+=.065;
  if (root===bar.tonic) fit+=.02;
  const inversion=bass!==null && bass!==root && (model.mask&bit(bass)) && (stable&bit(bass) || weights[bass]>=total*.18);
  if (root===bass) fit+=.28;
  else if (inversion && !stable) fit+=.085;
  else if (!inversion) fit-=.13;
  const name=bar.names[root]+quality+(inversion?'/'+bar.names[bass]:'');
  return {name,fit};
}

function candidates(bar,start,end) {
  const data=evidence(bar,start,end);
  if (!data) return [];
  // Single bass notes can suggest several different harmonizations. Abstain
  // unless a second part or a bass chord supplies independent evidence.
  if (!data.total || data.bassOnly) return [{root:-1,name:null,value:0}];

  const length=(end-start)/quarter;
  const motionCost=.62*Math.min(length,data.bassMotion/quarter);
  const result=[{root:-1,name:null,value:-1.1-.42*length}];
  for (const model of shapesFor(data.mask)) {
    const chord=fitChord(model,data,bar);
    if (chord) result.push({root:model.root,name:chord.name,value:length*chord.fit-motionCost});
  }
  return result.sort((a,b)=>b.value-a.value).slice(0,5);
}

function transition(prev,next,tick,bar) {
  if (!prev || prev.name===next.name) return 0;
  if (!prev.name || !next.name) return tick ? -.12 : 0;
  const motion=(next.root-prev.root+12)%12;
  const cadence=motion===5 ? .08 : motion===7 || motion===2 ? .035 : 0;
  if (!tick) return cadence-.035;
  const accent=tick%bar.pulse===0;
  if (bar.attacks.has(tick)) return cadence-(accent ? .32 : .55);
  return cadence-(accent ? .82 : 1.32);
}

function boundaries(bar) {
  const times=new Set([0,bar.duration]);
  let until=0;
  for (const note of bar.notes) {
    if (note.start>until) times.add(until);
    if (note.attack || note.start>until) times.add(note.start);
    until=Math.max(until,note.end);
  }
  times.add(until);
  return [...times].sort((a,b)=>a-b);
}

// A single solo measure between identical symbols can still be on the same
// pedal. Require a repeated, prominent root in one melodic line. A new voicing,
// a separate bass part, silence or a different arpeggio must be evaluated.
function soloPedal(notes,name) {
  const root=/^[A-G][b#]?/.exec(name)?.[0];
  const pc=Math.max(sharp.indexOf(root),flat.indexOf(root));
  if (pc<0 || notes[0]?.pc!==pc || notes[0].start!==0) return false;
  let until=0,hits=0,weight=0,total=0;
  for (const note of notes) {
    if (note.start<until || note.kind==='贝斯') return false;
    until=note.end;
    total+=note.end-note.start;
    if (note.pc===pc) {
      weight+=note.end-note.start;
      if (note.attack) hits++;
    }
  }
  return hits>=2 && weight>=total/3;
}

export function prepareBars(score) {
  const staves=[];
  for(const track of score.tracks){
    const program=track.playbackInfo.program;
    const guitar=program>=24 && program<=31;
    for(const staff of track.staves){
      if(staff.isPercussion)continue;
      staves.push({staff,kind:harmonyRole(track),guitar,electric:guitar && program>=26,
        upper:track.staves.length>1 && staff.index===0});
    }
  }
  const bars=score.masterBars.map(master=>readBar(master,staves));
  tonality(bars);
  return bars;
}

// Segmental Viterbi search. Each edge chooses both a chord and its duration.
// Retain alternative endings across bar lines, then backtrack only once.
export function inferHarmony(score,windows) {
  const bars=prepareBars(score);
  const timeline=bars.map(({duration})=>({duration,spans:[]}));
  const protectedBars=new Set();
  let prior=[{score:0,name:null,root:-1}];
  for (const [index,bar] of bars.entries()) {
    // Keep the full pitch context for tonality, but search only unmarked time.
    // A written boundary also breaks transitions to the next predicted passage.
    const {gap=bar.duration,hold}=windows?.[index] ?? {};
    if (!gap || (hold && soloPedal(bar.notes,hold))) {
      if (gap) {
        protectedBars.add(index);
        timeline[index].spans.push({start:0,end:gap,name:hold});
      }
      prior=[{score:prior[0].score,name:null,root:-1,prev:prior[0]}];
      continue;
    }
    const times=boundaries(bar).filter(t=>t<gap);
    times.push(gap);
    const paths=[prior];
    for (let j=1;j<times.length;j++) {
      const best=new Map();
      const end=times[j];
      // Bound the search for dense runs, with a separate whole-measure option.
      for (let offset=1;offset<=Math.min(j,17);offset++) {
        const k=offset===17 ? 0 : j-offset;
        const start=times[k];
        for (const chord of candidates(bar,start,end)) for (const prev of paths[k]) {
          const value=prev.score+chord.value+transition(prev,chord,start,bar);
          if (value>(best.get(chord.name)?.score ?? -Infinity)) {
            best.set(chord.name,{index,start,end,name:chord.name,root:chord.root,score:value,prev});
          }
        }
      }
      paths.push([...best.values()].sort((a,b)=>b.score-a.score).slice(0,8));
    }
    prior=paths.at(-1);
    if (gap<bar.duration) prior=[{score:prior[0].score,name:null,root:-1,prev:prior[0]}];
  }
  for (let p=prior[0];p?.prev;p=p.prev) {
    if (!p.name) continue;
    const spans=timeline[p.index].spans;
    if (spans[0]?.name===p.name && spans[0].start===p.end) spans[0].start=p.start;
    else spans.unshift({start:p.start,end:p.end,name:p.name});
  }
  return refine(bars,timeline,protectedBars,byRoot);
}
