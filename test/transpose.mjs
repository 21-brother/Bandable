import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as a from '@coderline/alphatab';
import {chordMap,shiftedLabel,shiftedKey} from '../web/chords.js';
import {transposeScore} from '../web/transpose.js';

const bytes=readFileSync(new URL('../web/scores/coast.gp',import.meta.url));
const read=()=>a.importer.ScoreLoader.loadScoreFromBytes(bytes);
function midi(score) {
  const file=new a.midi.MidiFile();
  new a.midi.MidiFileGenerator(score,new a.Settings(),new a.midi.AlphaSynthMidiFileHandler(file)).generate();
  return file.events.filter(e=>e instanceof a.midi.NoteOnEvent).map(e=>[e.tick,e.track,e.noteKey]);
}
const original=midi(read());
for (let delta=-12;delta<=12;delta++) {
  const score=read();
  const issues=transposeScore(score,delta,22);
  const expected=original.map(([tick,i,n])=>[tick,i,i===3?n:n+delta]);
  assert.deepEqual(midi(score),expected);
  assert.equal(score.masterBars[0].keySignature,shiftedKey(0,delta));
  for (const track of score.tracks.slice(0,3)) for (const bar of track.staves[0].bars) {
    for (const beat of bar.voices[0].beats) {
      const fretted=beat.notes.filter(n=>n.isStringed);
      assert.equal(new Set(fretted.map(n=>n.string)).size,fretted.length);
      assert(fretted.every(n=>n.fret>=0 && n.fret<=24));
    }
  }
  assert.deepEqual(chordMap(score),chordMap(read(),delta));
  if (!issues.size) {
    const gp=new a.exporter.Gp7Exporter().export(score);
    const exported=a.importer.ScoreLoader.loadScoreFromBytes(gp);
    assert.deepEqual(midi(exported),expected);
    assert.deepEqual(chordMap(exported),chordMap(score));
  }
}
assert.equal(shiftedLabel('Cmaj7/E',2,2),'Dmaj7/F#');
assert.equal(shiftedLabel('G7b9',-2,-2),'F7b9');
assert.equal(shiftedLabel('Am',-2,-2),'Gm');
assert.equal(shiftedLabel('C6/9',-2,-2),'Bb6/9');
assert.equal(shiftedKey(2,-2),0);
assert.equal(shiftedKey(0,2),2);
console.log('All semitone offsets, percussion, chord symbols, fret bounds and GP round trips passed.');
