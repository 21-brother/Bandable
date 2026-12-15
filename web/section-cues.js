// Extra cues for song structure. Never use the author's rehearsal marks here.
export function arrangementCues(score){
  const vocal=score.tracks.findIndex(t=>!t.isPercussion &&
    /\b(vocals?|vox|voice|sing(?:er)?|chant|gesang|vokal)\b|主唱|人声|歌声|演唱|ボーカル/i.test(t.name));
  const bass=score.tracks.findIndex(t=>!t.isPercussion && (
    (t.playbackInfo?.program>=32 && t.playbackInfo.program<=39)||/\bbass\b|贝斯|貝斯|ベース/i.test(t.name)));
  return score.masterBars.map((bar,i)=>{
    const prev=score.masterBars[i-1];
    return {vocal,bass,repeat:!!(bar.isRepeatStart||prev?.isRepeatEnd||bar.alternateEndings),
      double:!!prev?.isDoubleBar,tempo:!!bar.tempoAutomations?.length,
      key:i>0&&prev.keySignature!==bar.keySignature};
  });
}
const limit=x=>Math.min(1,Math.max(0,x));
const ratio=(a,b)=>Math.abs(a-b)/Math.max(a,b,1);
const average=(v,a,b)=>a===b?0:(v[b]-v[a])/(b-a);
function sums(values){
  const out=new Float64Array(values.length+1);
  for(let i=0;i<values.length;i++)out[i+1]=out[i]+values[i];
  return out;
}

// Change of texture across a boundary, independent of key and transposition.
export function textureDistance(a,b){
  let change=0,active=0,rhythm=0;
  for(let j=0;j<a.activity.length;j++){
    const x=a.activity[j],y=b.activity[j];
    if(x||y){active++;change+=ratio(x,y);}
  }
  for(let k=0;k<8;k++)rhythm+=ratio(a.rhythm[k],b.rhythm[k]);
  return .5*change/(active||1)+.25*ratio(a.notes,b.notes)+.25*rhythm/8;
}

function phrase(bars){
  const n=bars.length;
  const best=Array.from({length:n},()=>[0,0,0,0,0,0]);
  // An aligned return is most convincing when it *starts* matching here.
  // Bound the look-back and reuse each diagonal rather than building an N² matrix.
  for(let gap=4;gap<=Math.min(n-4,112);gap++){
    const sim=new Float32Array(n-gap);
    for(let i=0;i<sim.length;i++){
      const a=bars[i],b=bars[i+gap];
      if(!a.notes||!b.notes)continue;
      sim[i]=(.8+.2*Number(a.root===b.root))*(1-textureDistance(a,b))**3;
    }
    const prefix=sums(sim);
    for(let i=0;i<=sim.length-4;i++){
      const pre=(prefix[i]-prefix[Math.max(i-4,0)])/4;
      const post=average(prefix,i,i+4);
      const long=(prefix[Math.min(sim.length,i+8)]-prefix[i])/8;
      const a=best[i],b=best[i+gap];
      a[0]=Math.max(a[0],post);b[1]=Math.max(b[1],post);
      a[2]=Math.max(a[2],post-pre);b[3]=Math.max(b[3],post-pre);
      a[4]=Math.max(a[4],long);b[5]=Math.max(b[5],long);
    }
  }
  return best;
}

export function sectionFeatures(bars,melody){
  const n=bars.length,returns=phrase(bars);
  const vocal=bars[0].vocal,bass=bars[0].bass;
  const layers=bars.map(b=>[
    Math.log1p(b.notes)/5,b.activity.filter(Boolean).length/b.activity.length,
    b.kit.size/7,b.register/90,limit(b.lead/10),Number(b.lead>0),
    limit((b.activity[vocal]||0)/8),limit((b.activity[bass]||0)/8)
  ]);
  const totals=layers[0].map((_,j)=>sums(layers.map(v=>v[j])));
  const starts=new Set(),ends=new Set();
  for(const g of melody?.groups??[])for(const c of g.copies){
    starts.add(c.start);ends.add(c.start+g.length);
  }
  const edges=bars.map((b,i)=>i?textureDistance(bars[i-1],b):0);
  const phases=[4,8].map(size=>{
    const bins=Array(size).fill(0);
    edges.forEach((x,i)=>bins[i%size]+=x*x);
    const peak=Math.max(.001,...bins);
    return bins.map(x=>x/peak);
  });
  const crash=b=>Number(b.kit.has(49)||b.kit.has(57));
  return bars.map((b,i)=>{
    const prev=bars[i-1]??b,left=Math.max(0,i-4),right=Math.min(n,i+4);
    const row=[i/n,limit(i/16),limit((n-i)/16),limit(n/200),Number(i===0),
      Number(i%4===0),Number(i%8===0),Number((n-i)%4===0),
      phases[0][i%4],phases[1][i%8],Number(b.meter!==prev.meter),
      +b.repeat,+b.double,+b.tempo,+b.key,crash(b),crash(prev),Number(vocal>=0),
      Number(starts.has(i)),Number(ends.has(i)),...returns[i],
      edges[i],edges[i-1]??0,edges[i+1]??0,edges[i+2]??0,
      limit(b.rhythm[0]/8),limit(prev.rhythm[7]/8),Number(!prev.notes),Number(!b.notes)];
    // Compare the two phrases as well as the adjacent bars. A fill produces
    // a sharp local edge but almost no change in four-bar averages.
    for(const [j,prefix] of totals.entries()){
      const before=average(prefix,left,i),after=average(prefix,i,right);
      row.push(layers[i][j],layers[Math.max(0,i-1)][j],before,after,
        Math.abs(before-after),limit(after/Math.max(.01,prefix[n]/n)*.5));
    }
    let cross=0;
    for(let j=left;j<i;j++)for(let k=i;k<right;k++)cross+=textureDistance(bars[j],bars[k]);
    row.push(cross/Math.max(1,(right-i)*(i-left)));
    for(const offset of [2,4,8]){
      row.push(i>=offset?textureDistance(bars[i-offset],b):0,i+offset<n?textureDistance(b,bars[i+offset]):0);
    }
    return row;
  });
}
