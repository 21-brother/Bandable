// Fixed-size mono frames. The context is explicitly 48 kHz on both ends.
// This module runs on the audio render thread. No sample data is persisted.
const frames=128, bytes=4+frames*2, duration=1000*frames/48000;
class Capture extends AudioWorkletProcessor {
  seq=0;
  at=0;
  packet=new ArrayBuffer(bytes);
  samples=new Int16Array(this.packet,4);
  process(inputs) {
    const input=inputs[0]?.[0];
    if(!input) return true;
    for(let i=0;i<input.length;i++) {
      this.samples[this.at++]=Math.max(-32768,Math.min(32767,Math.round(input[i]*32768)));
      if(this.at===frames) {
        new DataView(this.packet).setUint32(0,this.seq++,true);
        this.port.postMessage(this.packet);
        this.at=0;
      }
    }
    return true;
  }
}

class Playout extends AudioWorkletProcessor {
  constructor() {
    super();
    this.queue=new Map();
    this.target=4;
    this.reset();
    this.wait=this.played=this.total=this.missed=this.rendered=0;
    this.port.onmessage=({data})=>{
      if(Number.isFinite(data?.target)) {
        // Preserve queued samples. Grow on underrun and trim excess depth gradually.
        this.target=Math.min(24,Math.max(4,Math.ceil(data.target/duration)));
        this.adaptive=true;
        return;
      }
      if(typeof data==='number') {
        this.adaptive=false;
        this.target=Math.min(24,Math.max(4,Math.ceil(data/duration)));
        this.reset();
        return;
      }
      if(!(data instanceof ArrayBuffer) || data.byteLength!==bytes) return;
      const seq=new DataView(data).getUint32(0,true);
      if(this.next===null) this.next=seq;
      if(seq<this.next) return;
      if(seq-this.next>this.target+12) {
        // Do not play an increasingly old backlog after a scheduling stall.
        const skipped=seq-this.target+1-this.next;
        this.missed+=skipped;
        this.total+=skipped;
        this.next=seq-this.target+1;
        for(const key of this.queue.keys()) if(key<this.next) this.queue.delete(key);
      }
      this.queue.set(seq,{samples:new Int16Array(data,4),arrival:currentFrame});
      this.latest=Math.max(this.latest,seq);
    };
  }
  reset() {
    this.queue.clear();
    this.next=null;
    this.latest=-1;
    this.running=false;
    this.at=frames;
    this.last=0;
    this.gaps=0;
    this.minDepth=Infinity;
    this.observed=0;
  }
  block(frame) {
    if(!this.running && this.next!==null && this.latest-this.next+1>=this.target) this.running=true;
    this.samples=null;
    this.at=0;
    if(!this.running) return;
    // A bursty sender or a slower input clock can briefly empty the queue.
    // Hold the read position for a late burst, but skip real sequence holes.
    let depth=this.latest-this.next;
    this.minDepth=Math.min(this.minDepth,depth);
    if(++this.observed>=750) {
      if(this.minDepth>Math.max(1,this.target-4)) {
        this.queue.delete(this.next++);
        depth--;
      }
      this.minDepth=Infinity;
      this.observed=0;
    }
    this.total++;
    const packet=this.queue.get(this.next);
    this.samples=packet?.samples;
    if(packet) {
      this.wait+=Math.max(0,frame-packet.arrival)*1000/48000;
      this.played++;
    }
    if(depth>=0) this.queue.delete(this.next++);
    if(this.samples) this.gaps=0;
    else {
      this.missed++;
      if(this.adaptive && depth<0) this.running=false;
      if(++this.gaps>this.target+2) {this.reset();this.at=0;}
    }
  }
  process(inputs,outputs) {
    const out=outputs[0][0];
    for(let i=0;i<out.length;i++) {
      if(this.at===frames) this.block(currentFrame+i);
      // Fade gaps quickly rather than retransmitting late packets.
      this.last=this.samples?this.samples[this.at]/32768:this.last*.94;
      out[i]=this.last;
      this.at++;
    }
    this.rendered+=out.length;
    if(this.rendered>=24000) {
      this.port.postMessage({buffer:this.played?this.wait/this.played:null,loss:this.total?this.missed/this.total:null});
      this.wait=this.played=this.total=this.missed=this.rendered=0;
    }
    return true;
  }
}
registerProcessor('riff-capture',Capture);
registerProcessor('riff-playout',Playout);
