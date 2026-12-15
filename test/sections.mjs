import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as a from '@coderline/alphatab';
import {mountSections} from '../web/section-strip.js';
import {analyseSections} from '../web/sections.js';
import {melodyAnalysis} from '../web/melody.js';
import {chordMap} from '../web/chords.js';
import {transposeScore} from '../web/transpose.js';
import {counts} from '../tools/sections/metrics.mjs';
import {label} from '../tools/sections/data.mjs';

const load=name=>a.importer.ScoreLoader.loadScoreFromBytes(readFileSync(new URL('../seed/'+name+'.gp',import.meta.url)));
const analyse=score=>analyseSections(score,chordMap(score));
const song=load('train');
assert.equal(song.masterBars.length,52);
assert(song.masterBars.every(bar=>!bar.section));
const result=analyse(song);
assert.equal(result.source,'推测');
assert.deepEqual(result.sections.map(s=>s.start+1),[1,5,13,21,29,37,41,49]);
assert.deepEqual(result.sections.map(s=>s.name),['前奏','主歌 1','副歌 1','主歌 2','副歌 2','独奏','副歌 3','尾奏']);
assert.equal(result.density.length,52);
assert(result.density.every(bin=>bin.length===4 && bin.every(Number.isFinite)));
transposeScore(song,2,24);
assert.deepEqual(analyse(song).sections,result.sections);
const section=new a.model.Section();
section.marker='A';
section.text='手写主歌';
song.masterBars[3].section=section;
song.masterBars[17].section={marker:'B',text:''};
const marked=analyse(song);
assert.equal(marked.source,'谱面');
assert.deepEqual(marked.sections.map(s=>[s.start,s.name]),[[0,'开头'],[3,'手写主歌'],[17,'B']]);
// Do not move, rename or renumber existing anchors, including duplicate names.
const partial=load('train');
const anchors=[[0,'Intro'],[12,'Chorus'],[28,'Chorus'],[48,'Outro']];
for(const [i,text] of anchors)partial.masterBars[i].section={text};
const mixed=analyse(partial);
assert.equal(mixed.source,'谱面 + 推测');
assert.deepEqual(mixed.sections.filter(p=>!p.inferred).map(p=>[p.start,p.name]),anchors);
assert(mixed.sections.some(p=>p.inferred&&p.start===20&&p.kind==='主歌'));
assert(mixed.sections.every((s,i)=>!i||s.start>mixed.sections[i-1].start));
assert.equal(partial.masterBars[20].section,null);
const plain=load('train');
for(const t of plain.tracks)for(const staff of t.staves)staff.bars.fill(staff.bars[12]);
const constant=chordMap(plain);
assert.equal(analyseSections(plain,constant).source,'未分段');
// Do not let two guesses claim the same annotated boundary.
assert.equal(counts([{start:4,type:1}],[{start:3,type:1},{start:5,type:1}],1).hit,1);
assert.equal(label('Pre-Chorus 2'),2);
assert.equal(label('A'),-1);
const short=analyse(load('coast'));
assert.equal(short.source,'未分段');
assert.equal(short.sections.length,1);

// A chord track named Lead and an unnamed melody with a varied second ending.
const timeline=Array.from({length:44},()=>({duration:3840,spans:[]}));
const track=(name,notes)=>({name,staves:[{bars:timeline.map((_,i)=>({voices:[{
  beats:notes(i).map((pitches,j)=>({displayStart:j*960,notes:pitches.map(realValue=>({realValue}))}))
}]}))}]});
const backing=track('Lead',i=>[[48+i%4,52+i%4,55+i%4]]);
const line=track('',i=>{
  const j=i-4;
  if (j<0 || j%14>=8) return [];
  const shift=[0,-1,2][Math.floor(j/14)];
  const bar=j%14;
  return [64,67+bar%5,72-bar%7,i===24?61:69].map(p=>[p+shift]);
});
const arrangement={masterBars:timeline.map(()=>({})),tracks:[backing,line]};
const melody=melodyAnalysis(arrangement,{timeline});
assert.equal(melody.track,line);
assert.equal(melody.groups.length,1);
assert.equal(melody.groups[0].length,8);
const copies=melody.groups[0].copies;
assert.deepEqual(copies.map(c=>[c.start,c.shift-copies[0].shift]),[[4,0],[18,-1],[32,2]]);
arrangement.tracks.reverse();
assert.deepEqual(analyseSections(arrangement,{timeline}).sections.map(p=>[p.start,p.kind]),
  [[0,'前奏'],[4,'副歌'],[12,'间奏'],[18,'副歌'],[26,'间奏'],[32,'副歌'],[40,'尾奏']]);
