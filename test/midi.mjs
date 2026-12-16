import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as a from '@coderline/alphatab';
import {smf,note,practiceMidi} from './midi-fixture.mjs';
import {loadOriginal} from '../gtp.mjs';
import {readMidi} from '../midi.mjs';
import {createRater} from '../rating.mjs';
import {applyMidiPerformance,midiRatingScore} from '../midi-score.mjs';
import {validateScore} from '../safety.mjs';
import {difficultyPeak,estimateDifficulty} from '../grade.mjs';
import {chordMap} from '../web/chords.js';
import {generateTab} from '../web/fingering.js';
import {arrange} from '../web/arrangement.js';
import {validateReview} from '../sidecar.mjs';
import {analyseSections} from '../web/sections.js';
import {prepareKeys} from '../web/keys.js';

function events(score){
  const file=new a.midi.MidiFile();
  new a.midi.MidiFileGenerator(score,new a.Settings(),new a.midi.AlphaSynthMidiFileHandler(file)).generate();
  return file.events.filter(e=>e instanceof a.midi.NoteOnEvent).map(e=>[e.tick,e.track,e.noteKey]).sort((a,b)=>a[0]-b[0]||a[1]-b[1]||a[2]-b[2]);
}
function checkBars(s){
  for(const track of s.tracks)for(const staff of track.staves)for(const bar of staff.bars){
    const ticks=bar.voices[0].beats.reduce((sum,b)=>sum+b.playbackDuration,0);
    if(!bar.isEmpty)assert.equal(ticks,bar.masterBar.calculateDuration(),track.name+' '+bar.index);
  }
}
const raw=practiceMidi(),copy=Buffer.from(raw);
for(const ext of ['mid','midi']){
  validateScore(raw,ext);
  const s=loadOriginal(raw,a,ext);
  checkBars(s);
  assert.equal(s.title,'晴天练习');
  assert.equal(s.tempo,96);
  assert.equal(s.masterBars.length,8);
  assert.equal(s.masterBars[4].tempoAutomations[0].value,120);
  assert.equal(s.masterBars[4].section.text,'副歌');
  assert.deepEqual(s.tracks.map(t=>t.playbackInfo.program),[0,25,33,0]);
  assert.equal(s.tracks[0].staves.length,2);
  assert.equal(s.tracks[0].staves[1].bars[0].clef,a.model.Clef.F4);
  assert(s.tracks[3].isPercussion);
  const attacks=events(s);
  assert.equal(attacks.length,(5+12+4+12)*8);
  assert.deepEqual(attacks.filter(e=>e[0]===0),[[0,0,48],[0,0,72],[0,1,48],[0,1,52],[0,1,55],[0,2,36],[0,3,36],[0,3,42]]);
  assert.equal(s.tracks[0].staves[0].bars[0].voices[0].beats.length,4);
  assert(estimateDifficulty(s)>0);
  const chords=chordMap(s);
  const review={...analyseSections(s,chords),ext,keys:prepareKeys(s,chords).sections,timeline:chords.timeline};
  assert.equal(validateReview(review,s.masterBars).ext,ext);
  const config=new a.Settings();config.core.engine='svg';config.core.enableLazyLoading=false;
  const renderer=new a.rendering.ScoreRenderer(config);
  renderer.width=960;
  const parts=[];
  renderer.partialRenderFinished.on(e=>parts.push(e.renderResult));
  renderer.error.on(e=>{throw e;});
  renderer.renderScore(s,s.tracks.map(t=>t.index));
  assert.match(parts.join(''),/<svg/);renderer.destroy();
  const gp=new a.exporter.Gp7Exporter().export(s);
  const restored=loadOriginal(gp,a,'gp');
  assert.deepEqual(events(restored),attacks);
  generateTab(s.tracks[1]);generateTab(s.tracks[2],undefined,true);
  assert(s.tracks[1].staves[0].isStringed);
  assert.deepEqual(events(s),attacks);
  const tabCopy=loadOriginal(new a.exporter.Gp7Exporter().export(s),a);
  assert.equal(tabCopy.tracks[1].staves[0].tuning.length,6);
  assert.equal(tabCopy.tracks[2].staves[0].tuning.length,4);
  assert.deepEqual(events(tabCopy),attacks);
  const easy=loadOriginal(raw,a);
  arrange(easy,[1,0,1,0],new a.Settings());
  checkBars(easy);
  assert(events(easy).length<attacks.length);
}
assert.deepEqual(raw,copy);

// Separate piano staves may put the new note-on first on a hand change.
const reattack=smf([[[0,144,60,78],[480,144,60,81],[480,128,60,0],[960,128,60,0]]]);
assert.deepEqual(readMidi(reattack).parts[0].notes.map(n=>n.end-n.start),[480,480]);

