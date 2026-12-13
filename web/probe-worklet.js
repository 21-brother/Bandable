// Only attached while the local calibration dialog is measuring. Output stays silent.
class TimingProbe extends AudioWorkletProcessor {
  constructor() {
    super();
    this.port.onmessage=()=>{this.finished=true;};
  }
  process(inputs) {
    if(this.finished) return false;
    const channel=inputs[0]?.[0];
    if(channel) this.port.postMessage({frame:currentFrame,samples:channel});
    return true;
  }
}
registerProcessor('timing-probe',TimingProbe);
