// AugmentedNet local key inference for the layout in tools/export-augnet.py.
// All buffers use frame-major ordering. Run only in a worker.
export const frames=640;
const sigmoid=x=>1/(1+Math.exp(-x));

function dot(x,start,w,offset,n) {
  let y=0;
  for (let j=0;j<n;j++) y+=x[start+j]*w[offset+j];
  return y;
}

export function localKeyNetwork(buffer) {
  const weights=new Float32Array(buffer);
  let cursor=0;
  function read(length) {
    cursor+=length;
    return weights.subarray(cursor-length,cursor);
  }

  // Keras Conv1D with SAME padding. For an even kernel the extra zero is on
  // the right. Each convolution appends its new channels to its input.
  function layer(width,outputs,kernel=1,skip=false,linear=false) {
    const length=kernel*width, w=read(length*outputs), bias=read(outputs);
    const stride=outputs+(skip?width:0);
    return x=>{
      const padded=kernel===1 ? x : new Float32Array((frames+kernel-1)*width);
      if (kernel!==1) padded.set(x,Math.floor((kernel-1)/2)*width);
      const y=new Float32Array(frames*stride);
      for (let i=0;i<frames;i++) {
        let pos=i*stride;
        if (skip) {
          for (let j=0;j<width;j++) y[pos++]=x[i*width+j];
        }
        for (let j=0;j<outputs;j++) {
          const v=dot(padded,i*width,w,j*length,length)+bias[j];
          y[pos++]=linear?v:Math.max(0,v);
        }
      }
      return y;
    };
  }
  function recurrent(width) {
    // Two reset-after GRUs, 30 units per direction, Keras z/r/h order.
    const directions=[0,1].map(()=>({
      w:read(90*width),r:read(90*30),b:read(180)
    }));
    const scale=read(60),offset=read(60);
    return x=>{
      const y=new Float32Array(frames*60);
      for (const [dir,{w,r,b}] of directions.entries()) {
        const h=new Float32Array(30),z=new Float32Array(90),u=new Float32Array(90);
        for (let t=0;t<frames;t++) {
          const i=dir?frames-1-t:t;
          for (let j=0;j<90;j++) {
            z[j]=dot(x,i*width,w,j*width,width)+b[j];
            u[j]=dot(h,0,r,j*30,30)+b[90+j];
          }
          for (let j=0;j<30;j++) {
            const keep=sigmoid(z[j]+u[j]),reset=sigmoid(z[j+30]+u[j+30]);
            const candidate=Math.tanh(z[j+60]+reset*u[j+60]);
            h[j]=keep*h[j]+(1-keep)*candidate;
            const k=dir*30+j;
            y[i*60+k]=h[j]*scale[k]+offset[k];
          }
        }
      }
      return y;
    };
  }
  const branches=[19,19,14].map(width=>{
    const layers=[32,16,8,4,2,1].map((out,i)=>{
      const fn=layer(width,out,2**i,true);
      width+=out;
      return fn;
    });
    return {layers,width};
  });
  const tail=[layer(241,64),layer(64,32),recurrent(32),recurrent(60),layer(60,38,1,false,true)];
  if (cursor!==weights.length) throw new Error('Unexpected AugmentedNet weight size');
  return inputs=>{
    const joined=new Float32Array(frames*241);
    let col=0;
    for (const [n,{layers,width}] of branches.entries()) {
      const output=layers.reduce((x,fn)=>fn(x),inputs[n]);
      for (let i=0;i<frames;i++) {
        for (let j=0;j<width;j++) joined[i*241+col+j]=output[i*width+j];
      }
      col+=width;
    }
    return tail.reduce((x,fn)=>fn(x),joined);
  };
}
