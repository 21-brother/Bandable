// Original eight-bar arrangement. Strong beats carry the melody and harmony
// so slower subdivisions still form complete, playable parts.
const a = require('@coderline/alphatab');
const fs = require('node:fs');
const changes = ['Am','F','C','G','Am','F','G','Am'];
const shapes = {
  Am: ['0.5 2.4 2.3 1.2 0.1', '0.3','2.2','2.1'],
  F: ['3.4 2.3 1.2 1.1', '1.4','3.3','3.2'],
  C: ['3.5 2.4 0.3 1.2 0.1', '3.3','5.2','5.1'],
  G: ['3.6 2.5 0.4 0.3 3.2 3.1', '3.4','5.3','5.2']
};
const lead = [
  '5.1 0.1 1.2 3.2 0.1 3.1 5.1 3.1 0.1 3.2',
  '1.1 0.1 1.2 3.2 1.1 5.1 3.1 1.1 0.1 1.1',
  '0.1 3.1 3.1 0.1 1.2 3.2 0.1 3.1 0.1 1.2',
  '3.2 0.2 0.3 2.3 0.2 3.2 3.1 5.1 3.1 0.1',
  '5.1 3.1 0.1 3.1 5.1 7.1 8.1 7.1 5.1 3.1',
  '5.1 1.1 1.2 3.2 1.1 3.1 5.1 3.1 1.1 0.1',
  '3.1 0.1 3.2 0.2 0.3 2.3 0.2 3.2 0.1 3.1',
  '5.1 3.1 0.1 3.2 1.2 0.2 2.3 0.2 1.2 2.3'
].map(line => line.split(' ').map((n,i)=>n+([2,3,8,9].includes(i)?'.16':'.8')).join(' '));
const rhythm = [], bass = [], drums = [];
for (const [i,key] of changes.entries()) {
  const [shape,root,fifth,octave] = shapes[key];
  const full = '('+shape+')', high = '('+shape.split(' ').slice(-3).join(' ')+')';
  rhythm.push([full, high, full, high, full, high].map((c,j)=>c+([0,3].includes(j)?'.4':'.8')).join(' '));
  bass.push([root,fifth,octave,root,fifth,octave,fifth,root].map(n=>n+'.8').join(' '));
  drums.push(':8 (36 42) 42 (38 42) 42 (36 42) (36 42) '+
    (i%4===3 ? ':16 (38 42) 48 45 41' : '(38 42) 42'));
}
const tex = [
  '\\title "海岸公路" \\artist "RiffRoom" \\tempo 102 .',
  '\\track "主音吉他" "Lead" \\instrument 27 '+lead.join(' | '),
  '\\track "和弦吉他" "Rhythm" \\instrument 25 '+rhythm.join(' | '),
  '\\track "贝斯" "Bass" \\instrument 33 \\tuning G2 D2 A1 E1 '+bass.join(' | '),
  '\\track "架子鼓" "Drums" \\instrument percussion '+drums.join(' | ')
].join('\n');
const importer = new a.importer.AlphaTexImporter();
importer.initFromString(tex, new a.Settings());
const score = importer.readScore();
for (const bar of score.tracks[2].staves[0].bars) bar.clef = a.model.Clef.F4;
for (const bar of score.tracks[3].staves[0].bars) bar.clef = a.model.Clef.Neutral;
for (const [i,bar] of score.tracks[1].staves[0].bars.entries()) bar.voices[0].beats[0].text = changes[i];
for (const [i,track] of score.tracks.entries()) track.playbackInfo.volume = [15,9,13,11][i];
fs.mkdirSync('work',{recursive:true});
fs.writeFileSync('work/coast.gp', new a.exporter.Gp7Exporter().export(score));