// Type 0 with running status, note-on velocity zero, drum channel and a patch change.
const single=smf([[[0,192,30],[0,144,64,89],[12,67,82],[450,64,0],[465,67,0],
  [480,192,25],[480,144,69,72],[940,69,0],[960,153,38,96],[990,38,0]]]);
const one=loadOriginal(single,a);
assert.equal(one.tracks.length,2);
assert.deepEqual(events(one),[[0,0,64],[0,0,67],[960,0,69],[1920,1,38]]);
assert(one.tracks[0].staves[0].bars[0].voices[0].beats[1].automations.some(a=>a.type===2&&a.value===25));
// A sustained bass and staggered melody belong on different staves.
const hands=[];
note(hands,0,43,0,1920);note(hands,0,64,240);note(hands,0,67,720);note(hands,0,71,1200);
assert.equal(loadOriginal(smf([hands]),a).tracks[0].staves.length,2);
const melody=[];
for(const [i,key] of [48,52,57,60,64,67].entries())note(melody,0,key,i*240,230);
assert.equal(loadOriginal(smf([melody]),a).tracks[0].staves.length,1);
// A sparse high left hand still accompanies a melody. Moving both hands
// together by an octave must not change the decision to split them.
for(const shift of [-12,0,12]){
  const duet=[];
  for(let i=0;i<4;i++){
    note(duet,0,57+shift,i*960,960);
    note(duet,0,72+shift,i*960,480);
    note(duet,0,67+shift,i*960+480,480);
  }
  const s=loadOriginal(smf([duet]),a);
  checkBars(s);
  assert.deepEqual(s.tracks[0].staves.map(st=>st.bars.flatMap(b=>b.voices[0].beats.flatMap(b=>b.notes.filter(n=>!n.isTieDestination))).length),[8,4]);
}
// Slightly early downbeats in swung eighths must not turn into 32nds.
const swing=[];
for(let i=0;i<8;i++){
  note(swing,0,62,Math.max(0,i*480-16),284);
  note(swing,0,64,i*480+324,145);
}
const swinging=loadOriginal(smf([swing]),a);
assert.deepEqual(events(swinging).map(e=>e[0]),Array.from({length:8},(_,i)=>[i*960,i*960+640]).flat());
checkBars(swinging);
const human=[];
for(const [i,key] of [60,64,67].entries())note(human,0,key,i*16,445);
assert.deepEqual(events(loadOriginal(smf([human]),a)).map(n=>n[0]),[0,0,0]);
const early=[];
for(const [i,tick] of [0,160,320,477].entries())note(early,0,60+i,tick,55);
const afterTriplet=loadOriginal(smf([early]),a);
checkBars(afterTriplet);
assert.deepEqual(events(afterTriplet).map(n=>n[0]),[0,320,640,960]);
// The same clipped strum uses different tick lengths across PPQs and tempi.
function rendered(score,levels){
  const file=new a.midi.MidiFile();
  new a.midi.MidiFileGenerator(score,new a.Settings(),new a.midi.AlphaSynthMidiFileHandler(file,true)).generate();
  applyMidiPerformance(score,file,a.midi.MidiEventType,levels);
  assert(file.events.every((e,i,all)=>!i||all[i-1].tick<=e.tick));
  return readMidi(file.toBinary()).parts[0].notes;
}
const allNotes=s=>s.tracks[0].staves.flatMap(st=>st.bars.flatMap(b=>b.voices.flatMap(v=>v.beats.flatMap(b=>b.notes))));
for(const [ppq,bpm] of [[480,120],[960,180],[384,100]]){
  const us=Math.round(60000000/bpm),short=Math.round(ppq*bpm/1920),step=ppq/2;
  const rhythm=[[0,192,25],[0,255,81,3,us>>16,(us>>8)&255,us&255]];
  for(let i=0;i<4;i++)for(const pitch of [40,47,52])note(rhythm,0,pitch,i*step,i%2?short:step,73);
  // A muted string can double another string, with two separate releases.
  note(rhythm,0,50,4*step,step);
  note(rhythm,0,50,4*step,short);
  note(rhythm,0,62,4*step,step);
  const raw=smf([rhythm],ppq),s=loadOriginal(raw,a);
  const releases=readMidi(raw).parts[0].notes.filter(n=>n.pitch===50).map(n=>n.end-n.start);
  assert.deepEqual(releases,[short,step]);
  assert.equal(allNotes(s).filter(n=>n.isDead).length,7);
  generateTab(s.tracks[0]);
  const gp=loadOriginal(new a.exporter.Gp7Exporter().export(s),a);
  assert.equal(allNotes(gp).filter(n=>n.isDead).length,7);
  assert.equal(events(gp).length,15);
  assert.equal(rendered(s)[0].velocity,73);
  checkBars(gp);
}
// A single short chord, a melody, keyboard and drum hits are not dead strums.
for(const [program,channel,keys,count] of [[25,0,[40,47,52],1],[25,0,[52],5],[0,0,[60,64,67],5],[0,9,[36,42],5]]){
  const seq=[[0,192+channel,program]];
  for(let i=0;i<count;i++)for(const key of keys)note(seq,channel,key,i*240,30,68);
  const s=loadOriginal(smf([seq]),a);
  assert(!allNotes(s).some(n=>n.isDead));
  const notes=rendered(s);
  assert(notes.every(n=>n.end-n.start===60&&n.velocity===68));
  assert(rendered(s,[1])[0].end>60);
}
const shortRests=[[0,192,29]];
for(let i=0;i<4;i++)note(shortRests,0,48,i*240,120);
const spaced=loadOriginal(smf([shortRests]),a);
assert.equal(spaced.tracks[0].staves[0].bars[0].voices[0].beats[1].isRest,true);
assert(!allNotes(spaced).some(n=>n.isStaccato||n.isDead));
const kit=[];
note(kit,9,42,0,120);note(kit,9,36,240,240);
const kitBeats=loadOriginal(smf([kit]),a).tracks[0].staves[0].bars[0].voices[0].beats;
assert.equal(kitBeats[0].duration,16);
assert(kitBeats[1].isRest);
const muted=[[0,192,28]];
note(muted,0,48,0,80);note(muted,0,50,240,240);
assert(allNotes(loadOriginal(smf([muted]),a))[0].isPalmMute);
const clipped=[[0,192,25]];
for(let i=0;i<5;i++)note(clipped,0,48,i*120,60);
assert(allNotes(loadOriginal(smf([clipped]),a))[2].isStaccato);

