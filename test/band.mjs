import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as a from '@coderline/alphatab';
import {arrange} from '../web/arrangement.js';

const bytes=readFileSync(new URL('../web/scores/coast.gp',import.meta.url));
const expected = Array.from({length:4},()=>[]);
for (let n=0;n<81;n++) {
  const levels=[0,1,2,3].map(i=>Math.floor(n/3**i)%3);
  const score=a.importer.ScoreLoader.loadScoreFromBytes(bytes);
  const settings=new a.Settings();
  arrange(score,levels,settings);
  assert.equal(score.masterBars.length,8);
  const midi=new a.midi.MidiFile();
  new a.midi.MidiFileGenerator(score,settings,new a.midi.AlphaSynthMidiFileHandler(midi)).generate();
  for (const [i,track] of score.tracks.entries()) {
    const attacks=midi.events.filter(e=>e instanceof a.midi.NoteOnEvent && e.track===i)
      .map(e=>[e.tick,e.channel,e.noteKey]);
    assert.equal(attacks[0][0],0);
    const bars=track.staves[0].bars;
    assert.equal(bars.length,8);
    for (const bar of bars) {
      const beats=bar.voices[0].beats;
      assert.equal(beats.reduce((sum,b)=>sum+b.playbackDuration,0),3840);
      assert.equal(beats.reduce((sum,b)=>sum+b.displayDuration,0),3840);
    }
    assert.equal(attacks.length,bars.flatMap(bar=>bar.voices[0].beats.flatMap(b=>b.notes)).length);
    const grade=levels[i];
    expected[i][grade] ??= attacks;
    assert.deepEqual(attacks,expected[i][grade]);
  }
}
for (const versions of expected) {
  const [easy,normal,full]=versions.map(v=>v.length);
  assert(easy<normal && normal<full);
  console.log(easy,normal,full);
}
console.log('All 81 combinations match the independent parts and timeline.');
