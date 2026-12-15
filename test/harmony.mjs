import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as a from '@coderline/alphatab';
import bassWeights from '../web/harmony-bass.js';
import weights from '../web/harmony-weights.js';
import {dimensions,qualities} from '../web/harmony-features.js';
import {chordMap} from '../web/chords.js';

// Display ticks and concert pitches, equivalent to alphaTab's parsed beat model.
function track(name,program,bars) {
  return {name,playbackInfo:{program},staves:[{index:0,bars:bars.map(events=>({
    voices:[{beats:events.map(([displayStart,displayDuration,...pitches])=>({
      displayStart,displayDuration,notes:pitches.map(realValue=>({realValue}))
    }))}]
  }))}]};
}
function analyze(tracks,keySignature=0,beats=4,unit=4) {
  const masterBars=tracks[0].staves[0].bars.map((_,index)=>({
    index,keySignature,timeSignatureNumerator:beats,timeSignatureDenominator:unit,
    calculateDuration:()=>3840*beats/unit
  }));
  return chordMap({tracks,masterBars}).timeline.map(b=>b.spans.map(s=>[s.start,s.end,s.name]));
}

const cases=[
  ['C',48,52,55],['Cm',48,51,55],['C5',48,55],['Cdim',48,51,54],['Caug',48,52,56],
  ['C7',48,52,55,58],['Cmaj7',48,52,55,59],['Cm7',48,51,55,58],
  ['C7',48,52,58],['Cm7b5',48,51,54,58],['Cdim7',48,51,54,57],
  ['Csus2',48,50,55],['Csus4',48,53,55],['C7sus4',48,53,55,58],
  ['C6',48,52,55,57],['Cm6',48,51,55,57],['Cadd9',48,52,55,62],
  ['C9',48,52,55,58,62],['Cmaj9',48,52,55,59,62],['Cm9',48,51,55,58,62],
  ['C7#9',48,52,55,58,63],['C7b9',48,52,55,58,61],
  ['C/E',40,48,55,60],['G/B',47,50,55,59],['Am7',45,48,52,55]
];
for (const [name,...notes] of cases) {
  assert.deepEqual(analyze([track('Piano',0,[[[0,3840,...notes]]])]),[[[0,3840,name]]],name);
}
for (const [name,offset,key] of [['Db',1,-5],['D',2,2],['Eb',3,-3],['E',4,4],['F',5,-1],
    ['F#',6,6],['G',7,1],['Ab',8,-4],['A',9,3],['Bb',10,-2],['B',11,5]]) {
  for (const [chord,...notes] of cases) {
    if (!chord.startsWith('C') || chord.includes('/')) continue;
    const transposed=notes.map(pitch=>pitch+offset);
    const [bar]=analyze([track('Keys',0,[[[0,3840,...transposed]]])],key);
    assert.equal(bar[0][2],name+chord.slice(1));
  }
}
const guitar=events=>track('Rhythm',25,[events]);
// Check the packed classifier and its contract with the feature extractor.
function checkWeights(net,width){
  for(const layer of net){
    assert.equal(layer.inDim,width);
    assert.equal(atob(layer.weights).length,width*layer.outDim);
    for(const field of [layer.scale,layer.bias]){
      assert.equal(field.length,layer.outDim);
      assert.ok(field.every(Number.isFinite));
    }
    width=layer.outDim;
  }
  assert.equal(width,1+qualities.length+12);
}
checkWeights(weights,dimensions);
checkWeights(bassWeights,300);
for(const [name,...notes] of cases){
  assert.deepEqual(analyze([guitar([[0,3840,...notes]])]),[[[0,3840,name]]],name);
}
// Across all roots, test the bass separately from chord quality. A short
// pickup resolving to the root must not become an inversion.
const pitches='C C# D D# E F F# G G# A A# B'.split(' ');
for(let root=40;root<52;root++)for(const third of [3,4]){
  const name=pitches[root%12]+(third===3?'m':'');
  for(const offset of [0,third,7]){
    const low=root+offset-(root+offset>=47?12:0);
    const upper=[root,root+third,root+7,root+12,root+12+third,root+19,root+24]
      .filter(n=>n>low).slice(0,4);
    const grip=[low,...upper];
    const broken=[...grip,...upper.slice(0,3).reverse()];
    const expected=name+(offset?'/'+pitches[low%12]:'');
    const backing=guitar([[0,3840,root+12,root+12+third,root+19]]);
    const checks=[
      [guitar([[0,3840,...grip]])],
      [guitar([0,1,2,3].map(i=>[i*960,960,...grip]))],
      [guitar(broken.map((n,i)=>[i*480,480,n]))],
      [backing,track('Bass',33,[[[0,3840,low-12]]])]
    ];
    for(const tracks of checks)assert.deepEqual(analyze(tracks,1),[[[0,3840,expected]]]);
    const pickup=track('Bass',33,[[[0,240,low-12],[240,3600,root-12]]]);
    assert.deepEqual(analyze([backing,pickup],1),[[[0,3840,name]]]);
  }
}
// The third, fifth and seventh in the keys complete the guitar triad.
assert.deepEqual(analyze([guitar([[0,3840,48,52,55]]),track('Keys',0,[[[0,3840,52,55,59]]])]),
  [[[0,3840,'Cmaj7']]]);
