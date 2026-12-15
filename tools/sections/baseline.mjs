import {dataset,labels} from './data.mjs';
import {counts,summary} from './metrics.mjs';
const rows=[...dataset('train')];
for(const tol of [0,1])console.log(tol,summary(rows.map(r=>counts(r.refs.filter(s=>s.start),r.old.slice(1).map(s=>({...s,type:labels.indexOf(s.kind)})),tol))));
console.log(labels.map((label,i)=>[label,rows.reduce((n,r)=>n+r.refs.filter(a=>a.type===i).length,0)]));