assert.equal(melodyAnalysis({tracks:[backing]},{timeline}),null);
console.log('Section detection, transposed melodies, beat density, written marks and short arrangements passed');

// Scrolling and navigating must not silently replace a musician's loop.
{
  const elements=new Map();
  const element=()=>({
    classList:{toggle(){}},style:{setProperty(){}},setAttribute(){},hasAttribute(name){return !!this[name];},removeAttribute(){},close(){},
    append(){},replaceChildren(...children){this.children=children;},
    querySelector(){return this.caption??={};}
  });
  function get(id){
    if(!elements.has(id))elements.set(id,element());
    return elements.get(id);
  }
  globalThis.document={getElementById:get,createElement:element};
  globalThis.cancelAnimationFrame=()=>{};
  const changes=[],jumps=[];
  const parts=mountSections(song,{timeline:[]},{
    fixed:result,save(){},seek:i=>jumps.push(i),
    loop(first,last){
      changes.push([first,last]);
      get('loop').checked=first!==null;
      get('loop-from').value=first+1;
      get('loop-to').value=last??52;
      parts.syncLoop(true);
    }
  });
  const segments=get('section-strip').children;
  const click=(i,shiftKey=false)=>segments[i].onclick({shiftKey});
  click(5);
  assert.deepEqual(jumps,[36]);assert.deepEqual(changes,[]);
  get('whole-song').onclick();get('repeat-section').onclick();
  assert.deepEqual(changes,[[0,52]]);assert.deepEqual(jumps,[36]);
  click(3);parts.update(24);
  assert.deepEqual(changes,[[0,52]]);assert.equal(jumps.at(-1),20);
  assert.equal(get('loop-selection').hidden,false);
  click(1,true);parts.update(8);
  assert.equal(changes.length,1);
  get('loop-selection').onclick();
  assert.deepEqual(changes.at(-1),[4,28]);
  click(2);assert.equal(changes.length,2);
  get('whole-song').onclick();
  assert.deepEqual(changes.at(-1),[0,52]);assert.equal(jumps.at(-1),12);
  get('repeat-section').onclick();
  assert.equal(get('loop').checked,false);
  click(5);assert.equal(get('loop').checked,false);
  get('repeat-section').onclick();
  assert.deepEqual(changes.at(-1),[36,40]);
  click(1);assert.equal(get('loop').checked,false);assert.equal(jumps.at(-1),4);
  get('loop').checked=true;
  get('loop')['data-exact']=true;
  get('loop-from').value=1;get('loop-to').value=52;
  parts.syncLoop(true);
  assert.match(get('selection-summary').textContent,/选区循环/);
  get('whole-song').onclick();
  assert.deepEqual(changes.at(-1),[0,52]);
  parts.dispose();
  const badge=get('section-source');
  badge.replaceChildren=(...children)=>{badge.children=children;};
  const supplemented=mountSections(partial,chordMap(partial),{seek(){},loop(){assert.fail('changed loop');}});
  assert.equal(badge.children[0].textContent,'仅看原标记');
  badge.children[0].onclick();
  assert.deepEqual(supplemented.snapshot().sections.map(s=>s.start),anchors.map(([i])=>i));
  badge.children[0].onclick();
  assert.deepEqual(supplemented.snapshot().sections,mixed.sections);
  supplemented.dispose();
  delete globalThis.document;delete globalThis.cancelAnimationFrame;
}
console.log('Navigation, explicit section loops, whole-song position and shift selections passed');