// Compatibility fixes must be shared by local notation and upload validation.
{
  const meta=(kind,hex)=>{
    const bytes=Buffer.from(hex,'hex');
    return [0,255,kind,bytes.length,...bytes];
  };
  const title=meta(3,'93568bf382cc89d482cc9373');
  const name=meta(3,'834d835e815b');
  const mark=meta(6,'83548372');
  const lead=[name,[0,192,25]];
  note(lead,0,64,0);
  const japanese=smf([[title,mark],lead]);
  const saved=Buffer.from(japanese);
  validateScore(japanese,'mid');
  const s=loadOriginal(japanese,a);
  assert.equal(s.title,'天空の花の都');
  assert.equal(s.tracks[0].name,'ギター');
  assert.equal(s.masterBars[0].section.text,'サビ');
  assert.deepEqual(japanese,saved);
  for(const [hex,text] of [['938c95fb8d6796828bbd','東方紅魔郷'],['8ee590f997a5','主旋律'],
    ['b8d6c7d9','钢琴'],['b6abb7bd','东方'],['d6f7d0fdc2c9','主旋律'],['d6d0cec4b2e2cad4','中文测试'],
    ['56696f6ced6e','Violín'],[Buffer.from('初音ミク / 练习').toString('hex'),'初音ミク / 练习']]){
    const input=smf([[meta(3,hex)],[meta(4,hex),[0,144,60,83],[480,128,60,0]]]);
    const decoded=readMidi(input);
    assert.equal(decoded.title,text);
    assert.equal(decoded.parts[0].info.instrument,text);
  }
  // For a multi-channel SMF0, choose the sequence title only once.
  const mono=smf([[title,[0,193,33],[0,144,64,80],[0,145,43,90],[480,128,64,0],[480,129,43,0]]]);
  const split=loadOriginal(mono,a);
  assert.equal(split.title,'天空の花の都');
  assert.deepEqual(split.tracks.map(t=>t.name),['钢琴','贝斯']);
  const fragment=Array.from({length:10},(_,i)=>[144,60+i,64,0]).flat();
  for(const suffix of [[10],[13,10],fragment]){
    const file=Buffer.concat([mono,Buffer.from(suffix)]);
    validateScore(file,'mid');
    assert.deepEqual(readMidi(file),readMidi(mono));
  }
  const controller=smf([[[0,255,89,2,2,0],[0,255,89,0],[0,192,25],[0,192,255],
    [0,176,10,173],[0,176,202,85],[0,144,64,83],[240,255,6,1,65],[240,64,0]]]);
  const repaired=readMidi(controller);
  assert.deepEqual(repaired.keys.get(0),[2,0]);
  assert.equal(repaired.parts[0].program,25);
  assert.deepEqual(repaired.parts[0].notes.map(n=>[n.pitch,n.velocity,n.end]),[[64,83,240]]);
  validateScore(controller,'midi');
  for(const bad of [
    Buffer.concat([mono,Buffer.from('unrelated trailer')]),Buffer.concat([mono,mono]),
    Buffer.concat([japanese,Buffer.from(fragment)]),Buffer.concat([mono,Buffer.from(fragment),Buffer.alloc(512*1024)]),
    smf([[[0,144,60,80],[10,240,1,247],[20,60,0]]]),
    smf([[[0,144,60,80]],[[0,255,6,1,65],[10,60,0]]]),
    smf([[[0,144,60,160]]]),smf([[[0,144,144,60]]]),
    smf([[[0,255,89,1,1],[0,144,60,80]]])
  ])assert.throws(()=>validateScore(bad,'mid'),{status:400});
}

