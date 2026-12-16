import {toneChoices,readTones,separateChannels,applyTones} from '../web/tones.js';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as a from '@coderline/alphatab';
import {parseStrings,pitchName} from '../web/instrument.js';
import {transposeScore} from '../web/transpose.js';
import {waveHeader,volume,combine,replacePart,startExport,renderTake} from '../web/render-take.js';
import {playableTakes,recordingExtension,startAt} from '../web/take-utils.js';
import {generateTab} from '../web/fingering.js';
import {scoreClock,handShape,phrasePlan,positionCost} from '../web/fret-hand.js';
assert.deepEqual(parseStrings('Eb2 Ab2 Db3 Gb3 Bb3 Eb4'),[63,58,54,49,44,39]);
assert.equal(pitchName(60),'C4');
assert.throws(()=>parseStrings('A B C D'));
assert.throws(()=>parseStrings('E2 A2 D3 B#9'));
const bytes=readFileSync(new URL('../seed/coast.gp',import.meta.url));
const load=()=>a.importer.ScoreLoader.loadScoreFromBytes(bytes);
function events(score){
  const midi=new a.midi.MidiFile();
  new a.midi.MidiFileGenerator(score,new a.Settings(),new a.midi.AlphaSynthMidiFileHandler(midi)).generate();
  return midi.events.filter(e=>e instanceof a.midi.NoteOnEvent).map(e=>[e.track,e.tick,e.noteKey]);
}
const original=events(load());
for(const capo of [0,2,5,12]){
  const score=load(),strings=parseStrings('D2 A2 D3 G3 B3 E4');
  transposeScore(score,0,22,{0:{strings,capo}});
  const staff=score.tracks[0].staves[0];
  assert.equal(staff.capo,capo);
  assert.deepEqual(staff.tuning,strings);
  assert.deepEqual(events(score),original);
}
assert.equal(volume(1,['solo',''],[100,100]),0);
assert.equal(volume(1,['',''],[100,70]),.7);
assert.equal(new DataView(waveHeader(400).buffer).getUint32(40,true),400);
const samples=new Float32Array(6);
replacePart(samples,new Float32Array(6).fill(.5),0,{at:1,left:[1],right:[-1],gain:1});
assert.deepEqual([...combine(samples)],[13107,13107,26214,-26214,13107,13107]);
const score=load(),tempo=score.tempo;
startExport({score,exportAudio(){assert.equal(score.tempo,tempo*.75);}},null,.75);
assert.equal(score.tempo,tempo);
const seven=load(),strings=parseStrings('B1 E2 A2 D3 G3 B3 E4');
transposeScore(seven,0,22,{0:{strings,capo:0}});
assert.deepEqual(events(seven),original);
const frets=s=>s.tracks[0].staves[0].bars.flatMap(b=>b.voices.flatMap(v=>v.beats.flatMap(t=>t.notes.map(n=>n.fret))));
assert.deepEqual(frets(seven),frets(load()));
const beat={absolutePlaybackStart:0,noteStringLookup:new Map(),playbackDuration:960};
const note={isPiano:true,beat,calculateRealValue:()=>67};
beat.notes=[note];
const staff={bars:[{voices:[{beats:[beat]}]}],stringTuning:{}};
generateTab({staves:[staff]},{strings:parseStrings('G4 C4 E4 A4'),capo:0,maxFret:22});
assert.equal(note.fret,0);
assert.equal(note.string,1);

// A piano melody can move across the strings without changing concert pitch.
function pianoStaff(events){
  const beats=events.map(([absolutePlaybackStart,playbackDuration,...pitches])=>{
    const b={absolutePlaybackStart,playbackDuration,noteStringLookup:new Map()};
    b.notes=pitches.map(realValue=>({isPiano:true,beat:b,realValue,calculateRealValue:()=>realValue}));
    return b;
  });
  return {staves:[{bars:[{voices:[{beats}]}],capo:0,stringTuning:{}}],notes:beats.flatMap(b=>b.notes)};
}
function checkTab(track,max=22){
  const {capo,stringTuning:{tunings}}=track.staves[0];
  for(const n of track.notes){
    assert.equal(n.beat.noteStringLookup.get(n.string),n);
    assert.equal(tunings[tunings.length-n.string]+n.fret+capo,n.realValue);
    assert(n.fret>=0&&n.fret+capo<=max);
  }
}
const theme=[76,75,76,75,76,71,74,72,69,60,64,69,71];
// At 960 ticks the tempo changes mid-bar. Subsequent ticks use the new tempo.
const clock=scoreClock({tempo:120,masterBars:[{start:0,calculateDuration:()=>3840,
  tempoAutomations:[{ratioPosition:.25,value:60}]}]});
