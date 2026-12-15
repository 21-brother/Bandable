import {colorFor, shiftedKey, shiftedLabel, parseLabel} from './chord-display.js';
import {keyName} from './keys.js';

const pc={C:0,D:2,E:4,F:5,G:7,A:9,B:11};
const mod=n=>(n%12+12)%12;
const pitch=root=>mod(pc[root[0]]+(root[1]==='b'?-1:root[1]==='#'?1:0));
const major=[0,2,4,5,7,9,11], minor=[0,2,3,5,7,8,10];
const romans=['I','II','III','IV','V','VI','VII'];
const minorPrefix=/^(?:min|m(?!aj)|-)/;

function parse(name) {
  const match=/^([A-G][#b]?)(.*?)(?:\/([A-G][#b]?))?$/.exec(name);
  if (!match) return null;
  const [,root,quality,bass]=match;
  // Leave unrecognised free-form symbols intact rather than guessing.
  if (!/^(?:maj|min|dim|aug|sus|add|omit|no|alt|m|M|Δ|°|ø|[0-9+#b(),/-])*$/.test(quality)) return null;
  return {root,quality,bass,pitch:pitch(root)};
}

function degree(root,key,numeric) {
  const scale=key.minor?minor:major;
  const interval=mod(pitch(root)-7*key.fifths-(key.minor?9:0));
  let index=scale.indexOf(interval);
  let sign='';
  if (index<0) {
    // Prefer the written letter for chromatic chords, e.g. #IV vs bV.
    const letter='CDEFGAB'.indexOf(root[0]);
    const tonic=((key.fifths*4+(key.minor?5:0))%7+7)%7;
    const spelled=(letter-tonic+7)%7;
    const below=scale.indexOf(mod(interval-1)), above=scale.indexOf(mod(interval+1));
    const sharp=spelled===below || (spelled!==above && key.minor && interval===11);
    index=sharp?below:above;
    sign=sharp?'♯':'♭';
  }
  return sign+(numeric?String(index+1):romans[index]);
}

export function chordDegree(name,key,format='roman') {
  const chord=parse(name);
  if (!chord || key?.fifths==null) return name;
  const {root,quality,bass}=chord;
  const numeric=format==='number';
  let label=degree(root,key,numeric),suffix=quality;
  if (numeric) {
    // Separate the scale degree from added intervals (G7 in C is 5⁷).
    suffix=quality.replace(/\d/g,d=>'⁰¹²³⁴⁵⁶⁷⁸⁹'[Number(d)]);
  } else {
    if (/^(dim|°|ø|m7b5)/.test(quality) || minorPrefix.test(quality)) label=label.toLowerCase();
    suffix=quality.replace(/^m7b5/,'ø7').replace(/^dim/,'°').replace(/^aug/,'+').replace(minorPrefix,'');
  }
  // A slash denotes a bass note. Use a number so it cannot be mistaken for V/V.
  return label+suffix+(bass?'/'+degree(bass,key,true):'');
}

function triad(chord,key,neighbours) {
  const {root,quality:q}=chord;
  if (/^(dim|°|ø)/.test(q) || (minorPrefix.test(q) && q.includes('b5'))) return root+'dim';
  if (/^(aug|\+)/.test(q) || q.includes('#5')) return root+'aug';
  if (minorPrefix.test(q)) return root+'m';
  if (q==='5') return root+'5';
  if (q.includes('sus') || q.includes('no3') || q.includes('omit3')) {
    for (const next of neighbours) {
      if (!next || next.pitch!==chord.pitch || /sus|no3|omit3|^5$/.test(next.quality)) continue;
      return triad(next,key,[]);
    }
    if (/^7/.test(q)) return root;
    if (key?.fifths!=null) {
      const relative=mod(chord.pitch-7*key.fifths);
      if ([2,4,9].includes(relative)) return root+'m';
    }
    if (key?.fifths==null) return root+'5';
  }
  return root;
}

// Project the immutable original chord timeline for the entire band. Neither
// simplified symbols nor transposed labels are ever fed back to key detection.
export function annotationMap(source,sections,shift,options) {
  const palette=new Map(),timeline=[];
  let index=0,unknown=false;
  const events=[];
  for (const [i,bar] of source.timeline.entries()) {
    if (sections[index+1]?.start===i) index++;
    const key=sections[index];
    const marker=options.keys && key.start===i && key.fifths!==null ? keyName(key,shift) : '';
    const out={duration:bar.duration,spans:[],marker};
    timeline.push(out);
    if (!options.labels && !options.colors) continue;
    for (const span of bar.spans) {
      events.push({bar:i,out,key,span,chord:parse(span.name)});
    }
  }
  for (const [i,event] of events.entries()) {
    const {out,key,span,chord,bar}=event;
    let symbol=span.name;
    if (options.simple && chord) {
      const neighbours=[events[i+1],events[i-1]].map((e,j)=>{
        if (!e || e.key!==key || Math.abs(e.bar-bar)>1) return null;
        const [left,right]=j?[e,event]:[event,e];
        const touching=e.bar===bar ? left.span.end===right.span.start
          : left.span.end===left.out.duration && right.span.start===0;
        return touching?e.chord:null;
      });
      symbol=triad(chord,key,neighbours);
    }
    let name;
    if (options.format==='name' || key.fifths===null) {
      if (key.fifths===null && options.format!=='name') unknown=true;
      const fingeringShift=shift-(options.capo||0);
      name=shiftedLabel(symbol,fingeringShift,shiftedKey(key.fifths??0,fingeringShift));
    } else name=chordDegree(symbol,key,options.format);
    const prev=out.spans.at(-1);
    if (prev?.name===name && prev.end===span.start) prev.end=span.end;
    else out.spans.push({...span,name});
    if (!palette.has(name)) {
      const hue=options.format==='name' || key.fifths===null
        ? colorFor(name,palette) : degreeHue(symbol,key,palette);
      palette.set(name,hue);
    }
  }
  return {timeline,palette,unknown,inferred:source.inferred,mixed:!!source.mixed,reviewed:!!source.reviewed};
}

// The colour legend lists unique symbols. The practice strip instead keeps
// repetitions in score order and joins sustained runs across bar lines.
export function progression(timeline,sections) {
  const changes=new Set(sections.map(section=>section.start));
  const runs=[];
  for (const [i,bar] of timeline.entries()) for (const span of bar.spans) {
    const prev=runs.at(-1);
    if (prev && !changes.has(i) && prev.name===span.name && prev.last===i-1 &&
        !span.start && prev.end===timeline[i-1].duration) {
      prev.last=i;
      prev.end=span.end;
    } else runs.push({name:span.name,first:i,last:i,start:span.start,end:span.end});
  }
  return runs;
}

// Keep degree colours stable across modulations and global transpositions.
function degreeHue(symbol,key,palette) {
  const chord=parse(symbol);
  if (!chord) return colorFor(symbol,palette);
  const shift=-mod(7*key.fifths+(key.minor?9:0));
  return colorFor(shiftedLabel(symbol,shift,0),palette);
}

// alphaTab also draws chord names from text fields. Suppress only recognised
// chord symbols on the playback copy, preserving lyrics and performance text.
export function hideNativeLabels(score) {
  for (const track of score.tracks) for (const staff of track.staves) {
    for (const bar of staff.bars) for (const voice of bar.voices) for (const beat of voice.beats) {
      if (parseLabel(beat.text,false)) beat.text=null;
    }
  }
}
