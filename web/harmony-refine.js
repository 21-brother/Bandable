import net from './harmony-weights.js';
import bassNet from './harmony-bass.js';
import {context,describe,qualities,channels} from './harmony-features.js';

// Unpack once, in input-major order to skip inactive chroma bins.
function layer({inDim,outDim,weights,scale,bias}){
  const raw=atob(weights),w=new Float32Array(raw.length);
  for(let j=0;j<outDim;j++)for(let i=0;i<inDim;i++)
    w[i*outDim+j]=(raw.charCodeAt(j*inDim+i)<<24>>24)*scale[j];
  return (x,out)=>{
    out.set(bias);
    for(let i=0;i<inDim;i++){
      const v=x[i];
      if(v<=0)continue; // ReLU on hidden inputs. Feature values are nonnegative.
      for(let j=0,k=i*outDim;j<outDim;j++)out[j]+=v*w[k+j];
    }
  };
}
// Both classifiers use the same feature prefix and non-rotating tail.
// The bass classifier needs only the first 24 chroma rows and is run for
// a single root when an actual chord tone could form an inversion.
function compile(network){
  const layers=network.map(layer);
  const size=network[0].inDim;
  const tail=size-12;
  const relative=Array.from({length:12},(_,root)=>Uint16Array.from({length:size},(_,i)=>
    i>=tail?channels*12+i-tail:i-i%12+(i+root)%12));
  return ()=>{
    const input=new Float32Array(size);
    const hidden=network.slice(0,-1).map(l=>new Float32Array(l.outDim));
    const outputs=relative.map(()=>new Float32Array(network[2].outDim));
    return (v,mask)=>{
      for(let p=0;p<12;p++){
        if(!(mask&(1<<p)))continue;
        const index=relative[p];
        for(let j=0;j<size;j++)input[j]=v[index[j]];
        layers[0](input,hidden[0]);layers[1](hidden[0],hidden[1]);layers[2](hidden[1],outputs[p]);
      }
      return outputs;
    };
  };
}
const predictor=compile(net),bassPredictor=compile(bassNet);
function argmax(v,start,end){
  let best=start;
  for(let j=start+1;j<end;j++)if(v[j]>v[best])best=j;
  return best-start;
}

function observe(bar,start,end){
  let mask=0,played=0,bass=Infinity,heldBass=-1,heldUntil=start,onlyBlocks=true,guitar=false;
  for(const n of bar.notes){
    if(n.start>=end)break;
    if(n.end<=start)continue;
    mask|=1<<n.pc;
    if(n.guitar)guitar=true;
    if(n.chord&&!n.upper)played|=n.voicing;
    if(n.start<=start)bass=Math.min(bass,n.pitch);
    // A bass player may re-attack the same pitch on every beat.
    if(n.kind==='贝斯'&&n.start<=heldUntil&&(heldBass<0||heldBass===n.pc)){
      heldBass=n.pc;
      heldUntil=Math.max(heldUntil,n.end);
    }
    if(n.start!==start||n.end!==end||!n.chord)onlyBlocks=false;
  }
  return {mask,played,bass:bass%12,heldBass:heldUntil>=end?heldBass:-1,onlyBlocks,guitar};
}

const thirdMask=root=>(1<<((root+3)%12))|(1<<((root+4)%12));

// An intact repeated grip or an ascending broken triad spells its own
// inversion. Do not infer it from one low string in a changing pattern.
function voicedInversion(bar,start,end,bass,mask){
  if(end-start<bar.pulse||start%bar.pulse)return false;
  let last=-1,count=0,low=Infinity,previous=-1,ascending=0,blocks;
  for(const n of bar.notes){
    if(n.start>=end)break;
    if(n.end<=start||n.upper||n.kind==='主音')continue;
    if(!n.guitar||n.start<start)return false;
    if(n.start===last){
      if(!blocks||n.voicing!==mask)return false;
      continue;
    }
    if(count===0){
      if(n.start!==start||n.pc!==bass)return false;
      low=n.pitch;
      blocks=n.chord;
    }
    if(!blocks&&count>0&&n.chord&&
       (ascending|n.voicing)===mask&&n.pitch>=low&&n.end>=end&&count<=2)return true;
    if(blocks!==n.chord||n.pitch<low)return false;
    if(blocks){
      if(n.pc!==bass||n.voicing!==mask)return false;
    }else if(count<3){
      if(n.pitch<=previous)return false;
      previous=n.pitch;
      ascending|=1<<n.pc;
    }
    count++;
    last=n.start;
  }
  return blocks?count>=2:count>=3&&ascending===mask;
}

