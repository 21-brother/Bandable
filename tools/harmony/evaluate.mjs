import {records,unpack} from './data.mjs';
import {measure,summarize,symbol} from '../bench-harmony.mjs';
import {pathToFileURL} from 'node:url';
import {inferHarmony as newer} from '../../web/harmony.js';
import {writeFileSync} from 'node:fs';
const [set,path]=process.argv.slice(2);
if(!path||!['previous','validation','tune'].includes(set))throw Error('Expected SPLIT BASELINE_JS');
const {inferHarmony:base}=await import(pathToFileURL(path));
const before=[],after=[],details=[],confusion=new Map();
let oldms=0,newms=0,n=0,m=0,onset=0,found=0,omitted=0;
for(const row of records(set)){
  const {work,refs}=row,s=unpack(row);
  const now=performance.now(),raw=base(s),mid=performance.now(),res=newer(s);
  newms+=performance.now()-mid;oldms+=mid-now;
  const a=measure(raw,refs),b=measure(res,refs);
  before.push({work,scores:a});after.push({work,scores:b});
  n+=raw.reduce((sum,b)=>sum+b.spans.length,0);m+=res.reduce((sum,b)=>sum+b.spans.length,0);
  details.push([work,refs.length,a.full[0],b.full[0]]);
  for(const {i,t,ref} of refs){
    const p=res[i].spans.find(v=>v.start<=t&&v.end>t);
    if(!p){omitted++;continue}
    const y=symbol(p.name);
    found++;if(p.start===t)onset++;
    if(y?.id!==ref.id){
      const cat=y?.root!==ref.root?'root':y.quality===ref.quality?(y.bass===null?'slash':ref.bass===null?'extra':'bass'):(ref.quality||'M')+'->'+(y.quality||'M');
      confusion.set(cat,(confusion.get(cat)||0)+1);
    }
  }
}
const report={set,n,m,onset,found,omitted,oldms,newms,base:summarize(before),new:summarize(after,before)};
writeFileSync('work/harm/result-'+set+'.json',JSON.stringify({report,details},null,2));
console.log({set,scores:before.length,works:report.base.full.works,points:report.base.full.total,oldms,newms,n,m,onset,found,omitted});
for(const [k,v] of Object.entries(report.base))console.log(k,v.byWork,report.new[k].byWork,'/',v.byPoint,report.new[k].byPoint);
console.log(report.new.full.paired,[...confusion].sort((a,b)=>b[1]-a[1]).slice(0,14));
