import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as alphaTab from '@coderline/alphatab';
import {scoreAnalysis,fingerprint,lanHash,validateReview,validateExtra,EditionError} from '../web/edition.js';
import {paintSpan,paintKeys} from '../web/brush.js';
import {chordMap} from '../web/chords.js';
import {prepareKeys} from '../web/keys.js';
import {analyseSections} from '../web/sections.js';
import {annotationMap} from '../web/annotations.js';
{
  const chord={start:0,end:3840,name:'G'};
  const stroke=paintSpan([chord],480,1440,'Dm7');
  assert.deepEqual(stroke,[{...chord,end:480},{start:480,end:1440,name:'Dm7'},{...chord,start:1440}]);
  assert.deepEqual(paintSpan(stroke,480,1440,'G'),[chord]);
  assert.deepEqual(paintSpan(stroke,480,1440,''),[stroke[0],stroke[2]]);
  const c={start:0,fifths:0,minor:false,inferred:false},d={...c,start:3,fifths:2};
  const keys=paintKeys([c,d],1,4,8,{fifths:-1,minor:true});
  assert.deepEqual(keys,[c,{...c,start:1,fifths:-1,minor:true},{...d,start:5}]);
  assert.deepEqual(paintKeys(keys,0,7,8,c),[c]);
  assert.deepEqual(paintKeys([c,d],2,2,8,{fifths:2,minor:false}),[c,{...d,start:2}]);
}
const parse=bytes=>alphaTab.importer.ScoreLoader.loadScoreFromBytes(bytes);
for(const id of ['coast','tide','train','pine','sunset']){
  const bytes=new Uint8Array(readFileSync(new URL('../seed/'+id+'.gp',import.meta.url)));
  const score=parse(bytes);
  const chords=chordMap(score);
  const source={...analyseSections(score,chords),ext:'gp',keys:prepareKeys(score,chords).sections,timeline:chords.timeline};
  const data=validateReview(source,score.masterBars);
  data.keys=[{start:0,fifths:0,minor:false},{start:1,fifths:1,minor:false}];
  const duration=data.timeline[0].duration;
  data.timeline[0].spans=[{start:0,end:duration/2,name:'Cmaj7/G'},{start:duration/2,end:duration,name:'Dm7'}];
  const sha256=await fingerprint(bytes);
  assert.equal(lanHash(bytes),sha256);
  const file=JSON.stringify({...data,sha256});
  const review=validateExtra(JSON.parse(file),sha256,score.masterBars);
  const fixed=scoreAnalysis(score,review,()=>assert.fail('inference invoked for reviewed score'));
  assert.deepEqual(fixed.structure.sections,data.sections);
  assert.deepEqual(fixed.structure.density,data.density);
  assert.deepEqual(fixed.chords.timeline,data.timeline);
  assert.equal(fixed.keys[1].inferred,false);
  const transposed=annotationMap(fixed.chords,fixed.keys,2,{format:'name',labels:true,keys:true});
  assert.equal(transposed.timeline[0].spans[0].name,'Dmaj7/A');
  assert.equal(transposed.timeline[1].marker,'A 大调');
  assert.equal(fixed.chords.timeline[0].spans[0].name,'Cmaj7/G');
  assert.equal(scoreAnalysis(score,null,()=>true),true);
  for(const corrupt of [s=>s.timeline.pop(),s=>s.keys[1].start=0,s=>s.keys[0].fifths=9,s=>s.sections[0].start=2,
     s=>s.density[0]=[0],s=>s.timeline[0].spans[1].start=0,s=>s.timeline[0].duration++]) {
    const invalid=structuredClone(data);corrupt(invalid);
    assert.throws(()=>validateReview(invalid,score.masterBars),EditionError);
  }
  bytes[0]^=1;
  const changed=await fingerprint(bytes);
  assert.throws(()=>validateExtra(review,changed,score.masterBars),EditionError);
  assert.throws(()=>validateExtra({},sha256),EditionError);
}
console.log('Reviewed scores: exact source, fixed changes, skipped analysis, transpose and corruption checks passed.');