assert.equal(clock(960),500);
assert.equal(clock(1440),1000);
assert.equal(scoreClock()(960),500);

const hand=(frets,held,prior)=>handShape(frets.map((fret,i)=>({
  fret,start:i===held?-240:0,note:{}
})),prior,0,false,1,4);
const grip=hand([1,1,2,3,3,1]);
assert.equal(grip.fingers[0],1);
assert.equal(grip.fingers[5],1);
assert.equal(grip.fingers[1],1);
assert.equal(hand([2,0,2]).fingers[1],0);
const split=hand([2,0,2]).fingers;
assert.notEqual(split[0],split[2]);
assert.equal(hand([2,3],0,[2,0]).fingers[0],2);
assert.equal(hand([2,0,2,3,1,3]).fingers,null);

// A later high note influences preparation unless a rest breaks the phrase.
function preparation(start){
  const track=pianoStaff([[0,240,64],[start,240,76]]);
  return phrasePlan(track.notes,[64,59,55,50,45,40],0,22,{tempo:120})[0];
}
assert(positionCost(preparation(240),1,1)>positionCost(preparation(240),9,9));
assert.equal(positionCost(preparation(1920),1,1),0);

// The same sixteenths at high tempo should use a tighter shape.
function runWidth(tempo){
  const track=pianoStaff([58,61,63,65,66].map((p,i)=>[i*240,240,p]));
  track.score={tempo};
  generateTab(track);
  checkTab(track);
  const frets=track.notes.map(n=>n.fret).filter(Boolean);
  return Math.max(...frets)-Math.min(...frets);
}
assert(runWidth(190)<runWidth(60));

const elise=pianoStaff(theme.map((pitch,i)=>[(i+(i>=9?1:0))*240,240,pitch]));
generateTab(elise);
checkTab(elise);
assert(new Set(elise.notes.map(n=>n.string)).size>=3);
assert.deepEqual(elise.notes.slice(4,6).map(n=>[n.string,n.fret]),[[6,12],[5,12]]);
const pressed=elise.notes.filter(n=>n.fret>0);
assert(pressed.slice(1).every((n,i)=>Math.abs(n.fret-pressed[i].fret)<=3));

// Piano hands share one guitar, including notes that started on a previous beat.
function pianoHands(upper,lower,options){
  const right=pianoStaff(upper),left=pianoStaff(lower);
  const hint=generateTab({staves:[...right.staves,...left.staves]},options);
  const notes=[...right.notes,...left.notes];
  for(const {beat:{absolutePlaybackStart:time}} of notes){
    const held=notes.filter(n=>n.string>0&&n.beat.absolutePlaybackStart<=time&&
      time<n.beat.absolutePlaybackStart+n.beat.playbackDuration);
    assert.equal(new Set(held.map(n=>n.string)).size,held.length);
    const frets=held.map(n=>n.fret).filter(f=>f>0);
    if(frets.length>1)assert(Math.max(...frets)-Math.min(...frets)<=3);
  }
  return {right,left,hint};
}
// Für Elise, bar 17. The old solution put B4 at fret 12 and E3 at fret 2.
const phrase=[[0,240,69],[240,480,71],[720,240,64],[960,240,68],[1200,240,71]];
const accompaniment=[[240,720,52]];
for(const options of [undefined,{maxFret:12},{strings:parseStrings('D2 A2 D3 G3 B3 E4'),capo:2,maxFret:18}]){
  const {right,left,hint}=pianoHands(phrase,accompaniment,options);
  assert.match(hint,/共用指板/);
  checkTab(right,options?.maxFret);
  checkTab(left,options?.maxFret);
}
const shared=pianoHands([[0,480,67]],[[0,480,65]]);
checkTab(shared.right);
checkTab(shared.left);
// A held F2 would force a twelve-fret stretch with F5. Keep the melody and
// leave the impossible bass in standard notation, without changing its pitch.
const far=pianoHands([[240,240,77]],[[0,960,41]]);
checkTab(far.right);
assert.equal(far.left.notes[0].string,undefined);
assert.equal(far.left.notes[0].realValue,41);
assert.match(far.hint,/1 个音未能标注/);
// An open string can ring independently of the fretting hand.
const openBass=pianoHands([[0,240,77]],[[0,480,40]]);
assert.equal(openBass.left.notes[0].fret,0);
checkTab(openBass.right);

