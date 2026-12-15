import {inferHarmony} from './harmony.js';

import {parseLabel,shiftedKey,shiftedLabel,colorFor} from './chord-display.js';
export * from './chord-display.js';

// A GP chord diagram may only be a fingering reminder. It describes its
// position, not every subsequent measure. Explicit N.C. still cancels chords
// until the next symbol, even when there are pitched notes in the break.
function readSymbols(score) {
  const staves=score.tracks.flatMap(track=>track.staves);
  let muted=false;
  return score.masterBars.map((master,i)=>{
    const duration=master.calculateDuration(),labels=new Map(),spans=[];
    for (const staff of staves) {
      for (const voice of staff.bars[i]?.voices ?? []) for (const beat of voice.beats) {
        const tick=Math.max(0,beat.displayStart);
        const chord=parseLabel(beat.chord?.name,true);
        const name=chord ?? parseLabel(beat.text,false);
        if (tick<duration && name!==null && (chord!==null || !labels.has(tick))) {
          labels.set(tick,name);
        }
      }
    }
    const events=[...labels].sort((a,b)=>a[0]-b[0]);
    const gap=muted ? 0 : events[0]?.[0] ?? duration;
    for (const [j,[start,name]] of events.entries()) {
      muted=!name;
      if (name) appendSpan(spans,start,events[j+1]?.[0] ?? duration,name);
    }
    return {duration,spans,gap};
  });
}

function appendSpan(spans,start,end,name) {
  const last=spans.at(-1);
  if (last?.name===name && last.end===start) last.end=end;
  else spans.push({start,end,name});
}

function resolveHarmony(score) {
  const written=readSymbols(score);
  if (written.every(bar=>bar.gap===bar.duration)) {
    return {timeline:inferHarmony(score),inferred:true,mixed:false};
  }
  // The unmarked prefix can be a whole measure. Keep every change in it,
  // but never let a prediction overlap a literal symbol or N.C.
  const windows=written.map(({gap,duration},i)=>{
    const prev=written[i-1]?.spans.at(-1),next=written[i+1]?.spans[0];
    const between=gap===duration && prev && prev.end===written[i-1].duration &&
      next?.start===0 && next.name===prev.name;
    return {gap,hold:between ? prev.name : null};
  });
  const notes=windows.some(w=>w.gap) ? inferHarmony(score,windows) : null;
  let inferred=false;
  const timeline=written.map(({duration,gap,spans},i)=>{
    if (!gap) return {duration,spans};
    const merged=notes[i].spans;
    if (merged.length) inferred=true;
    for (const span of spans) appendSpan(merged,span.start,span.end,span.name);
    return {duration,spans:merged};
  });
  return {timeline,inferred,mixed:inferred && written.some(bar=>bar.spans.length)};
}

export function chordMap(score,semitones=0) {
  const {timeline,inferred,mixed}=resolveHarmony(score);
  const palette=new Map();
  for (const [i,bar] of timeline.entries()) {
    const key=shiftedKey(score.masterBars[i].keySignature,semitones);
    for (const span of bar.spans) {
      span.name=shiftedLabel(span.name,semitones,key);
      if (!palette.has(span.name)) palette.set(span.name,colorFor(span.name,palette));
    }
  }
  return {timeline,palette,inferred,mixed};
}