// A changing rhythm part above a pedal must not collapse into one chord.
assert.deepEqual(analyze([guitar([[0,1920,48,55],[1920,1920,41,48]]),track('Bass',33,[[[0,3840,40]]])]),
  [[[0,1920,'C/E'],[1920,3840,'F5']]]);
assert.deepEqual(analyze([guitar([[0,3840,48,52,55]]),track('Bass',33,[[0,1,2,3].map(i=>[i*960,960,40])])]),
  [[[0,3840,'C/E']]]);
const progression=[[0,960,48,52,55],[960,960,40,48,55,60],[1920,960,41,48,53,57],[2880,960,43,47,50,53]];
assert.deepEqual(analyze([guitar(progression)]),[[[0,960,'C'],[960,1920,'C/E'],[1920,2880,'F'],[2880,3840,'G7']]]);
assert.deepEqual(analyze([guitar([[0,1440,48,52,55],[1440,2400,43,47,50,53]])]),
  [[[0,1440,'C'],[1440,3840,'G7']]]);
assert.deepEqual(analyze([guitar([[0,1440,46,50,53],[1440,1440,41,45,48]])],-2,6,8),
  [[[0,1440,'Bb'],[1440,2880,'F']]]);
assert.deepEqual(analyze([guitar([[0,960,48,52,55],[1920,1920,43,47,50]])]),
  [[[0,960,'C'],[1920,3840,'G']]]);
assert.deepEqual(analyze([guitar([[0,3840,48,52,55]]),track('Bass',33,[[[0,3840,40]]]),
  track('Keyboard',0,[[[0,3840,60,64,67,71]]]),track('Lead',27,[[[0,960,74],[960,960,76],[1920,960,77],[2880,960,79]]])]),
  [[[0,3840,'Cmaj7/E']]]);
// A walking bass line (even doubled in octaves) does not spell a block chord.
const walking=[[0,960,33],[960,960,31],[1920,960,29],[2880,960,28]];
const bass=track('Bass',33,[walking,walking.map(([t,d,p])=>[t,d,p,p+12]),[[0,3840,36,40,43]]]);
assert.deepEqual(analyze([bass]),[[],[],[[0,3840,'C']]]);
const drums=track('Percussion',0,[walking]);
drums.staves[0].isPercussion=true;
assert.deepEqual(analyze([track('Bas',33,[walking]),drums]),[[]]);

// Sustained vocals must not turn a guitar triad into an extension. When the
// player actually sounds the extension, retain it even under a different melody.
const vocal=track('Vocal',25,[[[0,1920,71],[1920,1920,74]]]);
assert.deepEqual(analyze([guitar([[0,3840,48,52,55]]),vocal]),[[[0,3840,'C']]]);
assert.deepEqual(analyze([guitar([[0,1920,48,52,55,58],[1920,1920,41,45,48,52,55]]),vocal]),
  [[[0,1920,'C7'],[1920,3840,'Fmaj9']]]);
const muted=guitar([[0,3840,48,52,55,58]]);
muted.staves[0].bars[0].voices[0].beats[0].notes.at(-1).isDead=true;
assert.deepEqual(analyze([muted]),[[[0,3840,'C']]]);

// The guitar repeats Am while the bass descends to G. A bar of quick
// passing notes under a held guitar must not acquire a slash at every note.
const bassPart=notes=>track('Bass',33,[notes.map((p,i)=>[i*960,960,p])]);
const blocks=chords=>guitar(chords.map((ps,i)=>[i*960,960,...ps]));
const C=[48,52,55],G=[43,47,50],Am=[45,48,52];
assert.deepEqual(analyze([blocks([C,G,Am,Am]),bassPart([36,35,33,31])]),
  [[[0,960,'C'],[960,1920,'G/B'],[1920,2880,'Am'],[2880,3840,'Am/G']]]);
assert.deepEqual(analyze([guitar([[0,3840,...Am]]),bassPart([29,29,29,29])]),[[[0,3840,'Am/F']]]);
assert.deepEqual(analyze([guitar([[0,3840,47,55]])]),[[[0,3840,'G/B']]]);
assert.deepEqual(analyze([guitar([[0,3840,51,60]])]),[[[0,3840,'Cm/Eb']]]);
assert.deepEqual(analyze([guitar([[0,960,43],[960,960,...C],[1920,960,...C]])],0,3,4),
  [[[0,2880,'C/G']]]);
