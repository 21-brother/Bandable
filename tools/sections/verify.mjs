// Reparse unseen scores to verify that the cached benchmark matches the UI path.
import {readFileSync} from 'node:fs';
import {corpus,decode} from '../bench-harmony.mjs';
import {chordMap} from '../../web/chords.js';
import {melodyAnalysis} from '../../web/melody.js';
import {analyseSections} from '../../web/sections.js';
import {analyseSections as before} from '../../work/section-eval/before.mjs';
import {packIds,dataset,root,labels} from './data.mjs';
import {counts} from './metrics.mjs';
import assert from 'node:assert/strict';

const dir=process.argv[2];
const results=JSON.parse(readFileSync(root+'test-scores.json')).rows;
const needed=new Map();
let index=0;
for(const {hash,refs} of dataset('test'))needed.set(hash,{refs,row:results[index++]});
const times=[],rawTimes=[];
const stride=Number(process.argv[3]??1);
for(const id of packIds.slice(310).filter((_,i)=>i%stride===0)){
  for(const {hash,ext,raw} of corpus(dir,String(id))){
    if(!needed.has(hash))continue;
    const {refs,row}=needed.get(hash);needed.delete(hash);
    const score=decode(raw,ext);
    for(const b of score.masterBars)b.section=null;
    const harmony=chordMap(score),melody=melodyAnalysis(score,harmony);
    for(const [name,fn] of [['before',before],['after',analyseSections]]){
      const start=performance.now();
      const {sections}=fn(score,harmony,melody);
      (name==='before'?rawTimes:times).push(performance.now()-start);
      const got=sections.slice(1).map(p=>({start:p.start,type:labels.indexOf(p.kind)}));
      assert.deepEqual(counts(refs.filter(r=>r.start),got,0),row[name],hash);
    }
  }
}
if(stride===1)assert.equal(needed.size,0);
for(const v of [rawTimes,times]){
  v.sort((a,b)=>a-b);
  console.log({n:v.length,median:v[Math.floor(v.length/2)],p95:v[Math.floor(v.length*.95)]});
}