const chord=pianoStaff([[0,960,60,64,67],[480,240,69],[960,240,67,71]]);
const [,,origin,overlap,destination]=chord.notes;
origin.tieDestination=destination;
destination.isTieDestination=true;
destination.tieOrigin=origin;
generateTab(chord);
checkTab(chord);
assert.equal(origin.string,destination.string);
assert(!chord.notes.slice(0,3).some(n=>n.string===overlap.string));
// Repeated power chords should keep one compact, contiguous grip.
const grips=pianoStaff(Array.from({length:8},(_,i)=>[i*240,240,48,55,60]));
generateTab(grips);
checkTab(grips);
const shape=grips.notes.slice(0,3).map(n=>n.string);
assert.equal(Math.max(...shape)-Math.min(...shape),2);
assert(grips.notes.every((n,i)=>n.string===shape[i%3]));
const line=pianoStaff([36,43,48,43,36,43,48,43].map((pitch,i)=>[i*240,240,pitch]));
generateTab(line,undefined,true);
checkTab(line,24);
assert.equal(line.staves[0].stringTuning.tunings.length,4);
assert(line.notes.slice(1).every((n,i)=>Math.abs(n.string-line.notes[i].string)<=1));
// Keep the final fifth in the same box as the rest of this repeating riff.
assert.deepEqual(line.notes.map(n=>n.fret),[3,5,5,5,3,5,5,5]);
const bassPattern=pianoStaff([38,38,38,38,43,43,43,43].map((p,i)=>[i*240,240,p]));
generateTab(bassPattern,undefined,true);
checkTab(bassPattern,24);
assert(bassPattern.notes.every(n=>n.fret===5));
const openE=pianoStaff([[0,240,28],[240,240,33]]);
generateTab(openE,undefined,true);
checkTab(openE,24);
assert.equal(openE.notes[0].fret,0);
// The same sounding chord must remain playable when the rhythm changes.
const strums=pianoStaff([[0,480,48,55,60,64],[480,480,45,52,57,60],[960,480,41,48,53,57]]);
generateTab(strums);
checkTab(strums);
for(let i=0;i<strums.notes.length;i+=4){
  const used=strums.notes.slice(i,i+4).map(n=>n.string);
  assert.equal(Math.max(...used)-Math.min(...used),3);
}
const barre=pianoStaff([[0,960,41,48,53,57,60,65]]);
generateTab(barre);
checkTab(barre);
assert.deepEqual(barre.notes.map(n=>n.fret),[1,3,3,2,1,1]);
const capped=pianoStaff([[0,240,42],[240,240,60],[480,240,67]]);
generateTab(capped,{strings:parseStrings('E2 A2 D3 G3 B3 E4'),capo:2,maxFret:9});
checkTab(capped,9);
const lowNote=pianoStaff([[0,240,33],[240,240,38]]);
assert.match(generateTab(lowNote,{tuning:'auto',maxFret:12}),/1 个音未能标注/);
assert.equal(lowNote.notes[0].string,undefined);
assert.equal(lowNote.notes[1].fret,0);
assert.equal(lowNote.notes[1].string,1);