// The guitar holds C while the bassist moves to a new sustained note.
// Repeated eighths on the same pitch count as one bass event.
const sustained=guitar([[0,3840,...C]]);
const eighths=Array.from({length:8},(_,i)=>[480*i,480,i<4?36:40]);
assert.deepEqual(analyze([sustained,track('Bass',33,[eighths])]),[[[0,1920,'C'],[1920,3840,'C/E']]]);
assert.deepEqual(analyze([sustained,bassPart([36,36,38,38])]),[[[0,1920,'C'],[1920,3840,'C/D']]]);
assert.deepEqual(analyze([sustained,bassPart([36,35,33,31])]),[[[0,3840,'C']]]);
// Genuine short inversions are doubled by the lowest string.
const stabs=[[0,480,54,59,62],[480,480,52,57,61],[960,480,54,59,62],[1440,480,52,57,61]];
const doubles=stabs.map(([start,len,low])=>[start,len,low-12]);
assert.deepEqual(analyze([guitar(stabs),track('Bass',33,[doubles])]),
  [[[0,480,'Bm/F#'],[480,960,'A/E'],[960,1440,'Bm/F#'],[1440,1920,'A/E']]]);
// The upper picking figure repeats while only its bass changes.
const figure=[[0,960,48,64],[960,480,52,64],[1440,480,60],
  [1920,960,43,64],[2880,480,52,64],[3360,480,60]];
assert.deepEqual(analyze([guitar(figure)]),[[[0,1920,'C'],[1920,3840,'C/G']]]);
const brokenAm=[52,57,60,52,57,60].map((p,i)=>[i*320,320,p]);
assert.deepEqual(analyze([guitar(brokenAm)]),[[[0,1920,'Am/E']]]);
const minorSeventh=Array.from({length:8},(_,i)=>[i*480,480,43,48,55,58,63,67]);
assert.deepEqual(analyze([guitar(minorSeventh)]),[[[0,3840,'Cm7/G']]]);
// A non-bass patch can carry a repeated low pedal under a sustained triad.
const pad=track('Strings',48,[[[0,3840,41,45,48]]]);
const pedal=track('Synth',81,[Array.from({length:8},(_,i)=>[i*480,480,36])]);
assert.deepEqual(analyze([pad,pedal]),[[[0,3840,'F/C']]]);
assert.deepEqual(analyze([guitar([[0,3840,50,55,60,64]])]),[[[0,3840,'C/D']]]);
const fullG=[43,50,55,59,62,67];
assert.deepEqual(analyze([guitar([[0,960,...fullG],[960,720,...fullG],[1680,240,43,55,60,64],[1920,1920,...fullG]])]),
  [[[0,1680,'G'],[1680,1920,'C/G'],[1920,3840,'G']]]);
// Written harmony still takes precedence over a clean guitar/bass split.
const written=blocks([C,G,Am,Am]);
written.staves[0].bars[0].voices[0].beats[0].text='C7';
assert.deepEqual(analyze([written,bassPart([36,35,33,31])]),[[[0,3840,'C7']]]);

// One chord diagram in a long passage. Do not split a genuine pedal,
// carry the symbol across silence, or lose the following half-bar change.
const rhythm=track('Rhythm',25,[
  ...Array.from({length:12},()=>[[0,3840,48,52,55]]),[],
  [[0,1920,41,45,48],[1920,1920,43,47,50]],[[0,3840,45,48,52]]
]);
const firstBeat=i=>rhythm.staves[0].bars[i].voices[0].beats[0];
firstBeat(0).chord={name:'C'};
const held=analyze([rhythm]);
assert.deepEqual(held.slice(0,12),Array(12).fill([[0,3840,'C']]));
assert.deepEqual(held.slice(12),[[],[[0,1920,'F'],[1920,3840,'G']],[[0,3840,'Am']]]);
firstBeat(1).text='N.C.';
firstBeat(4).text='C';
assert.deepEqual(analyze([rhythm]).slice(0,5),[held[0],[],[],[],held[4]]);

const solo=track('Lead Guitar',27,[
  [[0,3840,43,50]],[[0,960,55],[960,960,58],[1920,960,55],[2880,960,52]],
  [[0,3840,43,50]],[[0,3840,48,52,55]],[[0,3840,43,50]],[],[[0,3840,43,50]]
]);
for (const i of [0,2,4,6]) solo.staves[0].bars[i].voices[0].beats[0].text='G5';
assert.deepEqual(analyze([solo]).map(bar=>bar.map(s=>s[2])),[['G5'],['G5'],['G5'],['C'],['G5'],[],['G5']]);

const score=a.importer.ScoreLoader.loadScoreFromBytes(readFileSync(new URL('../seed/coast.gp',import.meta.url)));
for (const bar of score.tracks[1].staves[0].bars) bar.voices[0].beats[0].text=null;
const result=chordMap(score);
assert.equal(result.inferred,true);
assert.deepEqual(result.timeline.map(b=>b.spans.map(x=>x.name).join(',')),['Am','F','C','G','Am','F','G','Am']);
console.log('Harmonic vocabulary, inversions, segmentation, role weights and unmarked GP passed.');
