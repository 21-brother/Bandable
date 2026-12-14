import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import * as a from '@coderline/alphatab';
import {localKeyNetwork,frames} from '../web/augnet.js';
import {keyFeatures} from '../web/key-features.js';
import {windows,predictKeys} from '../web/key-prediction.js';
import {prepareKeys,refineKeys,keyName} from '../web/keys.js';
import {chordMap} from '../web/chords.js';

const read=name=>readFileSync(new URL('../web/'+name,import.meta.url));
const bytes=read('augnet-key.bin');
assert.equal(createHash('sha256').update(bytes).digest('hex'),
  'abde4e34d93dd0f7feca8359bacc9d025019aa189532586cc091ec57476528e6');
const model=localKeyNetwork(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length));
assert.throws(()=>localKeyNetwork(new ArrayBuffer(8)));

for (const [song,tonality] of Object.entries({coast:'A 小调',sunset:'A 小调',pine:'C 大调',tide:'E 小调'})) {
  const score=a.importer.ScoreLoader.loadScoreFromBytes(read('../seed/'+song+'.gp'));
  const analysis=prepareKeys(score,chordMap(score));
  const f=keyFeatures(score,analysis.sections);
  if (song==='coast') {
    const inputs=windows(f)(0);
    assert.equal(inputs[0][7+9],1); // bass A, drum kick excluded
    assert.equal(inputs[1][7],1);
    assert.equal(inputs[2][0],1);
    assert.equal(inputs[2][7],1);
    assert.equal(inputs[2][14+1],1);
    assert.equal(inputs[0].at(-1),-1);
    const output=model(inputs);
    // Independent ONNX Runtime reference for LocalKey38 on coast.gp.
    for (const [t,c,am] of [[0,6.636215,6.163032],[52,7.46819,6.175921],
      [150,6.670582,6.872466],[230,6.302607,8.438243],[255,5.548313,8.017215]]) {
      assert(Math.abs(output[t*38+5]-c)<.0002);
      assert(Math.abs(output[t*38+19]-am)<.0002);
    }
  }
  const result=refineKeys(analysis,predictKeys(model,f));
  assert.deepEqual(result.map(k=>keyName(k)),[tonality]);
}

// Two internal window boundaries, odd meter, a silent bar and a short last bar.
const bars=Array.from({length:49},(_,i)=>i*27);
bars.push(bars.at(-1)+9);
const n=bars.at(-1);
const features={bars,chroma:new Int32Array(n).fill(3<<7),bass:new Int32Array(n),attacks:new Uint8Array(n)};
features.chroma.fill(0,bars[15],bars[16]);
let count=0;
const votes=predictKeys(()=>{
  count++;
  const y=new Float32Array(38*frames);
  for (let i=0;i<frames;i++) y[i*38+19]=80;
  return y;
},features);
assert.equal(count,3);
for (const [i,row] of votes.entries()) assert(Math.abs(row[21]-(i===15?0:1))<1e-5);
assert.equal(keyFeatures({tracks:[{staves:[{isPercussion:true}]}],masterBars:[{calculateDuration:()=>3840}]},[]),null);

// Synthetic votes can break a tie between relative keys without overriding
// explicit changes.
const ambiguous={weights:new Float64Array(12),chords:[]};
const analysis={sections:[],measures:Array(8).fill(ambiguous),written:null};
const major=Array.from({length:8},()=>new Float32Array(24));
for (const row of major) row[0]=1;
assert.equal(keyName(refineKeys(analysis,major)[0]),'C 大调');
assert.equal(keyName(refineKeys(analysis,votes.slice(0,8))[0]),'A 小调');
const explicit={sections:[{start:0,fifths:2,minor:false},{start:3,fifths:2,minor:true}]};
assert.equal(refineKeys(explicit,major),explicit.sections);
console.log('AugmentedNet model, ONNX reference, feature encoding, hybrid keys and window overlap passed');
