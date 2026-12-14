import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as a from '@coderline/alphatab';
import {chordMap} from '../web/chords.js';

function load(id) {
  return a.importer.ScoreLoader.loadScoreFromBytes(readFileSync(new URL('../seed/'+id+'.gp',import.meta.url)));
}
const coast=load('coast');
const map=chordMap(coast);
assert.equal(map.inferred,false);
assert.deepEqual(map.timeline.map(b=>b.spans[0].name),['Am','F','C','G','Am','F','G','Am']);
assert.equal(new Set(map.palette.values()).size,4);
const pine=chordMap(load('pine'));
assert.equal(pine.inferred,true);
assert.equal(pine.timeline[0].spans[0].name,'C');
assert.equal(pine.palette.get('G'),map.palette.get('G'));
const bars=coast.tracks[1].staves[0].bars;
bars[0].voices[0].beats[3].text='G/B';
bars[1].voices[0].beats[0].text='rit.';
bars[2].voices[0].beats[0].text='N.C.';
const changed=chordMap(coast);
assert.deepEqual(changed.timeline[0].spans,[
  {start:0,end:1920,name:'Am'}, {start:1920,end:3840,name:'G/B'}
]);
// The guitar plays F-A-C with F in the bass. The preceding G/B ends at
// the bar line, and a performance direction does not suppress analysis.
assert.deepEqual(changed.timeline[1].spans,[{start:0,end:3840,name:'F'}]);
assert.equal(changed.mixed,true);
assert.deepEqual(changed.timeline[2].spans,[]);
// A single late diagram must not blank the intro or freeze the outro.
const sparse=load('coast');
for (const bar of sparse.tracks[1].staves[0].bars) bar.voices[0].beats[0].text=null;
const beats=sparse.tracks[1].staves[0].bars[2].voices[0].beats;
Object.defineProperty(beats[3],'chord',{value:{name:'Cmaj7'}});
const partial=chordMap(sparse);
assert.equal(partial.inferred,true);
assert.equal(partial.mixed,true);
assert.deepEqual(partial.timeline.map(b=>b.spans.map(s=>s.name).join(',')),['Am','F','C,Cmaj7','G','Am','F','G','Am']);
assert.deepEqual(partial.timeline[2].spans,[
  {start:0,end:beats[3].displayStart,name:'C'},
  {start:beats[3].displayStart,end:3840,name:'Cmaj7'}
]);
assert.deepEqual(chordMap(sparse,2).timeline.map(b=>b.spans[0].name),['Bm','G','D','A','Bm','G','A','Bm']);

coast.tracks=[coast.tracks[3]];
assert.equal(chordMap(coast).palette.size,0);

const xml='<?xml version="1.0"?><score-partwise version="3.1"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><harmony><root><root-step>D</root-step></root><kind>minor</kind></harmony><note><pitch><step>A</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note></measure></part></score-partwise>';
const marked=chordMap(a.importer.ScoreLoader.loadScoreFromBytes(new TextEncoder().encode(xml)));
assert.equal(marked.inferred,false);
assert.equal(marked.timeline[0].spans[0].name,'Dm');
console.log('Chord labels, changes, rests, percussion, inference and MusicXML passed.');
