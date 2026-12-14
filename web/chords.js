import {inferHarmony} from './harmony.js';

const pitchClass = {C:0,D:2,E:4,F:5,G:7,A:9,B:11};
const hues = [12,174,46,300,337,139,185,210,94,246,28,65];
const minorHues = [285,195,163,25,80,355,314,119,235,271,58,103];
const noChord = /^N\.?\s?C\.?$/i;

export function parseLabel(label, structured) {
  const name = label?.trim().replaceAll('♯','#').replaceAll('♭','b');
  if (!name || name.length>40) return null;
  if (noChord.test(name)) return '';
  // Free text can also contain lyrics, directions and section names.
  if (!structured && !/^[A-G][#b]?(?:(?:maj|min|dim|aug|sus|add|omit|no|alt|m|M|Δ|°|ø|[0-9+#b(),-]))*(?:\/(?:[A-G][#b]?|9))?$/.test(name)) return null;
  return name;
}

// alphaTab stores signatures as signed steps on the circle of fifths.
export function shiftedKey(key, semitones) {
  if (semitones%12===0) return key;
  const fifths=(key+semitones*7+126)%12-6;
  return fifths===-6 && key>=0 ? 6 : fifths;
}

export function shiftedLabel(name, semitones, key) {
  if (!name || semitones%12===0) return name;
  const names=key<0 ? 'C Db D Eb E F Gb G Ab A Bb B' : 'C C# D D# E F F# G G# A A# B';
  // Only transpose the root and slash bass, leaving e.g. 7b9 and 6/9 intact.
  return name.replace(/(^|\/)([A-G])([#b♯♭]?)/g,(_,prefix,note,sign)=>{
    const pitch=pitchClass[note]+(sign==='#'||sign==='♯'?1:sign?-1:0);
    return prefix+names.split(' ')[(pitch+semitones+24)%12];
  });
}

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

export function colorFor(name,palette) {
  const [,root,accidental,quality]=name.match(/^([A-G])([b#]?)(.*)$/) || [];
  const index=(pitchClass[root]+(accidental==='#'?1:accidental==='b'?-1:0)+12)%12;
  let hue=(/^m(?!aj)/.test(quality)?minorHues:hues)[index] ?? 30;
  if (root && /^(?:m|min|maj)?$/.test(quality)) return hue;
  // Separate similarly named chords such as C, C7 and Cmaj7 in one score.
  hue=(hue+47)%360;
  const gap=Math.min(26,150/(palette.size+1));
  for (let n=0;n<24;n++) {
    if (![...palette.values()].some(h=>Math.abs((h-hue+540)%360-180)<gap)) break;
    hue=(hue+137)%360;
  }
  return hue;
}

export function positionAt(bar,tick,duration) {
  const {x,w}=bar.lineAlignedBounds;
  if (!tick) return x;
  if (tick>=duration) return x+w;
  // Chord changes may land between two beats on a simplified or resting part.
  let before=0, after=duration, left=x, right=x+w;
  for (const staff of bar.bars) for (const bound of staff.beats) {
    if (bound.beat.graceType || bound.beat.isEmpty) continue;
    const time=bound.beat.displayStart;
    const edge=bound.realBounds.x;
    if (time===tick) return edge;
    if (time<tick && time>=before) { before=time; left=edge; }
    if (time>tick && time<after) { after=time; right=edge; }
  }
  return left+(right-left)*(tick-before)/(after-before);
}

export function paintChords(layer,lookup,map,options) {
  layer.classList.toggle('with-colors',options.colors);
  const fragment=document.createDocumentFragment();
  for (const system of lookup?.staffSystems ?? []) for (const bar of system.bars) {
    const {duration,spans,marker}=map.timeline[bar.index];
    const {y,h}=bar.lineAlignedBounds;
    // Place badges below the last staff, dynamics and lyrics in the reserved system gap.
    const bottom=Math.max(y+h+9,bar.visualBounds.y+bar.visualBounds.h)+21;
    if (marker) {
      const tag=document.createElement('span');
      tag.className='key-mark';
      tag.textContent=marker;
      const {x,w}=bar.lineAlignedBounds;
      const end=options.labels && spans.length ? positionAt(bar,spans[0].end,duration) : x+w;
      const room=end-x-(options.labels && spans.length?Math.min(end-x,spans[0].name.length*9+22):0);
      // Keep both labels legible even for a very short first chord.
      if (w<70) tag.textContent=marker.replace(' 大调','').replace(' 小调','m');
      Object.assign(tag.style,{left:(x+3)+'px',top:(room<68?bottom+1:bottom-20)+'px',maxWidth:(w-5)+'px'});
      fragment.append(tag);
    }
    for (const {start,end,name} of spans) {
      const left=positionAt(bar,start,duration), right=positionAt(bar,end,duration);
      if (right<=left) continue;
      const block=document.createElement('div');
      block.dataset.chord=name;
      block.style.setProperty('--hue',map.palette.get(name));
      Object.assign(block.style,{left:left+'px',top:(y-9)+'px',width:(right-left)+'px',height:(bottom-y+9)+'px'});
      fragment.append(block);
      if (!options.labels) continue;
      const badge=document.createElement('span');
      badge.className='chord-name';
      badge.textContent=name;
      if (right-left<name.length*9+22) {
        badge.classList.add('narrow');
        badge.style.fontSize=Math.max(9,Math.min(13,(right-left-6)/(.65*name.length)))+'px';
      }
      block.append(badge);
    }
  }
  layer.replaceChildren(fragment);
}

export function showLegend(legend,map,options) {
  legend.replaceChildren();
  if (!map.palette.size) {
    legend.textContent='没有可识别的和弦';
    return;
  }
  const type=options.format==='name'?'和弦':'级数';
  legend.append(options.capo&&options.format==='name'?'Capo '+options.capo+' 按法':map.unknown?'调性未确定，显示名称':(map.reviewed?'精校':map.mixed?'原谱＋推测':map.inferred?'推测':'原谱')+type);
  for (const [name,hue] of map.palette) {
    const swatch=document.createElement('span');
    swatch.textContent=name;
    swatch.style.setProperty('--hue',hue);
    legend.append(swatch);
  }
}
