import assert from 'node:assert/strict';
import {symbol,references,measure,summarize} from '../tools/bench-harmony.mjs';
import {titleKey} from '../work-title.mjs';

assert.equal(titleKey("Don't say lazy[完整版总谱]"),titleKey("don't say lazy[完整版]全乐器版2"));
assert.equal(symbol('Eb7M').id,symbol('D#maj7').id);
assert.equal(symbol('C(onG#)').id,symbol('C/Ab').id);
assert.notEqual(symbol('C6/9').id,symbol('C6').id);
assert.notEqual(symbol('Em').id,symbol('E5').id);
assert.notEqual(symbol('F').id,symbol('F/A').id);
assert.equal(symbol('Guitar'),null);
const staff=labels=>({bars:[{voices:[{beats:labels.map((text,j)=>({text,displayStart:j*480}))}]}]});
const score={tracks:[{staves:[staff(['C','Dm','Eb','N.C.','G/B','A']),staff(['C','E','D#','C','G/B','A'])]}],
  masterBars:[{calculateDuration:()=>2400}]};
const refs=references(score);
assert.deepEqual(refs.map(x=>x.t),[0,960,1920]);
const samples=[{name:'C/G',start:0,end:960},{name:'D#',start:960,end:1920}];
const result=measure([{spans:samples}],refs);
assert.deepEqual(result.full,[1,3]);
assert.deepEqual(result.root,[2,3]);
assert.deepEqual(result.extraBass,[1,2]);
assert.deepEqual(result.empty,[1,3]);
assert.deepEqual(result.exact,[0,3]);
assert.deepEqual(result.slash,[0,1]);
// A foreign bass and a chord-tone inversion have different denominators.
// Equivalent spellings can sound alike and still fail the strict metric.
const named=measure([{spans:[{start:0,end:1,name:'C/E'},{start:1,end:2,name:'Fmaj7'},
  {start:2,end:3,name:'Db/Ab'}]}],['C/E','Am/F','C'].map((n,t)=>({i:0,t,ref:symbol(n)})));
assert.deepEqual(named.inversion,[1,1]);
assert.deepEqual(named.foreignBass,[0,1]);
assert.deepEqual(named.bassAsRoot,[1,2]);
assert.deepEqual(named.slashSound,[2,2]);
assert.deepEqual(named.falseSlash,[1,1]);
assert.deepEqual(named.full,[1,3]);
const row=(work,n,spans)=>({work,scores:measure([{spans}],Array(n).fill(refs[1]))});
const report=summarize([row('a',100,samples),row('a',2,[]),row('b',1,[])]);
assert.equal(report.full.works,2);
assert.equal(report.full.byWork,25);
assert.equal(report.full.byPoint,97.09);
assert.equal(report.power.byWork,null);
const paired=summarize([row('a',2,samples),row('b',1,[]),row('c',1,[])],
  [row('a',2,[]),row('b',1,samples),row('c',1,[])]);
assert.deepEqual(paired.full.paired,{higher:1,lower:1,same:1});
console.log('Harmony evaluation: aliases, conflicting labels, omissions, version and work weights passed.');
