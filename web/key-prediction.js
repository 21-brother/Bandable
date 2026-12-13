import {frames} from './augnet.js';

// LocalKey38 vocabulary, in training order. Merge enharmonic spellings
// after softmax into C..B major (0..11) and C..B minor (12..23).
const labels='A Ab B Bb Bbb C C# Cb D D# Db E Eb F F# Fb G G# Gb a a# ab b b# bb c c# d d# db e e# eb f f# g g# gb';
const classes=labels.split(' ').map(label=>{
  const root=label[0].toUpperCase();
  const pitch={C:0,D:2,E:4,F:5,G:7,A:9,B:11}[root];
  const alter=label[1]==='#'?1:1-label.length;
  return (pitch+alter+12)%12+(label[0]===root?0:12);
});

function unpack(x,width,mask,i) {
  for (let k=0;k<width;k++) x[i*width+k]=(mask>>k)&1;
}
function counter(n) { return n===0 ? 1 : Math.min(n,63)<<1; }

export function windows({bars,chroma,bass,attacks}) {
  const rhythm=new Int32Array(chroma.length);
  let bar=0,onset=0;
  for (let i=0;i<chroma.length;i++) {
    if (i===bars[bar+1]) bar++;
    if (attacks[i]) onset=i;
    rhythm[i]=counter(i-bars[bar])|(counter(i-onset)<<7);
  }
  return start=>{
    const inputs=[19,19,14].map(w=>new Float32Array(w*frames).fill(-1));
    for (let t=0;t<frames && start+t<chroma.length;t++) {
      unpack(inputs[0],19,bass[start+t],t);
      unpack(inputs[1],19,chroma[start+t],t);
      unpack(inputs[2],14,rhythm[start+t],t);
    }
    return inputs;
  };
}

export function predictKeys(network,features) {
  const {bars,chroma}=features, encode=windows(features);
  const result=bars.slice(1).map(()=>new Float32Array(24));
  // Let both GRU directions see context across window boundaries.
  const overlap=64;
  let bar=0;
  for (let start=0;start<chroma.length;start+=frames-2*overlap) {
    const logits=network(encode(start));
    const last=start+frames>=chroma.length;
    const limit=last ? chroma.length-start : frames-overlap;
    for (let t=start?overlap:0;t<limit;t++) {
      const i=start+t;
      if (i===bars[bar+1]) bar++;
      if (!chroma[i]) continue;
      const row=logits.subarray(t*38,t*38+38);
      const max=Math.max(...row);
      let sum=0;
      for (let j=0;j<38;j++) sum+=row[j]=Math.exp(row[j]-max);
      if (!Number.isFinite(sum)) throw new Error('Invalid local key distribution');
      // Single-line riffs omit most harmonic context. Downweight such
      // frames before pooling (silence contributes nothing).
      const pitches=chroma[i]>>>7;
      const polyphonic=(pitches & (pitches-1))!==0;
      const scale=(polyphonic?1:.2)/(sum*(bars[bar+1]-bars[bar]));
      for (let j=0;j<38;j++) result[bar][classes[j]]+=row[j]*scale;
    }
    if (last) break;
  }
  return result;
}
