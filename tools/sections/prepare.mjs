// Run from the project root. Only local aggregates and predicted positions are cached.
import {corpus,decode} from '../bench-harmony.mjs';
import {chordMap} from '../../web/chords.js';
import {melodyAnalysis} from '../../web/melody.js';
import {arrangementCues} from '../../web/section-cues.js';
import {createHash} from 'node:crypto';
import {mkdirSync,writeFileSync,existsSync} from 'node:fs';
import {gzipSync} from 'node:zlib';
import {packIds} from './data.mjs';
import {fork,execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import * as alpha from '@coderline/alphatab/core';

const root='work/section-eval/';
const [dir,count='400',jobs='6',shard]=process.argv.slice(2);
if(!dir)throw Error('Expected PACK_DIR [packs] [jobs]');
if(shard===undefined){
  mkdirSync(root,{recursive:true});
  const baseline=execFileSync('git',['show','v0.20.4:web/sections.js'],{encoding:'utf8'});
  writeFileSync(root+'before.mjs',baseline.replace("'./melody.js'","'../../web/melody.js'")+'\nexport {describe};\n');
  await Promise.all(Array.from({length:+jobs},(_,i)=>new Promise((resolve,reject)=>{
    fork(fileURLToPath(import.meta.url),[dir,count,jobs,String(i)]).on('exit',code=>code?reject(Error('Worker '+i+' failed')):resolve());
  })));
}else{
  alpha.Logger.logLevel=alpha.LogLevel.Error;
  const {analyseSections,describe}=await import('../../work/section-eval/before.mjs');
  const digest=v=>createHash('sha256').update(v).digest('hex');
  const ids=packIds.slice(0,+count);
  for(const id of ids.filter((_,i)=>i%jobs===+shard)){
    const dest=root+id+'.gz';
    if(existsSync(dest))continue;
    const rows=[];
    let errors=0;
    for(const {raw,hash,work,ext} of corpus(dir,String(id))){
      try{
        const score=decode(raw,ext),n=score.masterBars.length;
        if(n<24||n>360)continue;
        const marks=[];
        for(const [i,b] of score.masterBars.entries()){
          const text=b.section?.text?.trim()||b.section?.marker?.trim();
          if(text)marks.push([i,text]);
          b.section=null;
        }
        if(marks.length<4||marks.length>n/3||marks.at(-1)[0]<n*.5)continue;
        const harmony=chordMap(score),m=melodyAnalysis(score,harmony);
        const bars=describe(score,harmony,m);
        const cues=arrangementCues(score);
        const notes=digest(JSON.stringify(bars.map(b=>[b.notes,b.rhythm,b.register,b.meter])));
        const old=analyseSections(score,harmony,m).sections;
        const melody=m?{bars:m.bars,groups:m.groups,lead:score.tracks.indexOf(m.track)}:null;
        rows.push({hash,work,notes,marks,old,bars:bars.map((b,i)=>({...b,kit:[...b.kit],...cues[i]})),melody});
      }catch(e){if(++errors===1)console.warn('pack',id,e.message.slice(0,100));}
    }
    writeFileSync(dest,gzipSync(JSON.stringify({id,errors,rows}),{level:1}));
    console.log(id,rows.length,errors);
  }
}
