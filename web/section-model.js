import model from './section-weights.js';
import {sectionFeatures} from './section-cues.js';

// Weights are signed int8 per output neuron. Only hidden layers use ReLU.
function unpack({weights,scale,bias}){
  const raw=atob(weights);
  const matrix=Float32Array.from(raw,(c,i)=>(c.charCodeAt(0)<<24>>24)*scale[Math.floor(i*bias.length/raw.length)]);
  return (x,y,last)=>{
    for(let i=0,k=0;i<y.length;i++){
      let value=bias[i];
      for(let j=0;j<x.length;j++)value+=x[j]*matrix[k++];
      y[i]=last?value:Math.max(0,value);
    }
  };
}
const layers=model.layers.map(unpack);
export function predict(bars,melody){
  const scratch=model.layers.map(l=>new Float32Array(l.bias.length));
  return sectionFeatures(bars,melody).map(input=>{
    for(const [i,layer] of layers.entries()){
      layer(input,scratch[i],i===layers.length-1);
      input=scratch[i];
    }
    const logits=Array.from(input.slice(1));
    const peak=Math.max(...logits),weights=logits.map(x=>Math.exp(x-peak));
    const sum=weights.reduce((a,b)=>a+b,0);
    return {p:1/(1+Math.exp(-input[0])),scores:weights.map(x=>x/sum)};
  });
}
export const kinds=model.labels;
