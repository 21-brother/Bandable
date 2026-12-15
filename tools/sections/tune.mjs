import {predict,kinds} from '../../web/section-model.js';
import {dataset} from './data.mjs';
import {summary,counts} from './metrics.mjs';
const perf=new Map();
for(const {refs,bars,melody} of dataset('dev')){
  const probs=predict(bars,melody).map(({p,scores},start)=>({p,start,type:scores.indexOf(Math.max(...scores))}));
  for(const cutoff of [.16,.21,.26,.31,.36,.41,.46,.51,.60,.72]){
    const pred=[];
    for(const item of probs.filter((a,i)=>i>=3&&i<=bars.length-2&&a.p>=cutoff).sort((a,b)=>b.p-a.p)){
      if(!pred.some(o=>Math.abs(o.start-item.start)<3))pred.push(item);
    }
    if(!perf.has(cutoff))perf.set(cutoff,[]);
    perf.get(cutoff).push(counts(refs.filter(a=>a.start),pred.sort((a,b)=>a.start-b.start),0));
  }
}
for(const [c,rows] of perf){
  const {precision,recall,f1,macroF1,labelAccuracy}=summary(rows);
  console.log(c,{precision,recall,f1,macroF1,labelAccuracy});
}
