import {readFileSync,openSync,writeSync,closeSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {prepareBars} from '../../web/harmony.js';
import {context,describe,qualities,dimensions} from '../../web/harmony-features.js';
const dir='work/harm/', sets=JSON.parse(readFileSync(new URL('./sets.json',import.meta.url)));
export function* records(set){
  // Exclude shared titles, identical files and duplicate note sequences even
  // if the tab was renamed, re-tagged or its staves were reordered.
  const blocked=new Set(),seen=new Set(),notes=new Set();
  function fingerprint(row){
    const partHashes=row.parts.map(p=>createHash('sha256').update(JSON.stringify(p[4])).digest('hex'));
    return partHashes.sort().join();
  }
  const forbid={
    tune:[], train:[...sets.tune,...sets.previous], previous:sets.dev,
    validation:[...sets.train,...sets.tune,...sets.previous]
  }[set];
  if(!forbid)throw Error('Unknown split');
  const packs=p=>JSON.parse(gunzipSync(readFileSync(dir+'cache/'+p+'.gz')));
  for(const p of forbid)for(const row of packs(p)){blocked.add(row.work);seen.add(row.hash);if(row.refs)notes.add(fingerprint(row))}
  for(const p of sets[set])for(const row of packs(p)){
    if(blocked.has(row.work)||seen.has(row.hash))continue;
    seen.add(row.hash);
    if(!row.refs||notes.has(fingerprint(row)))continue;
    if(set==='train')notes.add(fingerprint(row));
    yield row;
  }
}
export function unpack(row){
  const masterBars=row.bars.map(([timeSignatureNumerator,timeSignatureDenominator,keySignature,keySignatureType,len],index)=>({index,timeSignatureNumerator,timeSignatureDenominator,keySignature,keySignatureType,calculateDuration:()=>len}));
  const tracks=row.parts.map(([name,program,count,index,measures])=>{
    const bars=measures.map(b=>({voices:[{beats:b.map(([displayStart,displayDuration,...ps])=>({displayStart,displayDuration,notes:ps.map(p=>({realValue:p<0?~p:p,isTieDestination:p<0}))}))}]}));
    const staves=[{index,bars}];
    // Preserve upper-staff weighting without adding another sounding part.
    if(count>1)staves.push({isPercussion:true});
    return {name,playbackInfo:{program},staves};
  });
  return {tracks,masterBars};
}
if(import.meta.main)for(const split of process.argv.slice(2)){
  if(!['train','tune'].includes(split))throw Error('Expected train or tune');
  const f=openSync(dir+split+'.f32','w'),works=new Set();
  let n=0,s=0,unknown=0;
  for(const row of records(split)){
    const ctx=context(prepareBars(unpack(row)));
    const data=new Float32Array(row.refs.length*(dimensions+4));
    let j=0;
    works.add(row.work);s++;
    for(const {i,t,ref} of row.refs){
      const q=qualities.indexOf(ref.quality);
      if(q<0)unknown++;
      data[j++]=ref.root;data[j++]=q;data[j++]=ref.bass===null?0:(ref.bass+12-ref.root)%12;
      data[j++]=1/Math.sqrt(Math.max(16,row.refs.length));
      data.set(describe(ctx,i,t),j);j+=dimensions;n++;
    }
    writeSync(f,data);
  }
  closeSync(f);console.log({split,n,s,works:works.size,unknown,dimensions});
}
