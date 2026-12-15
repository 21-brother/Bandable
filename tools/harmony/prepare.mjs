// Extract each GP once. Labels are stored separately from the note-only score.
import {corpus,decode,comparable,references} from '../bench-harmony.mjs';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {gzipSync} from 'node:zlib';
import * as alpha from '@coderline/alphatab/core';

alpha.Logger.logLevel=alpha.LogLevel.Error;
const root=process.argv[2];
const [index=0,count=1]=process.argv.slice(3).map(Number);
if(!root||!Number.isInteger(index)||!Number.isInteger(count)||index<0||index>=count)
  throw Error('Expected PACK_DIR [shardIndex shardCount]');
const {tune,train,previous,validation}=JSON.parse(readFileSync(new URL('./sets.json',import.meta.url)));
const ids=[...tune,...train,...previous,...validation];
if(new Set(ids).size!==ids.length)throw Error('Overlapping packs');
mkdirSync('work/harm/cache',{recursive:true});

function beats(bar){
  return bar.voices.flatMap(v=>v.beats.filter(b=>!b.isRest&&!b.graceType).map(b=>{
    const notes=b.notes.filter(n=>!n.isDead&&!n.isPercussion&&Number.isInteger(n.realValue)&&n.realValue>=0);
    // Complement the pitch for ties so a tied MIDI 0 remains distinguishable.
    return [b.displayStart,b.displayDuration,...notes.map(n=>n.isTieDestination?~n.realValue:n.realValue)];
  }));
}

for(const id of ids.filter((_,i)=>i%count===index)){
  const rows=[];
  for(const {work,raw,ext,hash} of corpus(root,String(id))){
    const score=decode(raw,ext);
    const row={work,hash};
    rows.push(row); // Even unmarked titles participate in split exclusion.
    if(!comparable(score))continue;
    const refs=references(score);
    if(!refs.length)continue;
    row.refs=refs;
    row.bars=score.masterBars.map(m=>[m.timeSignatureNumerator,m.timeSignatureDenominator,
      m.keySignature,m.keySignatureType,m.calculateDuration()]);
    row.parts=score.tracks.flatMap(t=>t.staves.filter(st=>!st.isPercussion).map(st=>
      [t.name,t.playbackInfo.program,t.staves.length,st.index,st.bars.map(beats)]));
  }
  writeFileSync('work/harm/cache/'+id+'.gz',gzipSync(JSON.stringify(rows),{level:1}));
}