// Keep a quiet or doubled bass under ornamented upper voices when it
// returns at the bottom of several grips, or supports a long final grip.
function anchoredBass(bar,start,end,pc,mask){
  let count=0,previous=-1;
  for(const n of bar.notes){
    if(n.start>=end)break;
    if(n.start<start||!n.guitar||!n.chord||n.kind==='主音'||n.upper||n.start===previous)continue;
    previous=n.start;
    if(n.pc!==pc)continue;
    if(n.voicing===mask&&n.end-n.start>=bar.pulse&&n.end>=end&&n.start>start)return true;
    count++;
  }
  return count>=3&&count*bar.pulse>(end-start)*1.5;
}

// Re-rank only ambiguous labels from the segmenter. The three logit heads
// encode the root, its quality, and an optional bass relative to that root.
function decide(ctx,i,span,predict,models){
  const {start,end}=span,bar=ctx.bars[i];
  const {mask,played,bass,heldBass,onlyBlocks,guitar}=observe(bar,start,end);
  if(!guitar)return repeatedLow(bar,span,models)??span.name;
  const shape=span.name.match(/^([A-G][b#]?)([^/]*)(?:\/(.*))?$/);
  const prior=bar.names.indexOf(shape[1]),quality=shape[2];
  const hasThird=mask&thirdMask(prior);
  const playedThird=played&thirdMask(prior);
  const voiced=models[prior].get(quality);
  // A separate low second under an intact major triad is clearer as
  // e.g. C/D than Cadd9/D, provided the ninth is not doubled above it.
  if(quality==='add9'&&bass===(prior+2)%12&&played===voiced.mask&&onlyBlocks&&
     bar.notes.filter(n=>n.pc===bass&&n.start===start).length===1)
    return bar.names[prior]+'/'+bar.names[bass];
  // Preserve block inversions, written-out extensions and bare fifths.
  if(onlyBlocks&&played===mask&&quality!=='5'&&shape[3])return span.name;
  // Protect a seventh chord over its fifth when the whole grip is
  // sustained. A low seventh may instead be an independent moving bass.
  if(shape[3]===bar.names[bass]&&bass===(prior+7)%12&&quality.includes('7')&&
     bar.notes.some(n=>n.start===start&&n.guitar&&n.voicing===voiced.mask&&
       n.pc===bass&&n.end-start>=bar.pulse))return span.name;
  if(played===voiced.mask&&voiced.pcs.length>3&&(bass===prior||onlyBlocks))return span.name;
  // A downbeat bass note followed by the same broken or strummed triad
  // (e.g. a bass–chord–chord accompaniment) is stronger than a passing low.
  if(shape[3]===bar.names[bass]&&played===voiced.mask&&end-start>=bar.pulse*2&&
     bar.notes.some(n=>n.start===start&&n.guitar&&!n.chord&&n.pc===bass&&
       n.kind!=='主音'&&n.end-start>=bar.pulse*.8)&&
     !bar.notes.some(n=>n.start===start&&(n.chord||n.kind==='贝斯')))return span.name;
  if(quality==='5'&&!hasThird)return span.name;
  if(shape[3]===bar.names[bass]){
    if(heldBass===bass&&end-start>=bar.pulse)return span.name;
    if(quality===''||quality==='m'){
      if(mask===voiced.mask&&voicedInversion(bar,start,end,bass,mask))return span.name;
      // Below one beat, require the guitarist to double the bass at the
      // bottom of the complete grip. Notes are sorted by onset and pitch.
      if(heldBass===bass&&end-start>=bar.pulse/2){
        const grip=bar.notes.find(n=>n.start===start&&n.guitar&&n.chord&&!n.upper&&n.kind!=='主音');
        if(grip?.pc===bass&&grip.end>=end&&grip.voicing===voiced.mask)return span.name;
      }
    }
  }
  const v=describe(ctx,i,start);
  const scores=predict(v,mask);
  // Compare complete hypotheses. Quality logits have a different offset
  // for each candidate root, so normalize them before adding the root
  // prior and the penalty for an implausible bass. The bass head was
  // upweighted during training; require a margin to add a slash.
  const split=1+qualities.length;
  let best=-Infinity,winner;
  for(let root=0;root<12;root++){
    if(!(mask&(1<<root)))continue;
    const y=scores[root];
    const qmax=y[1+argmax(y,1,split)];
    const bmax=y[split+argmax(y,split,split+12)];
    let normal=0;
    for(let j=1;j<split;j++)normal+=Math.exp(y[j]-qmax);
    const norm=qmax+Math.log(normal);
    const offset=(bass-root+12)%12;
    const inversion=root===prior&&shape[3]===bar.names[bass];
    const bonus=inversion ? (offset===7 ? 1.1 : 1.9) : 0;
    const slash=offset>0&&y[split+offset]+bonus>y[split]+1.85;
    const bfit=y[split+(slash?offset:0)]-bmax;
    const rfit=y[0]+(root===prior ? 1.05 : 0)+.4*bfit;
    let qualityScore=-Infinity,choice;
    for(let j=0;j<qualities.length;j++){
      const q=qualities[j],form=models[root].get(q);
      if((form.minimum&mask)!==form.minimum)continue;
      let value=y[1+j];
      if(root===prior&&quality===q){
        if(q==='5'&&!playedThird)value+=1.5;
        else value+=q&&q!=='m' ? .7 : .15;
      }
      if(value>qualityScore){qualityScore=value;choice=q;}
    }
    const fit=rfit+.55*(qualityScore-norm);
    if(fit>best){
      best=fit;
      winner={root,choice,slash,offset,inversion};
    }
  }
  if(!winner)return span.name;
  const {root,choice,offset,inversion}=winner;
  let useBass=winner.slash;
  const form=models[root].get(choice);
  if(offset>0&&form.pcs.includes(bass)){
    // A low string in a changing strum may be incidental. Outside major
    // thirds, require support from another pass or the accompaniment.
    const clean=inversion&&(mask===voiced.mask||!played||voiced.pcs.length>3||
      end-start<bar.pulse||anchoredBass(bar,start,end,bass,voiced.mask));
    const supported=winner.slash||offset===4||heldBass===bass||clean;
    const fill=v[17*12+bass]&&heldBass!==bass&&!winner.slash;
    useBass=false;
    if(form.pcs.length===4&&form.mask===mask&&voicedInversion(bar,start,end,bass,mask)){
      useBass=true;
    }else if(supported&&!fill){
      const b=ctx.bassPredict(v,1<<root)[root];
      if(inversion)b[split+offset]+=offset===7?1.5:2.2;
      useBass=argmax(b,split,split+12)===offset;
    }
  }
  // A major sixth over its fifth and a minor seventh over its seventh
  // use the same pitches. Use the independent root vote to break this
  // tie without changing the sounding notes or inventing a new bass.
  if(useBass&&choice==='6'&&offset===7){
    const minor=(root+9)%12;
    const votes=ctx.bassPredict(v,(1<<root)|(1<<minor));
    if(votes[minor][0]>votes[root][0])return bar.names[minor]+'m7/'+bar.names[bass];
  }
  return bar.names[root]+choice+(useBass?'/'+bar.names[bass]:'');
}

// Two equal-length picking figures with identical upper notes can differ
// only in their downbeat bass. Compare actual notes, not just pitch sets.
function repeatedFigure(bar,span,models){
  const {start,end}=span,half=(end-start)/2;
  if(half<bar.pulse*2||half%bar.pulse||start%bar.pulse)return;
  const notes=bar.notes.filter(n=>n.start<end&&n.end>start&&!n.upper&&n.kind!=='主音');
  if(notes.length<6||notes.length%2)return;
  const mid=notes.length/2,a=notes[0],b=notes[mid];
  if(a.start!==start||a.pc===b.pc||!a.attack||!b.attack)return;
  let mask=0;
  for(let j=0;j<mid;j++){
    const x=notes[j],y=notes[j+mid];
    if(!x.guitar||!y.guitar||x.start+half!==y.start||x.end+half!==y.end||y.end>end)return;
    if(j&&(x.pitch!==y.pitch||x.pitch<=Math.max(a.pitch,b.pitch)))return;
    mask|=(1<<x.pc)|(1<<y.pc);
  }
  const chord=triad(mask,models);
  if(!chord||![a.pc,b.pc].includes(chord.root))return;
  const root=bar.names[chord.root]+chord.quality;
  const name=pc=>pc===chord.root?root:root+'/'+bar.names[pc];
  return [{start,end:b.start,name:name(a.pc)},{start:b.start,end,name:name(b.pc)}];
}

// A sustained pedal can make the segmenter overlook a new rhythm-guitar
// chord. Revisit only changed voicings, never individual melody attacks.
function changes(bar,start,end){
  const cuts=[];
  let last=0,previous=-1;
  for(const n of bar.notes){
    if(n.start>=end)break;
    if(n.start<start||!n.guitar||!n.attack||!n.chord||n.upper||n.kind==='主音'||n.start===previous)continue;
    previous=n.start;
    const shape=n.voicing;
    if(last && shape!==last && (shape&~last) && (last&~shape) &&
       n.start-start>=bar.pulse/4 && end-n.start>=bar.pulse/4 &&
       n.end-n.start>=bar.pulse/4)cuts.push(n);
    last=shape;
  }
  return cuts;
}
function splitSpan(ctx,i,span,predict,models,result){
  const bar=ctx.bars[i];
  const pair=repeatedFigure(bar,span,models);
  const first=pair?.[0]??{...span,name:decide(ctx,i,span,predict,models)};
  const prev=result.at(-1);
  if(prev?.name===first.name&&prev.end===first.start)prev.end=first.end;
  else result.push(first);
  if(pair){
    result.push(pair[1]);
    return;
  }
  for(const n of changes(bar,span.start,span.end)){
    const last=result.at(-1);
    if(last.name.match(/^[A-G][b#]?/)[0]===bar.names[n.pc])continue;
    const v=describe(ctx,i,n.start);
    const scores=predict(v,n.voicing);
    const y=scores[n.pc];
    let alt=-Infinity;
    for(let r=0;r<12;r++)if(r!==n.pc&&(n.voicing&(1<<r)))alt=Math.max(alt,scores[r][0]);
    if(y[0]-alt<(n.start%bar.pulse===0?1:2.5))continue;
    const quality=qualities[argmax(y,1,1+qualities.length)];
    const model=models[n.pc].get(quality);
    if((n.voicing&model.minimum)!==model.minimum)continue;
    last.end=n.start;
    result.push({name:bar.names[n.pc]+quality,start:n.start,end:span.end});
  }
}

// A re-articulated low pitch can be shorter than a held chord on a
// separate staff. Track its coverage rather than a single note length.
function repeatedLow(bar,{start,end},models){
  if(end-start<bar.pulse*2)return;
  let mask=0,low=Infinity,pitch,until=start,count=0;
  for(const n of bar.notes){
    if(n.start>=end)break;
    if(n.end<=start||n.kind==='主音'||n.upper)continue;
    if(n.chord){
      if(n.start!==start||n.end!==end)return;
      low=Math.min(low,n.pitch);
      mask|=n.voicing;
    }else{
      if(n.start!==until||count&&pitch!==n.pitch)return;
      pitch=n.pitch;
      count++;
      until=n.end;
    }
  }
  if(count<2||pitch>=low||until!==end)return;
  const chord=triad(mask,models);
  if(chord&&chord.root!==pitch%12&&chord.pcs.includes(pitch%12))
    return bar.names[chord.root]+chord.quality+'/'+bar.names[pitch%12];
}

export function refine(bars,timeline,protectedBars,models){
  // Non-guitar scores use note evidence only, without either classifier.
  if(!bars.some(b=>b.notes.some(n=>n.guitar))){
    for(const [i,b] of timeline.entries()){
      if(protectedBars.has(i))continue;
      for(const span of b.spans)span.name=repeatedLow(bars[i],span,models)??span.name;
    }
    return timeline;
  }
  const ctx=context(bars),predict=predictor();
  ctx.bassPredict=bassPredictor();
  for(const [i,b] of timeline.entries()){
    if(!b.spans.length||protectedBars.has(i))continue;
    const result=[];
    for(const span of b.spans)splitSpan(ctx,i,span,predict,models,result);
    const bar=bars[i];
    if(bar.notes.some(n=>n.guitar&&n.chord&&n.kind!=='主音')){
      b.spans=bar.notes.some(n=>n.kind==='贝斯')
        ? bassLine(bar,result,models) : pedalChanges(bar,result,models);
    }else b.spans=result;
  }
  return timeline;
}

// A complete guitar grip held across an entire bass phrase supplies
// an unchanging upper harmony. Only sustained changes merit a new symbol.
function heldTriad(bar,spans,line,models){
  if(line.length<2||!spans.length)return;
  const start=spans[0].start,end=spans.at(-1).end;
  if(line[0].start!==start||line.at(-1).end!==end)return;
  let lowest=Infinity,mask=0;
  for(const n of bar.notes){
    if(n.kind==='主音'||n.upper)continue;
    if(n.kind==='贝斯'){
      if(n.chord)return;
      continue;
    }
    if(!n.guitar||!n.chord||n.start!==start||n.end!==end)return;
    lowest=Math.min(lowest,n.pitch);
    mask|=n.voicing;
  }
  if(line.some((n,i)=>n.pitch>=lowest||(i>0&&line[i-1].end!==n.start)))return;
  const chord=triad(mask,models);
  if(!chord)return;
  const name=bar.names[chord.root]+chord.quality;
  // A walk away from the root under a single held grip is one chord.
  if(line.length>=3&&line[0].pc===chord.root&&line.every(n=>n.end-n.start<=bar.pulse))
    return [{start,end,name}];
  if(line.some(n=>n.pc!==chord.root&&n.end-n.start<bar.pulse*2))return;
  return line.map(n=>({start:n.start,end:n.end,
    name:n.pc===chord.root?name:name+'/'+bar.names[n.pc]}));
}

// A sustained bass part can move below a stationary chord. Keep this
// separate from melodic onsets and from the guitar's own open strings.
function bassLine(bar,spans,models){
  const line=[],attacks=new Set();
  for(const n of bar.notes){
    if(n.guitar&&n.chord&&n.attack&&n.kind!=='主音')attacks.add(n.start);
    if(n.kind!=='贝斯'||n.chord)continue;
    const last=line.at(-1);
    if(last&&last.pc===n.pc&&last.end===n.start){
      last.end=n.end;
      last.pitch=Math.max(last.pitch,n.pitch);
    }
    else line.push({...n});
  }
  const held=heldTriad(bar,spans,line,models);
  if(held)return held;
  const result=[];
  for(const span of spans){
    const cuts=[span.start];
    for(const n of line){
      if(n.start<=span.start||n.start>=span.end)continue;
      if(n.end-n.start>=bar.pulse&&n.start%bar.pulse===0&&attacks.has(n.start)&&
         n.start!==cuts.at(-1))cuts.push(n.start);
    }
    cuts.push(span.end);
    for(let j=0;j<cuts.length-1;j++){
      const start=cuts[j],end=cuts[j+1];
      const bass=line.find(n=>n.start<=start&&n.end>=end&&n.end-n.start>=bar.pulse);
      const name=(bass&&overBass(bar,start,end,bass,models))??span.name;
      const prev=result.at(-1);
      if(prev?.end===start&&prev.name===name)prev.end=end;
      else result.push({start,end,name});
    }
  }
  return result;
}

function overBass(bar,start,end,bass,models){
  let upper=0,hasGuitar=false;
  for(const n of bar.notes){
    if(n.start>=end)break;
    if(n.end<=start||n.kind==='主音'||n.upper)continue;
    if(n.kind==='贝斯'){
      if(n.pc!==bass.pc)return;
      continue;
    }
    if(!n.chord)continue;
    if(n.pitch<=bass.pitch)return;
    upper|=n.voicing;
    if(n.guitar&&n.start<=start)hasGuitar=true;
  }
  if(!hasGuitar||end-start<bar.pulse)return;
  const chord=triad(upper,models);
  if(!chord)return;
  const name=bar.names[chord.root]+chord.quality;
  if(chord.root===bass.pc)return name;
  if(!chord.pcs.includes(bass.pc))return name+'/'+bar.names[bass.pc];
}

// Recognize an independently voiced major/minor triad, including inversions.
function triad(mask,models){
  for(let root=0;root<12;root++){
    if(!(mask&(1<<root)))continue;
    for(const quality of ['','m']){
      const chord=models[root].get(quality);
      if(chord.mask===mask)return chord;
    }
  }
}

// A strummed triad can turn into an inversion over the same bass and
// return before the next beat. Recover only the actual duration of that
// voicing. Ignore melody, competing instruments and unsupported gaps.
function pedalChanges(bar,spans,models){
  const out=[];
  for(const span of spans){
    const root=bar.names.indexOf(span.name.match(/^[A-G][b#]?/)[0]);
    let cursor=span.start;
    for(const n of bar.notes){
      if(n.start>=span.end)break;
      if(n.start<=span.start||n.start<cursor||n.end>span.end||!n.attack||!n.chord||
        !n.guitar||n.upper||n.kind==='主音'||n.pc!==root||n.end-n.start<bar.pulse/4)continue;
      const chord=triad(n.voicing,models);
      if(!chord||chord.root===root)continue;
      if(bar.notes.some(x=>x.start<n.end&&x.end>n.start&&x.kind!=='主音'&&
        (x.pitch<n.pitch||x.voicing!==n.voicing)))continue;
      if(cursor<n.start)out.push({...span,start:cursor,end:n.start});
      const name=bar.names[chord.root]+chord.quality+'/'+bar.names[n.pc];
      if(out.at(-1)?.name===name&&out.at(-1).end===n.start)out.at(-1).end=n.end;
      else out.push({start:n.start,end:n.end,name});
      cursor=n.end;
    }
    if(cursor<span.end)out.push({...span,start:cursor});
  }
  return out;
}
