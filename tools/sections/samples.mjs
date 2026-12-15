import {openSync,writeSync,closeSync,writeFileSync} from 'node:fs';
import {dataset,root,labels} from './data.mjs';
import {sectionFeatures} from '../../web/section-cues.js';

for(const split of ['train','dev']){
  let songs=0,n=0,width;
  const f=openSync(root+split+'.f32','w');
  for(const {bars,melody,refs} of dataset(split)){
    const ref=new Map(refs.map(r=>[r.start,r.type]));
    const rows=sectionFeatures(bars,melody);
    width=rows[0].length;
    const data=new Float32Array(rows.length*(width+2));
    rows.forEach((row,i)=>data.set([i===0?-1:Number(ref.has(i)),ref.get(i)??-1,...row],i*(width+2)));
    if(!data.every(Number.isFinite))throw Error('Invalid features');
    writeSync(f,data);
    n+=rows.length;songs++;
  }
  closeSync(f);
  console.log({split,songs,n,width});
  writeFileSync(root+'features.json',JSON.stringify({width,labels}));
}
