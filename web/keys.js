import {shiftedKey} from './chord-display.js';
import {melodyAnalysis} from './melody.js';

// Index by signed fifths, keeping enharmonic spellings from the written score.
const major='C♭ G♭ D♭ A♭ E♭ B♭ F C G D A E B F♯ C♯'.split(' ');
const minor='A♭ E♭ B♭ F C G D A E B F♯ C♯ G♯ D♯ A♯'.split(' ');
const pc={C:0,D:2,E:4,F:5,G:7,A:9,B:11};
const mod=n=>(n%12+12)%12;

export function keyName(section,shift=0) {
  if (!section || section.fifths===null) return '未确定';
  const index=shiftedKey(section.fifths,shift)+7;
  return section.minor ? minor[index]+' 小调' : major[index]+' 大调';
}

function chordRoot(name) {
  const match=/^([A-G])([b#]?)(.*)/.exec(name);
  if (!match) return null;
  const [,letter,alter,quality]=match;
  return {root:mod(pc[letter]+(alter==='b'?-1:alter==='#'?1:0)),seventh:/^(7|9|13)/.test(quality),
    minor:/^m(?!aj)/.test(quality), ambiguous:/^(sus|5|dim|aug)/.test(quality)};
}

function measure(staves,bar,i) {
  const weights=new Float64Array(12);
  let sum=0;
  for (const staff of staves) for (const voice of staff.bars[i]?.voices ?? []) {
    for (const beat of voice.beats) {
      if (beat.graceType || beat.isRest) continue;
      for (const note of beat.notes) {
        if (note.isPercussion || note.isDead || !Number.isInteger(note.realValue)) continue;
        const weight=beat.displayDuration*(beat.displayStart===0 ? 1.3 : 1);
        weights[mod(note.realValue)]+=weight;
        sum+=weight;
      }
    }
  }
  if (sum) for (let p=0;p<12;p++) weights[p]/=sum;
  const chords=[];
  for (const span of bar.spans) {
    const chord=chordRoot(span.name);
    if (chord) chords.push({...chord,weight:(span.end-span.start)/bar.duration});
  }
  return {weights,chords};
}

const keys=Array.from({length:24},(_,i)=>{
  const fifths=i%12-5, minor=i>=12, tonic=mod(fifths*7+(minor?9:0));
  const scale=[0,2,4,5,7,9,11].map(n=>mod(7*fifths+n));
  return {fifths,minor,tonic,scale};
});

function fit(key,measure,previous,next) {
  const {weights,chords}=measure;
  const {tonic,scale,minor}=key;
  let value=.42*weights[tonic]+.15*weights[mod(tonic+7)];
  for (let p=0;p<12;p++) {
    if (!scale.includes(p) && !(minor && mod(p+1)===tonic)) value-=2.5*weights[p];
  }
  for (const [i,chord] of chords.entries()) {
    const degree=scale.indexOf(chord.root);
    const dominant=mod(chord.root-tonic)===7;
    const inKey=degree>=0 && (chord.ambiguous || [1,2,5,6].includes(degree)===chord.minor ||
      (dominant && minor));
    // An applied dominant borrows the leading tone of its target. Avoid
    // charging both the altered third and the entire chord as a key error.
    const target=mod(chord.root+5);
    const applied=!inKey && !chord.minor && !chord.ambiguous && scale.includes(target)
      && (chord.seventh || (chords[i+1]??next)?.root===target);
    if (applied) {
      const third=mod(chord.root+4);
      if (!scale.includes(third) && !(minor && mod(third+1)===tonic)) {
        value+=1.8*Math.min(weights[third],chord.weight);
      }
      value-=.18*chord.weight;
    } else if (!inKey) value-=.83*chord.weight;
    else if (chord.root===tonic) {
      // A suspension resolving to a triad is a fresh arrival on the same root.
      const held=previous?.root===tonic && previous.minor===chord.minor &&
        previous.ambiguous===chord.ambiguous && previous.seventh===chord.seventh;
      value+=(held ? .18 : .58)*chord.weight;
      // A minor v lacks the leading tone that makes V–i decisive.
      if (previous && mod(previous.root-tonic)===7) value+=previous.minor ? .32 : .85;
    } else if (dominant) value+=(chord.minor ? .08 : .16)*chord.weight;
    previous=chord;
  }
  return value;
}

// Jointly choose key and section boundaries. A new inferred key needs at
// least four measures of support and must outweigh a change penalty.
function inferSections(measures,written,predictions,groups=[],inferredChords=false) {
  const n=measures.length, minimum=Math.min(4,n);
  const values=measures.map((m,i)=>{
    const previous=measures[i-1]?.chords.at(-1);
    const next=measures[i+1]?.chords[0];
    // The neural estimate is supporting evidence, never a hard label.
    // Cap its contribution so one bar cannot pay the modulation penalty.
    return keys.map(key=>{
      const model=predictions?.[i]?.[key.tonic+(key.minor?12:0)] ?? 0;
      return fit(key,m,previous,next)+.55*model;
    });
  });
  // Inferred chords and the notes they come from are correlated evidence.
  // In long scores there are more chances for a spurious short run. Use a
  // bounded model-selection penalty while keeping short exercises responsive.
  const uncertainty=inferredChords?Math.min(1.8,.5*Math.log2(Math.max(1,n/16))):0;
  const cost=new Float64Array(n).fill(2.15+uncertainty);
  for (const {length,copies} of groups) {
    if (length<8) continue;
    // Only share evidence if the backing harmony follows the same
    // transposition as the melody. Reharmonizations remain independent.
    const aligned=copies.filter(c=>{
      let same=0;
      for (let j=0;j<length;j++) {
        const a=measures[copies[0].start+j].chords[0],b=measures[c.start+j].chords[0];
        if (a && b && mod(a.root-copies[0].shift)===mod(b.root-c.shift)) same++;
      }
      return same>=length*.55;
    });
    if (aligned.length<2) continue;
    for (let j=0;j<length;j++) {
      const rows=aligned.map(c=>values[c.start+j]);
      for (const [i,c] of aligned.entries()) {
        // Fifths advance seven steps for a semitone. Preserve the mode.
        values[c.start+j]=rows[i].map((local,k)=>{
          const pooled=aligned.reduce((sum,other,r)=>sum+rows[r][
            (k>=12?12:0)+mod(k+7*(other.shift-c.shift))],0)/aligned.length;
          return .55*local+.45*pooled;
        });
        if (j>0 && j<length-1) cost[c.start+j]+=1.35;
      }
    }
  }
  const sums=[new Float64Array(keys.length)];
  for (const [i,row] of values.entries()) sums.push(row.map((value,k)=>value+sums[i][k]));
  // A supplied key fixes the opening, but later unmarked changes remain possible.
  const matches=key=>written && key.tonic===written.tonic && key.minor===written.minor;
  const starts=keys.map(key=>({start:0,score:!written || matches(key) ? 0 : -Infinity}));
  const best=[];
  for (let end=minimum;end<=n;end++) {
    const split=end-minimum;
    for (const [k,key] of keys.entries()) {
      if (best[split]) {
        const score=best[split].score-cost[split]-sums[split][k];
        if (score>starts[k].score) starts[k]={start:split,score};
      }
      const score=starts[k].score+sums[end][k];
      if (!best[end] || score>best[end].score) best[end]={score,key,start:starts[k].start};
    }
  }
  const sections=[];
  for (let end=n;end>0;) {
    const {start,key}=best[end];
    sections.unshift({start,fifths:matches(key)?written.fifths:key.fifths,minor:key.minor,
      inferred:start!==0 || !written});
    end=start;
  }
  // A held chord alone cannot establish a new tonal centre.
  const result=[];
  for (const [i,section] of sections.entries()) {
    const prev=result.at(-1);
    if (prev) {
      if (prev.fifths===section.fifths && prev.minor===section.minor) continue;
      const roots=new Set(), tones=new Set();
      for (let j=section.start;j<(sections[i+1]?.start ?? n);j++) {
        for (const chord of measures[j].chords) roots.add(chord.root);
        measures[j].weights.forEach((w,p)=>{if (w) tones.add(p);});
      }
      if (roots.size<2 && tones.size<5) continue;
    }
    result.push(section);
  }
  return result;
}

export function prepareKeys(score,harmony,melody) {
  const staves=score.tracks.flatMap(t=>t.staves.filter(s=>!s.isPercussion));
  const unknown=[{start:0,fifths:null,minor:false,inferred:false}];
  if (!staves.length) return {sections:unknown};
  // Prefer a pitched staff with explicit changes, never a drum track's defaults.
  let sections=[];
  for (const staff of staves) {
    const changes=[];
    for (const [start,bar] of staff.bars.entries()) {
      const fifths=bar.keySignature ?? 0, minor=bar.keySignatureType===1;
      if (changes.at(-1)?.fifths!==fifths || changes.at(-1)?.minor!==minor) {
        changes.push({start,fifths,minor,inferred:false});
      }
    }
    if (changes.length>sections.length) sections=changes;
  }
  if (sections.length!==1) return {sections:sections.length?sections:unknown};
  const first=sections[0];
  // alphaTab also uses zero sharps/flats and Major when metadata is absent.
  const written=first.fifths || first.minor ?
    {...first,tonic:mod(7*first.fifths+(first.minor?9:0))} : null;
  const measures=harmony.timeline.map((bar,i)=>measure(staves,bar,i));
  if (!written && !measures.some(m=>m.chords.length)) {
    const tones=new Set();
    for (const {weights} of measures) weights.forEach((w,p)=>{if (w) tones.add(p);});
    if (tones.size<5) return {sections:unknown};
  }
  if (melody===undefined) melody=melodyAnalysis(score,harmony);
  const groups=melody?.groups??[];
  const inferredChords=harmony.inferred;
  return {sections:inferSections(measures,written,undefined,groups,inferredChords),measures,written,groups,inferredChords};
}

export function refineKeys(analysis,predictions) {
  const {sections,measures,written}=analysis;
  if (!measures || predictions?.length!==measures.length) return sections;
  return inferSections(measures,written,predictions,analysis.groups,analysis.inferredChords);
}

export function keySections(score,harmony,predictions) {
  return refineKeys(prepareKeys(score,harmony),predictions);
}

// The playback order can contain repeats and alternate endings.
export function playingPosition(bars,tick) {
  let lo=0,hi=bars.length;
  while (lo<hi) {
    const mid=(lo+hi)>>>1;
    if (bars[mid].start<=tick) lo=mid+1;
    else hi=mid;
  }
  const bar=bars[Math.max(0,lo-1)];
  return {index:bar?.masterBar.index ?? 0,offset:Math.max(0,tick-(bar?.start??0))};
}

export function playingBar(bars,tick) { return playingPosition(bars,tick).index; }
