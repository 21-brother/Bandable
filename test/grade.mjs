import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {importer,Settings} from '@coderline/alphatab/core';
import {difficultyPeak,difficultyScore as load,estimateDifficulty as grade} from '../grade.mjs';
import {estimateDifficulty as client} from '../web/difficulty.js';

const note=(fret=3,string=2)=>({fret,string});
const voice=(n=8,shape=()=>[note()])=>({beats:Array.from({length:n},(_,j)=>({
  playbackStart:3840*j/n,notes:shape(j),duration:n
}))});
const bar=(...voices)=>({voices});
const track=(bars,drums=false)=>({isPercussion:drums,staves:[{bars}],playbackInfo:{program:drums?0:25}});
const score=(bars,tempo=120,drums=false)=>({tempo,tracks:[track(bars,drums)]});
const riff=(n,shape,tempo=120)=>score([bar(voice(n,shape))],tempo);
const compare=(hard,easy,name)=>assert(load(hard)>load(easy),name+' '+load(hard)+' / '+load(easy));
assert.equal(grade(score([bar(voice(0))])),0);
assert.equal(grade(riff(8,()=>[{isTieDestination:true}])),0);
const strum=()=>[note(3,1),note(5,2),note(5,3)];
const base=riff(8,strum);
assert.equal(load(base),load(score([bar(voice(8,strum),voice(8,strum))])));
assert.equal(load(base),load(score([bar(voice(8,()=>strum().slice(0,1)),voice(8,()=>strum().slice(1)))])));
const split=score([bar(voice(8,()=>strum().slice(0,1)))]);
split.tracks[0].staves.push({bars:[bar(voice(8,()=>strum().slice(1)))]});
assert.equal(load(split),load(base));
compare(riff(8,j=>strum().map(n=>note(n.fret+2*(j%2),n.string))),base,'chord changes');
compare(riff(8,j=>[note(j%2?12:1)]),riff(8,j=>[note(j%2?4:1)]),'shifts');
compare(riff(8,j=>[note(3,j%2?6:1)]),riff(8,j=>[note(3,j%2?2:1)]),'string skips');
compare(riff(8,()=>[{...note(),hasBend:true}]),riff(8),'bends');
const neutral=riff(8,()=>[{realValue:60}]);
const piano=(shape=()=>[{realValue:60}])=>{
  const song=riff(8,shape);
  song.tracks[0].playbackInfo.program=0;
  return song;
};
compare(neutral,piano(),'same pulse density on guitar and piano');
compare(piano(j=>[{realValue:60+j%2*12}]),piano(j=>[{realValue:60+j%2*2}]),'keyboard jumps');
compare(piano(()=>[{realValue:60},{realValue:72}]),piano(()=>[{realValue:60},{realValue:64}]),'hand span');
const hands=piano();
hands.tracks[0].staves.push({bars:[bar(voice(8,()=>[{realValue:36}]))]});
compare(hands,piano(),'two hands');
const nearby=structuredClone(hands);
nearby.tracks[0].staves[1].bars=[bar(voice(8,()=>[{realValue:56}]))];
assert.equal(load(nearby),load(hands),'two staves are not one hand');
const tab=piano(()=>[note()]);
const staff=tab.tracks[0].staves[0];
Object.assign(staff,{isStringed:true,showTablature:true,tuning:[64,59,55,50,45,40]});
assert.equal(load(tab),load(riff(8)),'tab played with piano tone');
staff.showTablature=false;
assert.equal(load(tab),load(piano()),'hidden tab');
const marked=(n={},b={})=>{
  const song=riff(8,()=>[{...note(),...n}]);
  for(const beat of song.tracks[0].staves[0].bars[0].voices[0].beats)Object.assign(beat,b);
  return song;
};
for(const key of ['isLetRing','isPalmMute','isStaccato','isDead','isHarmonic','hasBend','isHammerPullOrigin','isTrill','slideInType','slideOutType','vibrato'])
  compare(marked({[key]:true}),riff(8),key);
for(const key of ['tap','pop','slap','graceType','isTremolo','hasWhammyBar'])
  compare(marked({},{[key]:true}),riff(8),key);
