import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as a from '@coderline/alphatab';
import {chordMap} from '../web/chords.js';
import {keySections,keyName,playingBar} from '../web/keys.js';

const score=a.importer.ScoreLoader.loadScoreFromBytes(
  readFileSync(new URL('../web/scores/coast.gp',import.meta.url)));
const coast=keySections(score,chordMap(score));
assert.equal(keyName(coast[0]),'A 小调');
assert.equal(keyName(coast[0],2),'B 小调');
assert.equal(coast[0].inferred,true);

const pitches={C:[60,64,67],F:[65,69,72],G:[55,59,62],D:[62,66,69],A:[57,61,64],
  Bm:[59,62,66],Em:[52,55,59],'F#':[54,58,61],D7:[62,66,69,72]};
function analyse(progression,signature=()=>[0,0]) {
  const names=progression.split(' ');
  const bars=names.map((name,i)=>{
    const [keySignature,keySignatureType]=signature(i);
    const notes=(pitches[name]??[]).map(realValue=>({realValue}));
    const beat={notes,displayStart:0,displayDuration:3840};
    return {keySignature,keySignatureType,voices:[{beats:[beat]}]};
  });
  const timeline=names.map(name=>({duration:3840,spans:name==='-'?[]:[{name,start:0,end:3840}]}));
  return keySections({tracks:[{staves:[{bars}]}]},{timeline});
}
const progression='C F G C D G A D Bm Em F# Bm';
const marked=analyse(progression,i=>[i<4?0:2,i<8?0:1]);
const unmarked=analyse(progression);
for (const route of [marked,unmarked]) {
  assert.deepEqual(route.map(k=>[k.start,keyName(k)]),[[0,'C 大调'],[4,'D 大调'],[8,'B 小调']]);
  assert.equal(keyName(route[2],2),'C♯ 小调');
  assert.equal(keyName(route[0],-2),'B♭ 大调');
}
assert.ok(marked.every(k=>!k.inferred));
assert.ok(unmarked.every(k=>k.inferred));
assert.deepEqual(analyse('- - -',i=>[0,i===1?1:0]).map(k=>keyName(k)),['C 大调','A 小调','C 大调']);
assert.equal(analyse('C F G C D7 G C C').length,1);
assert.equal(analyse('C F G C F F F F F F F F G C G C').length,1);
const anchored=analyse('D G A D C F G C C F G C',()=>[2,0]);
assert.deepEqual(anchored.map(k=>[k.start,keyName(k),k.inferred]),[[0,'D 大调',false],[4,'C 大调',true]]);
assert.equal(keyName(analyse('- - - -')[0]),'未确定');
assert.equal(keyName(keySections({tracks:[{staves:[{isPercussion:true}]}]},null)[0]),'未确定');

const repeats=[0,1,2,1,3].map((index,i)=>({start:960*i,masterBar:{index}}));
assert.deepEqual([-1,959,960,2879,2880,4000].map(t=>playingBar(repeats,t)),[0,0,1,2,1,3]);
console.log('Key signatures, inferred modulations, transposition and repeat order passed');
