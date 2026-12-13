import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as a from '@coderline/alphatab';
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
const score=a.importer.ScoreLoader.loadScoreFromBytes(readFileSync(new URL('../web/scores/coast.gp',import.meta.url)));
for (const bar of score.tracks[1].staves[0].bars) bar.voices[0].beats[0].text=null;
const result=chordMap(score);
assert.equal(result.inferred,true);
assert.deepEqual(result.timeline.map(b=>b.spans.map(x=>x.name).join(',')),['Am','F','C','G','Am','F','G','Am']);
console.log('Harmonic vocabulary, inversions, segmentation, role weights and unmarked GP passed.');
