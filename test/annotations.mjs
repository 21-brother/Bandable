import assert from 'node:assert/strict';
import {annotationMap,chordDegree,progression,hideNativeLabels} from '../web/annotations.js';
import {readFileSync} from 'node:fs';
import * as a from '@coderline/alphatab';
import {chordMap} from '../web/chords.js';

const C={start:0,fifths:0,minor:false};
const D={start:2,fifths:2,minor:false};
const Bm={start:4,fifths:2,minor:true};
const keys=[C,D,Bm];
const settings={labels:true,colors:true,keys:true,format:'name',simple:true};
function bar(...names) {
  const ticks=3840/names.length;
  return {duration:3840,spans:names.map((name,i)=>({start:i*ticks,end:(i+1)*ticks,name}))};
}
const source={timeline:[bar('Csus2','C/E','Cmaj9'),bar('Cadd9','G7/B'),bar('Dsus4','D/F#'),
  bar('Esus4','Em7','A7sus4','A7'),bar('Bm7/F#'),bar('F#7/A#','Bm')],inferred:true};
assert.equal(annotationMap({...source,mixed:true},keys,0,settings).mixed,true);
const before=structuredClone(source);
const simplified=annotationMap(source,keys,0,settings);
const names=m=>m.timeline.flatMap(b=>b.spans.map(s=>s.name));
assert.deepEqual(names(simplified),['C','C','G','D','Em','A','Bm','F#','Bm']);
assert.deepEqual(simplified.timeline[0].spans,[{name:'C',start:0,end:3840}]);
const runs=progression(simplified.timeline,keys);
assert.deepEqual(runs.map(r=>r.name),['C','G','D','Em','A','Bm','F#','Bm']);
assert.equal(runs[0].last,1);
assert.equal(runs[0].end,1920);
assert.deepEqual(names(annotationMap(source,keys,0,{...settings,simple:false})),names(source));
assert.deepEqual(names(annotationMap(source,keys,2,settings)),['D','D','A','E','F#m','B','C#m','G#','C#m']);
for (const shift of [-12,-2,0,3,12]) {
  const roman=annotationMap(source,keys,shift,{...settings,format:'roman',keys:false});
  assert.deepEqual(names(roman),['I','I','V','I','ii','V','i','V','i']);
  assert.ok(roman.timeline.every(b=>!b.marker));
  assert.equal(progression(roman.timeline,keys).length,8);
  assert.deepEqual(names(annotationMap(source,keys,shift,{...settings,format:'number'})),
    ['1','1','5','1','2m','5','1m','5','1m']);
}
assert.deepEqual(source,before);
assert.equal(chordDegree('Bbm7/Db',{fifths:-4,minor:false}),'ii7/4');
assert.equal(chordDegree('G7/B',C,'number'),'5⁷/7');
assert.equal(chordDegree('F#dim7',C),'♯iv°7');
assert.equal(chordDegree('Bbmaj7',C),'♭VIImaj7');
assert.equal(chordDegree('A#dim',Bm),'♯vii°');
assert.equal(chordDegree('C#m7b5',Bm),'iiø7');
assert.equal(chordDegree('G/B',{fifths:null}),'G/B');
assert.equal(chordDegree('G6/9',C),'V6/9');
const extra={timeline:[bar('Gsus4','Dsus4','Dm7','Bm7b5','Caug','Am9/E','G5','C6/9','not-a-chord')]};
assert.deepEqual(names(annotationMap(extra,[C],0,settings)),['G','Dm','Bdim','Caug','Am','G5','C','not-a-chord']);
assert.equal(progression([bar('C'),bar(),bar('C')],[C]).length,2);
assert.equal(progression([bar('I'),bar('I'),bar('I')],[C,D]).length,2);
const onlyKeys=annotationMap(source,keys,0,{...settings,colors:false,labels:false});
assert.equal(onlyKeys.palette.size,0);
assert.deepEqual(onlyKeys.timeline.map(b=>b.marker).filter(Boolean),['C 大调','D 大调','B 小调']);

const score=a.importer.ScoreLoader.loadScoreFromBytes(readFileSync(new URL('../seed/coast.gp',import.meta.url)));
const original=chordMap(score);
const beats=score.tracks[1].staves[0].bars[0].voices[0].beats;
beats[0].text='Am7/C';
beats[1].text='rit.';
hideNativeLabels(score);
assert.equal(beats[0].text,null);
assert.equal(beats[1].text,'rit.');
assert.deepEqual(names(annotationMap(original,[{...C,minor:true}],0,{...settings,format:'roman'})),
  ['i','VI','III','VII','i','VI','VII','i']);
console.log('Key marks, chord simplification, progressions, names and scale degrees passed');