const bandTake={track:0,speed:1,shift:0};
const roomTake={...bandTake,speed:.75};
assert.deepEqual(playableTakes([roomTake],[bandTake],1,0),[bandTake]);
assert.deepEqual(playableTakes([roomTake],[bandTake],1,1),[]);
assert.equal(playableTakes([roomTake],[{...roomTake}],.75,0)[0],roomTake);
for(const [magic,ext] of [['0000ftyp','m4a'],['RIFF0000WAVE','wav'],['OggS','ogg'],['webm','webm']]){
  assert.equal(await recordingExtension(new Blob([magic],{type:'application/octet-stream'})),ext);
}
const calls=[],source={start:(...args)=>calls.push(args)};
assert.equal(startAt(source,{currentTime:2},-.05),2.05);
assert.equal(startAt(source,{currentTime:2},.5),1.5);
assert.deepEqual(calls,[[2.05,0],[2,.5]]);
// Exercise a short punch-in across a render block boundary.
globalThis.alphaTab=a;
globalThis.OfflineAudioContext=class {};
const take={...bandTake,at:1000/44100,buffer:{sampleRate:44100,numberOfChannels:1,getChannelData:()=>[.5,.5]}};
let disposed=0;
const api={score:{tracks:[{index:0},{index:1}]},playbackSpeed:1,exportAudio({trackVolume}){
  let n=0;
  const gain=trackVolume.get(0)*.25+trackVolume.get(1)*.125;
  return {render:()=>n++<2?{samples:new Float32Array(4).fill(gain),endTime:10}:null,
    [Symbol.dispose](){disposed++;}};
}};
const band={mix:['',''],volumes:[100,100],shift:0};
const wav=await renderTake(api,band,take,null,()=>{});
assert.deepEqual([...new Int16Array(await wav.arrayBuffer(),44)],[9830,9830,16384,16384,16384,16384,9830,9830]);
assert.equal(disposed,2);
await assert.rejects(renderTake(api,band,take,null,p=>{if(p)throw Error('cancel');}),/cancel/);
assert.equal(disposed,4);
await assert.rejects(renderTake(api,{...band,mix:['mute','']},take,null,()=>{}),/静音/);
assert.throws(()=>startExport({score,exportAudio(){throw Error('fail');}},null,.75),/fail/);
assert.equal(score.tempo,tempo);
console.log('Capo, tuning, MIDI, take selection, playback timing, partial WAV mix, cleanup and tempo passed');

{
  const song=load(),[lead,rhythm,bass,drums]=song.tracks;
  const programs=toneChoices(lead).flatMap(([,choices])=>choices.map(([p])=>p));
  assert.deepEqual(programs.sort((a,b)=>a-b),Array.from({length:128},(_,i)=>i));
  assert.deepEqual([...toneChoices(drums)[0][1].keys()],[0,8,32,40]);
  assert.deepEqual(readTones(song.tracks,[0,128,'2',30]),[0,-1,-1,-1]);
  rhythm.playbackInfo.primaryChannel=lead.playbackInfo.secondaryChannel;
  separateChannels(song.tracks);
  const channels=[lead,rhythm,bass].flatMap(({playbackInfo:p})=>[p.primaryChannel,p.secondaryChannel]);
  assert.equal(new Set(channels).size,6);assert(!channels.includes(9));
  assert.equal(drums.playbackInfo.primaryChannel,9);
  const tones=[30,-1,0,40];
  const generate=()=>{
    const file=new a.midi.MidiFile();
    new a.midi.MidiFileGenerator(song,new a.Settings(),new a.midi.AlphaSynthMidiFileHandler(file)).generate();
    return file;
  };
  const midi=generate(),notes=events(song);
  const untouched=midi.events.filter(e=>e.track===1&&e.type===192).map(e=>e.program);
  applyTones(midi,tones);
  function verify(file){
    for(const i of [0,2,3]){
      const programs=file.events.filter(e=>e.track===i&&e.type===192);
      assert(programs.length);
      assert(programs.every(e=>e.program===tones[i]));
    }
    assert.deepEqual(file.events.filter(e=>e.track===1&&e.type===192).map(e=>e.program),untouched);
  }
  verify(midi);
  const original=lead.playbackInfo.program;
  assert.throws(()=>startExport({score:song,exportAudio(){
    verify(generate());throw Error('failed renderer');
  }},null,1,tones),/failed renderer/);
  assert.equal(lead.playbackInfo.program,original);
  assert.deepEqual(events(song),notes);
  assert.deepEqual(generate().events.filter(e=>e.type===192&&e.track===0).map(e=>e.program),[original,original]);
}
console.log('Per-track programs, independent MIDI channels, drum kits and export rollback passed');
