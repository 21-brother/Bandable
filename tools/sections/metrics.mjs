// Sorted one-to-one matching. A nearby prediction can earn at most one hit.
export function pairs(refs,pred,tolerance){
  const matches=[];
  for(let i=0,j=0;i<refs.length&&j<pred.length;){
    const delta=pred[j].start-refs[i].start;
    if(delta < -tolerance)j++;
    else if(delta > tolerance)i++;
    else matches.push([refs[i++],pred[j++]]);
  }
  return matches;
}
export function counts(refs,pred,tolerance){
  const matches=pairs(refs,pred,tolerance);
  const hit=matches.length;
  const named=matches.filter(([a])=>a.type>=0);
  const right=named.filter(([a,b])=>a.type===b.type).length;
  return {ref:refs.length,pred:pred.length,hit,named:named.length,right,
    labeled:refs.filter(a=>a.type>=0).length,f1:2*hit/(refs.length+pred.length||1)};
}
export function summary(rows){
  const sum=key=>rows.reduce((n,r)=>n+r[key],0);
  const pct=(a,b)=>b?+(100*a/b).toFixed(2):null;
  const hits=sum('hit'),n=sum('ref'),p=sum('pred');
  return {songs:rows.length,boundaries:n,predicted:p,correct:hits,precision:pct(hits,p),recall:pct(hits,n),
    f1:pct(2*hits,n+p),macroF1:pct(sum('f1'),rows.length),matchedNames:sum('named'),
    labelAccuracy:pct(sum('right'),sum('named')),labeled:sum('labeled'),right:sum('right'),jointRecall:pct(sum('right'),sum('labeled'))};
}
