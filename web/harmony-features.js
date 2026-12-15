// All channels use concert pitches. No chord labels, filenames or song IDs.
// The classifier reads each 12-bin row relative to a possible root.
export const qualities=['','m','5','7','m7','maj7','sus2','sus4','add9','dim','aug','6','m6','dim7','m7b5','9','m9','maj9','7sus4','madd9','7b9','7#9','7b5','7#5','mMaj7'];
const quarter=960;
export const channels=46;
export const dimensions=12*channels+12;
const bit=p=>1<<(p%12);
function normalize(vec,offset){
  let peak=0;
  for(let p=offset;p<offset+12;p++)peak=Math.max(peak,vec[p]);
  if(peak)for(let p=offset;p<offset+12;p++)vec[p]/=peak;
}

export function context(bars){
  const song=new Float32Array(12),style=new Float32Array(12),lows=new Float32Array(12);
  let onsets=0,inversions=0;
  for(const bar of bars){
    bar.chroma=new Float32Array(12);
    let prev=-1;
    for(const n of bar.notes){
      if(n.start!==prev){
        prev=n.start;onsets++;
        lows[n.pc]+=n.end-n.start;
        if(n.chord && !(n.voicing&bit(n.pc+7)))inversions++;
      }
      const w=n.weight*(n.end-n.start);
      bar.chroma[n.pc]+=w;
      song[n.pc]+=w;
      if(n.chord){
        style[0]+=w;
        if(n.voicing===(bit(n.pc)|bit(n.pc+7)))style[1]+=w;
        if((n.voicing&bit(n.pc+7)) && (n.voicing&(bit(n.pc+3)|bit(n.pc+4))))style[2]+=w;
        if((n.voicing&bit(n.pc+7)) && (n.voicing&(bit(n.pc+10)|bit(n.pc+11))))style[3]+=w;
      }
      if(n.kind==='贝斯')style[4]+=w;
      if(n.electric)style[8]+=w;
      if(n.kind==='主音'||n.upper)style[9]+=w;
    }
  }
  const total=song.reduce((a,b)=>a+b,0)||1;
  for(let i=1;i<=3;i++)style[i]/=style[0]||1;
  style[0]/=total;style[4]/=total;
  style[8]/=total;style[9]/=total;
  style[10]=inversions/(onsets||1);
  normalize(song,0);normalize(lows,0);
  return {bars,song,style,lows};
}

// Channel order is part of the weight format. 0–3 encode the current attack
// and voicing, 4–8 the first pulse by role, 9–14 longer and previous windows,
// 15–17 the lowest notes, 18–19 local and global key context, 20–23 register,
// previous onset, fifths and global bass. 24–29 separate the upper voices,
// 30–37 the adjacent beats, 38–42 the bass contour, 43–45 wider context
// and tonic. The last 12 scalars are not rotated.
export function describe(ctx,i,start){
  const {bars,song,style}=ctx,bar=bars[i];
  const v=new Float32Array(dimensions);
  const period=Math.min(quarter,bar.pulse);
  let low=Infinity,lowestChord=Infinity,lowestBass=Infinity;
  let previous=-1,count=0;
  let change=Infinity;
  for(const n of bar.notes){
    if(n.end<=start){
      if(n.end>start-period)v[14*12+n.pc]+=n.weight*(n.end-Math.max(n.start,start-period));
      if(n.start>previous){previous=n.start;v.fill(0,21*12,22*12);v[21*12+n.pc]=1;}
      continue;
    }
    if(n.start>=start+4*period)break;
    const t=Math.max(0,n.start-start)/period;
    const end=(n.end-start)/period;
    const span=Math.min(1,end-t);
    const pc=n.pc,bass=n.kind==='贝斯';
    if(t>0 && n.attack && n.chord && !n.upper)change=Math.min(change,t);
    if(t===0){
      if(n.pitch<low)low=n.pitch;
      if(n.chord&&n.pitch<lowestChord)lowestChord=n.pitch;
      if(bass&&n.pitch<lowestBass)lowestBass=n.pitch;
      if(n.attack){v[pc]=1;count++;}
      v[12+pc]+=span;
      if(n.chord)v[24+pc]+=span;
      if(!n.upper&&n.kind!=='主音')v[36+pc]+=span;
    }
    if(t<1){
      const w=Math.min(1,end)-t;
      v[4*12+pc]+=w*n.weight;
      if(bass)v[5*12+pc]+=w;
      if(n.chord)v[6*12+pc]+=w;
      if(n.kind==='主音'||n.upper)v[7*12+pc]+=w;
      if(t<change)v[8*12+pc]+=span;
      v[20*12+pc]=Math.max(v[20*12+pc],Math.max(0,1-n.pitch/100));
      if(n.chord&&(n.voicing&bit(pc+7)))v[22*12+pc]+=w;
    }
    if(t<2)v[9*12+pc]+=n.weight*(Math.min(2,end)-t);
    if(t<change)v[10*12+pc]+=span*n.weight;
    v[11*12+pc]+=n.weight*(Math.min(4,end)-t);
    if(bass)v[12*12+pc]+=span;
    if(n.chord)v[13*12+pc]+=span;
  }
  for(const [j,pitch] of [low,lowestChord,lowestBass].entries())if(Number.isFinite(pitch))v[(15+j)*12+pitch%12]=1;
  for(let b=Math.max(0,i-4);b<Math.min(i+5,bars.length);b++){
    for(let p=0;p<12;p++)v[18*12+p]+=bars[b].chroma[p];
  }
  v.set(song,19*12);
  v.set(ctx.lows,23*12);
  normalize(v,22*12);
  for(let j=1;j<19;j++)normalize(v,j*12);
  neighborhood(v,bars,i,start,period,low);
  const tail=channels*12;
  v.set(style,tail);
  v[tail+5]=start===0?1:0;
  v[tail+6]=start%bar.pulse===0?1:0;
  v[tail+7]=Math.min(1,change/2);
  v[tail+11]=Math.min(count/6,1);
  return v;
}

