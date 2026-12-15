import {dataset,labels} from './data.mjs';
import {counts,summary,pairs} from './metrics.mjs';
import {segment} from '../../web/sections.js';
import {writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';

const split=process.argv[2]??'dev';
assert(['dev','test'].includes(split));
const asPrediction=parts=>parts.filter(s=>s.start).map(s=>({start:s.start,type:labels.indexOf(s.kind)}));
const rows=[],byType=labels.map(type=>({type,refs:0,before:0,after:0}));
for(const {work,refs,old,bars,melody} of dataset(split)){
  const boundaries=refs.filter(s=>s.start);
  const pred=segment(bars,melody).sections;
  const cols={};
  for(const [name,sections] of [['before',old],['after',pred]]){
    const guess=asPrediction(sections);
    cols[name]=counts(boundaries,guess,0);
    cols[name+'Near']=counts(boundaries,guess,1);
    for(const [a,b] of pairs(boundaries,guess,0)){
      if(a.type>=0&&b.type===a.type)byType[a.type][name]++;
    }
  }
  for(const a of boundaries)if(a.type>=0)byType[a.type].refs++;
  // Retain alternating anchors. Score only the additions against hidden marks.
  const anchors=refs.filter((_,i)=>i%2===0).map(({start,name})=>({start,name,kind:name}));
  const hidden=refs.filter((r,i)=>i%2&&r.start);
  const mixed=segment(bars,melody,anchors).sections;
  const kept=new Map(mixed.map(s=>[s.start,s.name]));
  for(const a of anchors)assert.equal(kept.get(a.start),a.name);
  const adds=asPrediction(mixed.filter(s=>s.inferred));
  cols.partial=counts(hidden,adds,0);
  const complete=segment(bars,melody,refs.map(({start,name})=>({start,name,kind:name}))).sections;
  const extra=complete.filter(p=>p.inferred).length;
  rows.push({extra,work,bars:bars.length,tracks:bars[0].activity.length,anchors:anchors.length,...cols});
}

function compare(rows){
  const fields=['before','after','beforeNear','afterNear','partial'];
  const better=rows.filter(x=>x.after.f1>x.before.f1).length;
  const worse=rows.filter(x=>x.after.f1<x.before.f1).length;
  return {expanded:rows.filter(r=>r.extra>0).length,added:rows.reduce((n,r)=>n+r.extra,0),...Object.fromEntries(fields.map(k=>[k,summary(rows.map(row=>row[k]))])),
    better,worse,tied:rows.length-better-worse,anchors:rows.reduce((n,x)=>n+x.anchors,0)};
}
const result={split,all:compare(rows),byType,single:compare(rows.filter(r=>r.tracks===1)),
  multi:compare(rows.filter(r=>r.tracks>1))};
writeFileSync('work/section-eval/'+split+'-scores.json',JSON.stringify({result,rows}));
console.log(JSON.stringify(result.all));
console.table(byType);
for(const key of ['single','multi'])console.log(key,result[key].after.songs,result[key].before.f1,result[key].after.f1);