const rare=riff(8,j=>[{...note(),hasBend:j===0}]);
assert(Math.abs(load(rare)-load(riff(8))-.1)<1e-9);
const stacked=marked({isTrill:true,hasBend:true,isHarmonic:true},{tap:true});
assert(load(stacked)-load(riff(8))<=1);
const fxVoice=stacked.tracks[0].staves[0].bars[0].voices[0];
assert.equal(load(stacked),load(score([bar(fxVoice,fxVoice)])),'one technique charge per onset');
const drums=pitches=>score([bar(voice(8,()=>pitches.map(pitch=>({realValue:pitch}))))],120,true);
compare(drums([36,42]),drums([38,42]),'kick with hands');
const timed=riff(8,undefined,60);
timed.masterBars=[{tempoAutomations:[{ratioPosition:.5,value:180}]}];
compare(timed,riff(8,undefined,60),'mid-bar acceleration');
compare(riff(8,undefined,180),timed,'partial tempo change');
const slow=score(Array.from({length:8},()=>bar(voice(8))),60);
const fast={...slow,masterBars:[{}, {tempoAutomations:[{value:180,ratioPosition:0}]}]};
compare(fast,slow,'later tempo persists');
const figure=(j)=>[note(3+7*(j%2))];
compare(score([bar(voice(8,figure)),bar(voice(8,j=>figure(j+1)))]),
  score([bar(voice(8,figure)),bar(voice(8,figure))]),'repeated figure');
const many=(n,k)=>Array.from({length:n},()=>bar(voice(k)));
compare(score(many(12,12)),score(many(1,12)),'stamina');
compare(score([...many(46,4),...many(4,16)]),score([...many(49,4),bar(voice(16))]),'sustained solo');
const band=score(many(24,4));
band.tracks.push(track([bar(voice(16))]));
assert(grade(band)<grade(score(many(24,16))));
assert.equal(load({...band,tracks:[...band.tracks].reverse()}),load(band));
assert.equal(load({...band,tracks:[...band.tracks,track(many(24,0))]}),load(band));
// The same solo must retain its full grade when other players take turns.
const solo=()=>Array.from({length:3},()=>bar(voice(14,j=>[
  {...note(15+j%4,1+j%3),isHammerPullOrigin:j%3===0}
])));
const leads=score(solo());
const rest=n=>many(n,0);
const rhythm=n=>many(n,4);
const alternation=score([...rest(32),...solo(),...rest(64)]);
alternation.tracks.push(track(rhythm(99)),track([...rhythm(32),...rest(3),...rhythm(64)]));
assert(grade(leads)>=4);
assert(Math.abs(load(alternation)-load(leads))<1e-8,'short lead among long accompaniment');
assert.equal(grade(alternation),grade(leads));
const peak=difficultyPeak(alternation);
assert.deepEqual([peak.trackIndex,peak.startBar,peak.endBar],[0,33,35]);
const pickup=riff(1);
pickup.masterBars=[{isAnacrusis:true,calculateDuration:()=>120}];
assert.equal(grade(pickup),1,'one pickup note is not a fast run');
const doubled={...alternation,tracks:[...alternation.tracks,...Array(15).fill(alternation.tracks[1])]};
assert.equal(load(doubled),load(alternation),'duplicate piano print staves');
assert.equal(load({...alternation,tracks:alternation.tracks.slice().reverse()}),load(alternation));
const withOutro=score([...solo(),...rhythm(100)]);
assert(load(withOutro)>=load(leads)-1e-8,'easier material on the same track');
const bursts=score([...solo().slice(0,1),...rest(4),...solo().slice(0,1),...rest(4),...solo().slice(0,1)]);
compare(leads,bursts,'rests must break endurance');
const response=score([...solo().slice(0,1),...rest(2)]);
response.tracks.push(track([...rest(1),...solo().slice(0,1),...rest(1)]),track([...rest(2),...solo().slice(0,1)]));
assert(Math.abs(load(response)-load(bursts))<1e-8,'different players do not share stamina');
compare(riff(12,j=>strum().map(n=>note(n.fret+j%2,n.string))),riff(12,strum),'repeated strums');
const parsed=importer.ScoreLoader.loadScoreFromBytes(readFileSync(new URL('../seed/train.gp',import.meta.url)),new Settings());
assert.equal(grade(parsed),client(parsed));
assert(grade(parsed)>=1&&grade(parsed)<=5);
console.log('Whole-score grading: voices, tab, kit coordination, tempo, alternating leads, peak and sustained effort passed');
