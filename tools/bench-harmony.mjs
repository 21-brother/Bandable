// Offline evaluation. No files are written or uploaded. Use an independent
// pack list for validation and exclude the development packs before parsing.
// node tools/bench-harmony.mjs DIR --packs=10,20 --exclude=30,40 [--baseline=PATH]
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {parseArgs} from 'node:util';
import * as alpha from '@coderline/alphatab/core';
import {loadOriginal} from '../gtp.mjs';
import {validateScore} from '../safety.mjs';
import {titleKey} from '../work-title.mjs';
import {parseLabel} from '../web/chords.js';
import {inferHarmony,forms} from '../web/harmony.js';

const letters={C:0,D:2,E:4,F:5,G:7,A:9,B:11};
const pitch=s=>(letters[s[0]]+(s[1]==='#'?1:s[1]==='b'?-1:0)+12)%12;
const aliases=new Map([['7M','maj7'],['M7','maj7'],['Δ7','maj7'],['min','m'],['maj',''],['M','']]);
export function symbol(name) {
  const parts=/^([A-G][#b]?)(.*?)(?:\/([A-G][#b]?)|\(on\s*([A-G][#b]?)\))?$/.exec(name);
  if (!parts) return null;
  const [,letter,suffix,slash,on]=parts;
  const quality=aliases.get(suffix)??suffix;
  if (!/^(?:maj|min|dim|aug|sus|add|omit|no|alt|m|M|Δ|°|ø|[0-9+#b(),/-])*$/.test(quality)) return null;
  const root=pitch(letter),bass=slash||on?pitch(slash||on):null;
  return {name,root,quality,bass,id:[root,quality,bass].join(':')};
}

// Collapse duplicate staves and omit points where the sources disagree.
export function references(score) {
  const bins=new Map();
  for (const track of score.tracks) for (const staff of track.staves) {
    for (const [i,bar] of staff.bars.entries()) for (const voice of bar.voices) {
      for (const beat of voice.beats) {
        const t=beat.displayStart;
        if (t<0 || t>=score.masterBars[i].calculateDuration()) continue;
        const name=parseLabel(beat.chord?.name,true)??parseLabel(beat.text,false);
        if (name===null) continue;
        const ref=symbol(name);
        if (name && !ref) continue;
        const key=i+'@'+t;
        if (!bins.has(key)) bins.set(key,{i,t,ref});
        else if (bins.get(key)?.ref?.id!==ref?.id) bins.set(key,null);
      }
    }
  }
  return [...bins.values()].filter(x=>x?.ref).sort((a,b)=>a.i-b.i||a.t-b.t);
}

// Score naming and musical equivalence separately. A slash bass outside
// the written chord (Am/F) is not an inversion. Skip unknown spellings
// rather than guessing their intervals. Strict "full" never gives partial credit.
const intervals=new Map(forms.map(([quality,...steps])=>[quality,steps]));
function pitchSet(c){
  const steps=intervals.get(c.quality);
  if(!steps)return null;
  let mask=1<<c.root;
  for(const n of steps)mask|=1<<((c.root+n)%12);
  if(c.bass!==null)mask|=1<<c.bass;
  return mask;
}

const metrics=['exact','full','root','quality','empty','extraBass','triadAsPower',
  'power','slash','extended','rootChange','inversion','foreignBass','bassAsRoot','slashSound','falseSlash'];
export function measure(timeline,points) {
  const hits=Object.fromEntries(metrics.map(key=>[key,[0,0]]));
  function count(key,matched) {
    if (matched) hits[key][0]++;
    hits[key][1]++;
  }
  let last=null;
  for (const {i,t,ref} of points) {
    const span=timeline[i].spans.find(s=>s.start<=t && t<s.end);
    const pred=span && symbol(span.name);
    const root=ref.root===pred?.root,quality=root && ref.quality===pred.quality;
    const full=ref.id===pred?.id;
    count('exact',ref.name===pred?.name);
    count('full',full);
    count('root',root);
    count('quality',quality);
    count('empty',!pred);
    if (ref.bass===null) {
      count('extraBass',quality && pred.bass!==null);
      count('falseSlash',pred?.bass!=null);
    } else {
      count('slash',full);
      count('bassAsRoot',ref.bass!==ref.root && pred?.root===ref.bass);
      const steps=intervals.get(ref.quality);
      if(steps&&ref.bass!==ref.root){
        const interval=(ref.bass-ref.root+12)%12;
        count(steps.includes(interval)?'inversion':'foreignBass',full);
        count('slashSound',pred && (pred.bass??pred.root)===ref.bass && pitchSet(pred)===pitchSet(ref));
      }
    }
    if (ref.quality==='' || ref.quality==='m') count('triadAsPower',root && pred.quality==='5');
    if (ref.quality==='5') count('power',full);
    if (/[79]/.test(ref.quality)) count('extended',full);
    // Sparse annotation is not a reference for timing in the intervening gap.
    if (last && i-last.i<=1 && ref.root!==last.ref.root) count('rootChange',root && last.root);
    last={i,ref,root};
  }
  return hits;
}

const mean=xs=>xs.length?xs.reduce((a,b)=>a+b,0)/xs.length:null;
const pct=v=>v===null?null:Number((100*v).toFixed(2));
// Average marked points within each score, versions within each work, then
// works. Each slice has its own denominator. Missing predictions count as misses.
function workRates(rows,key) {
  const groups=new Map();
  let hits=0,total=0;
  for (const {work,scores} of rows) {
    const [n,d]=scores[key];
    if (!d) continue;
    if (!groups.has(work)) groups.set(work,[]);
    groups.get(work).push(n/d);
    hits+=n;
    total+=d;
  }
  const rates=new Map();
  for (const [work,values] of groups) rates.set(work,mean(values));
  return {hits,total,rates};
}

export function summarize(rows,baseline) {
  const result={};
  for (const key of metrics) {
    const {rates,hits,total}=workRates(rows,key);
    const metric={works:rates.size,byWork:pct(mean([...rates.values()])),
      hits,total,byPoint:total?pct(hits/total):null};
    if (baseline) {
      const before=workRates(baseline,key).rates;
      let higher=0,lower=0;
      for (const [work,now] of rates) {
        const delta=now-before.get(work);
        if (delta>1e-9) higher++;
        if (delta< -1e-9) lower++;
      }
      metric.paired={higher,lower,same:rates.size-higher-lower};
    }
    result[key]=metric;
  }
  return result;
}

// Printed shapes need not match concert pitches with a capo or alternate tuning.
const guitar='64,59,55,50,45,40';
const tunings=new Set([guitar,'43,38,33,28','43,38,33,28,23',guitar+',35']);
export function comparable(score) {
  const staves=score.tracks.flatMap(t=>t.staves).filter(s=>!s.isPercussion);
  return staves.some(s=>s.tuning?.join()===guitar) &&
    staves.every(s=>!s.capo && (!s.tuning?.length || tunings.has(s.tuning.join())));
}

export function* corpus(dir,list) {
  for (const id of list.split(',').filter(Boolean)) {
    if (!/^\d+$/.test(id)) throw Error('Expected numeric pack ids');
    const path=join(dir,id.padStart(4,'0')+'.riffpack');
    for (const item of JSON.parse(readFileSync(path,'utf8')).items) {
      const raw=Buffer.from(item.file.split(',').at(-1),'base64');
      const hash=createHash('sha256').update(raw).digest('hex');
      // Title-only grouping is conservative: the artist field can be a transcriber.
      yield {raw,hash,ext:item.ext,work:titleKey(item.title)||hash};
    }
  }
}

export function decode(raw,ext) {
  validateScore(raw,ext);
  const settings=new alpha.Settings();
  settings.importer.gp3To5encoding='gb18030';
  const bytes=new Uint8Array(raw);
  return ['gtp','mid','midi'].includes(ext)?loadOriginal(bytes,alpha,ext):alpha.importer.ScoreLoader.loadScoreFromBytes(bytes,settings);
}

export function evaluate(dir,{packs,exclude=''},engines) {
  const blocked=new Set(),seen=new Set();
  for (const {work,hash} of corpus(dir,exclude)) {
    blocked.add(work);
    seen.add(hash);
  }
  const skips={excluded:0,duplicate:0,tuning:0,unmarked:0};
  const runs=Object.entries(engines).map(([name,infer])=>({name,infer,rows:[],ms:0}));
  for (const {work,hash,raw,ext} of corpus(dir,packs)) {
    if (blocked.has(work)) { skips.excluded++; continue; }
    if (seen.has(hash)) { skips.duplicate++; continue; }
    seen.add(hash);
    const score=decode(raw,ext);
    if (!comparable(score)) { skips.tuning++; continue; }
    const points=references(score);
    if (!points.length) { skips.unmarked++; continue; }
    for (const track of score.tracks) for (const staff of track.staves) {
      for (const bar of staff.bars) for (const voice of bar.voices) for (const beat of voice.beats) {
        beat.text=null;
        beat.chordId=null;
      }
    }
    for (const run of runs) {
      const start=performance.now();
      const timeline=run.infer(score);
      run.ms+=performance.now()-start;
      run.rows.push({work,scores:measure(timeline,points)});
    }
  }
  if (!runs[0].rows.length) throw Error('No comparable scores found');
  const report={skips,scores:runs[0].rows.length};
  const baseline=runs.find(run=>run.name==='baseline');
  for (const run of runs) {
    report[run.name]={ms:Math.round(run.ms),...summarize(run.rows,run===baseline?null:baseline?.rows)};
  }
  return report;
}

if (import.meta.main) {
  alpha.Logger.logLevel=alpha.LogLevel.Error;
  const {values,positionals:[dir]}=parseArgs({allowPositionals:true,options:{
    packs:{type:'string'},exclude:{type:'string'},baseline:{type:'string'}}});
  if (!dir || !values.packs) throw Error('Expected DIR --packs=1,2,3');
  const engines={};
  if (values.baseline) engines.baseline=(await import(pathToFileURL(values.baseline))).inferHarmony;
  engines.current=inferHarmony;
  console.log(JSON.stringify(evaluate(dir,values,engines),null,2));
}
