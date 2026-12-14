// Original unmarked multi-track practice song. No section labels are exported.
const a=require('@coderline/alphatab');
const fs=require('node:fs');
const shapes={
  C:['3.5 2.4 0.3 1.2 0.1','3.3','5.2','5.1'],
  G:['3.6 2.5 0.4 0.3 3.2 3.1','3.4','5.3','5.2'],
  Am:['0.5 2.4 2.3 1.2 0.1','0.3','2.2','2.1'],
  F:['3.4 2.3 1.2 1.1','1.4','3.3','3.2'],
  Dm:['0.4 2.3 3.2 1.1','0.2','2.1','5.1'],
  Em:['0.6 2.5 2.4 0.3 0.2 0.1','0.4','2.3','2.2']
};
const verse=['0.1.4 3.2.8 1.2.8 0.2.4 1.2.4','0.2.4 0.3.4 3.2.2',
  '1.2.4 0.1.4 5.1.4 0.1.4','1.1.2 1.2.4 r.4',
  '0.1.4 3.2.8 1.2.8 3.2.4 0.1.4','0.2.2 3.2.4 0.1.4',
  '1.1.4 0.1.4 3.2.4 1.2.4','3.2.2 r.4 3.1.4'];
const hook=['5.1.4 5.1.8 8.1.8 8.1.4 5.1.4','3.1.4 0.1.8 3.1.8 8.1.2',
  '7.1.4 3.1.4 3.1.8 5.1.8 7.1.4','8.1.2 5.1.4 0.1.4',
  '5.1.4 5.1.8 8.1.8 10.1.4 8.1.4','8.1.4 7.1.8 5.1.8 3.1.4 0.1.4',
  '1.1.4 0.1.8 1.1.8 5.1.4 3.1.4','3.1.2 7.1.4 3.1.4'];
const solo=[
  '5 7 8 10 12 10 8 7 5 3 5 7 8 7 5 3',
  '1 3 5 8 10 8 5 3 1 0 1 3 5 3 1 0',
  '0 3 5 7 8 7 5 3 0 3 5 7 8 10 12 8',
  '7 8 10 12 15 12 10 8 7 5 3 5 7 8 10 7'
].map(s=>':16 '+s.split(' ').map(x=>x+'.1').join(' '));
const lead=[],rhythm=[],bass=[],drums=[],chords=[];
const verseChords='C G Am F C Em Dm G',hookChords='F C G Am F C Dm G';
for (const [part,sequence] of [['intro','C G Am F'],['verse',verseChords],['hook',hookChords],
  ['verse',verseChords],['hook',hookChords],['solo','Am F C G'],['hook',hookChords],['end','C G F C']]) {
  for (const [i,symbol] of sequence.split(' ').entries()) {
    const [shape,root,fifth,octave]=shapes[symbol];
    const arp=shape.split(' ');
    const full='('+shape+')',top='('+arp.slice(-3).join(' ')+')';
    const quiet=part==='intro'||part==='end';
    const last=part==='end'&&i===3;
    chords.push(symbol);
    lead.push(part==='verse'?verse[i]:part==='hook'?hook[i]:part==='solo'?solo[i]:
      part==='end'?['8.1.1','7.1.1','5.1.1','0.1.1'][i]:'r.1');
    rhythm.push(quiet ? (last?full+'.1':':8 '+[0,1,2,3,2,1,2,3].map(j=>arp[j]).join(' ')):
      part==='verse'?full+'.2 '+top+'.4 '+top+'.4':
      part==='solo'?full+'.2 '+full+'.2':':8 '+[full,top,top,full,top,full,top,top].join(' '));
    bass.push(quiet ? root+'.1':part==='verse'?[root,fifth,root,octave].map(n=>n+'.4').join(' '):
      [root,root,fifth,root,octave,root,fifth,root].map(n=>n+'.8').join(' '));
    drums.push(quiet?'r.1':part==='verse'?':4 (36 42) (38 42) (36 42) (38 42)':
      part==='solo'?':8 (36 51) 51 51 51 (38 51) 51 36 51':
      ':8 (36 46) 42 (38 42) (36 42) (36 46) 42 '+(i===7?':16 38 48 45 41':'(38 42) 42'));
  }
}
const tex=['\\title "晴空列车" \\artist "乐队有谱" \\tempo 120 .',
  '\\track "主音吉他" "Lead" \\instrument 27 '+lead.join(' | '),
  '\\track "和弦吉他" "Rhythm" \\instrument 25 '+rhythm.join(' | '),
  '\\track "贝斯" "Bass" \\instrument 33 \\tuning G2 D2 A1 E1 '+bass.join(' | '),
  '\\track "架子鼓" "Drums" \\instrument percussion '+drums.join(' | ')].join('\n');
const parser=new a.importer.AlphaTexImporter();
parser.initFromString(tex,new a.Settings());
const score=parser.readScore();
for (const [i,t] of score.tracks.entries()) t.playbackInfo.volume=[15,8,12,10][i];
for (const bar of score.tracks[2].staves[0].bars) bar.clef=a.model.Clef.F4;
for (const bar of score.tracks[3].staves[0].bars) bar.clef=a.model.Clef.Neutral;
for (const [i,bar] of score.tracks[1].staves[0].bars.entries()) bar.voices[0].beats[0].text=chords[i];
if (score.masterBars.length!==chords.length) throw new Error('Unbalanced bars');
fs.mkdirSync('work',{recursive:true});
fs.writeFileSync('work/train.gp',new a.exporter.Gp7Exporter().export(score));