// Many short notes can still fit the notation budget. Validate in memory
// without a large binary fixture or constructing a rendering model.
{
  const line=[];
  for(let i=0;i<50001;i++)note(line,0,60+i%8,i*120,60);
  const large=smf([line]);
  assert.equal(readMidi(large).parts[0].notes.length,50001);
  validateScore(large,'mid');
  // More than 32 simultaneous notes still exceed the notation density limit.
  const cluster=[[0,192,40]];
  for(let i=0;i<33;i++)note(cluster,0,40+i,0);
  assert.throws(()=>validateScore(smf([cluster]),'mid'),{status:400,message:/过于密集/});
}

const sequence=[[0,255,88,4,3,2,24,8],[1440,255,88,4,6,3,24,8],[1440,255,89,2,254,1]];
for(let i=0;i<3;i++)note(sequence,0,60+i,160*i,150);
note(sequence,0,65,480,1440);
const tied=loadOriginal(smf([sequence]),a);
checkBars(tied);
assert.deepEqual(events(tied),[[0,0,60],[320,0,61],[640,0,62],[960,0,65]]);
assert.equal(tied.masterBars.length,2);
assert.equal(tied.masterBars[1].timeSignatureDenominator,8);
assert.equal(tied.tracks[0].staves[0].bars[1].keySignature,-2);
assert.equal(tied.tracks[0].staves[0].bars[1].keySignatureType,1);
assert(tied.tracks[0].staves[0].bars[1].voices[0].beats[0].notes[0].isTieDestination);
for(const bad of [raw.subarray(0,7),raw.subarray(0,-1),smf([[]]),smf([[[0,60,60]]]),smf([[[0,144,60,80]]],0x8000),smf([[[0,255,81,3,0,0,0]]]),smf([[[0,144,60,80],[0x0fffffff,128,60,0]]])]){
  assert.throws(()=>validateScore(bad,'mid'),{status:400});
}
assert.throws(()=>validateScore(raw,'gp'),{status:400});
// The compact representation must preserve the winning passage, not just
// the final grade. Include meter/tempo changes, ties, tuplets and techniques.
for(const data of [raw,...[sequence,early,swing,muted,clipped,kit].map(line=>smf([line]))]){
  const full=loadOriginal(data,a),compact=midiRatingScore(data);
  assert.deepEqual(difficultyPeak(compact),difficultyPeak(full));
  assert.deepEqual(compact.masterBars.map(b=>b.calculateDuration()),full.masterBars.map(b=>b.calculateDuration()));
}

// Exercise the actual limited worker on a dense multi-part score. Reusing it
// for lengths and a normal file also catches stale state after large jobs.
{
  const dense=smf(Array.from({length:12},(_,ch)=>{
    const line=[[0,192+ch,40]];
    for(let i=0;i<8000;i++)note(line,ch,48+i%12,i*120,120);
    return line;
  }));
  const rater=createRater();
  try{
    const level=await rater.rate(dense,'mid','dense');
    assert(level>=1&&level<=5);
    assert.deepEqual(await rater.durations(dense,'dense'),Array(500).fill(3840));
    assert.equal(await rater.rate(raw.subarray(0,7),'mid','invalid'),0);
    assert.equal(await rater.rate(raw,'mid','regular'),estimateDifficulty(loadOriginal(raw,a)));
  }finally{rater.close();}
}

const pickers=[...readFileSync(new URL('../web/index.html',import.meta.url),'utf8').matchAll(/accept="([^"]*\.gp3[^"]*)"/g)];
assert(pickers.length>=5&&pickers.every(m=>m[1].includes('.mid,.midi,')));
console.log('MIDI: SMF 0/1, notation, performance, TAB, simplification, GP round trip and malformed input passed');