// Compare upper voices independently of the bottom line. Window positions
// are measured in beats and wrap across bars, not across score boundaries.
function neighborhood(v,bars,i,start,pulse,initial){
  const end=start+pulse;
  const bar=bars[i];
  let first=i,at=0;
  while(first>0&&at>start-4*pulse)at-=bars[--first].duration;
  const bottom=[Infinity,Infinity,Infinity,Infinity,Infinity];
  for(let j=first;j<bars.length&&at<end+4*pulse;j++){
    for(const n of bars[j].notes){
      const a=(at+n.start-start)/pulse,b=(at+n.end-start)/pulse;
      if(b<=-4)continue;
      if(a>=5)break;
      const pc=n.pc;
      const w=(n.kind==='主音'||n.upper) ? .18 : n.weight;
      const accompaniment=n.kind!=='贝斯'&&n.kind!=='主音'&&!n.upper;
      if(a<1&&b>0){
        const duration=Math.min(1,b)-Math.max(0,a);
        if(n.pitch>initial){
          v[24*12+pc]+=duration*w;
          if(a<=0)v[25*12+pc]+=w;
        }
        if(accompaniment)v[26*12+pc]+=duration;
        if(a<=0&&n.kind!=='贝斯'&&n.chord)v[27*12+pc]+=w;
        if(n.pitch===initial)v[28*12+pc]+=duration;
        if(a<=0&&n.pitch>initial&&n.pitch-initial<=12)v[29*12+pc]+=w;
      }
      // Neighboring one-beat and wider windows capture passing bass,
      // common tones and repeated rhythmic patterns without chord labels.
      for(let k=Math.max(-2,Math.floor(a));k<=Math.min(2,Math.ceil(b)-1);k++){
        const d=Math.min(k+1,b)-Math.max(k,a);
        if(n.pitch<bottom[k+2])bottom[k+2]=n.pitch;
        if(k===0)continue;
        const pos=k<0?k+2:k+1;
        v[(30+pos)*12+pc]+=d*w;
        if(accompaniment)v[(34+pos)*12+pc]+=d;
      }
      if(a<0)v[43*12+pc]+=w*(Math.min(0,b)-Math.max(-4,a));
      if(b>1)v[44*12+pc]+=w*(Math.min(5,b)-Math.max(1,a));
    }
    at+=bars[j].duration;
  }
  for(let k=0;k<5;k++)if(Number.isFinite(bottom[k]))v[(38+k)*12+bottom[k]%12]=1;
  for(let k=24;k<45;k++)normalize(v,k*12);
  v[45*12+bar.tonic]=1;
}
