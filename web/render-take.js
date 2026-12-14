import {exportWithTones} from './tones.js';
const rate=44100;
export function waveHeader(size){
  const bytes=new Uint8Array(44),view=new DataView(bytes.buffer);
  const tag=(i,x)=>bytes.set(new TextEncoder().encode(x),i);
  tag(0,'RIFF');view.setUint32(4,36+size,true);tag(8,'WAVEfmt ');
  view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,2,true);
  view.setUint32(24,rate,true);view.setUint32(28,rate*4,true);
  view.setUint16(32,4,true);view.setUint16(34,16,true);
  tag(36,'data');view.setUint32(40,size,true);
  return bytes;
}
export function volume(track,mix,levels){
  return mix[track]==='mute'||(mix.includes('solo')&&mix[track]!=='solo')?0:levels[track]/100;
}
// Choose audio sample by sample. A punch-in replaces the matching part only
// for its actual duration. The rest of that instrument remains audible.
export function replacePart(samples,backing,start,stem){
  for(let frame=0;frame<samples.length/2;frame++){
    const pos=start+frame-stem.at;
    const i=frame*2;
    if(pos>=0&&pos<stem.left.length){
      samples[i]+=stem.left[pos]*stem.gain;
      samples[i+1]+=stem.right[pos]*stem.gain;
    }else if(backing){
      samples[i]+=backing[i];
      samples[i+1]+=backing[i+1];
    }
  }
}
export function combine(samples){
  const block=new Int16Array(samples.length);
  for(let i=0;i<samples.length;i++)block[i]=Math.round(Math.min(1,Math.max(-1,samples[i]*.8))*32767);
  return block;
}
// alphaTab 1.9 builds the MIDI synchronously before initializing its export worker.
// Scale tempo events only for that pass. Do not pitch-shift the recorded audio.
export function startExport(api,options,speed,tones){
  const tempi=new Map();
  try{
    if(speed!==1)for(const bar of api.score.masterBars)for(const event of bar.tempoAutomations){
      if(tempi.has(event))continue;
      tempi.set(event,event.value);event.value*=speed;
    }
    return exportWithTones(api.score,tones,()=>api.exportAudio(options));
  }finally{for(const [e,v] of tempi)e.value=v;}
}
export async function renderTake(api,band,c,blob,progress,others=[]){
  const speed=api.playbackSpeed;
  const score=api.score,tones=band.tones?.slice();
  if(c.shift!==band.shift||Math.abs(c.speed-speed)>.001)throw Error('请先恢复到录制时的调性和速度');
  const levels=score.tracks.map(t=>volume(t.index,band.mix,band.volumes));
  if(!levels[c.track])throw Error('录音轨道当前静音，请先检查 M / S 和音量');
  const context=new OfflineAudioContext(2,1,rate);
  const stems=new Map();
  for(const clip of [c,...others]){
    if(clip!==c&&(!clip.enabled||clip.shift!==c.shift||clip.speed!==c.speed))continue;
    if(stems.has(clip.track)||!levels[clip.track])continue;
    progress(0);
    const file=clip===c?blob:clip.blob;
    const b=clip.buffer?.sampleRate===rate?clip.buffer:await context.decodeAudioData(await file.arrayBuffer());
    stems.set(clip.track,{at:Math.round(clip.at*rate/1000),left:b.getChannelData(0),
      right:b.getChannelData(b.numberOfChannels>1?1:0),gain:levels[clip.track]});
  }
  if(score!==api.score||c.shift!==band.shift||Math.abs(speed-api.playbackSpeed)>.001)throw Error('编排已更新，请重新渲染');
  const exporters=[],parts=[];
  async function bus(enabled){
    const options=new alphaTab.synth.AudioExportOptions();
    options.sampleRate=rate;
    levels.forEach((gain,index)=>options.trackVolume.set(index,enabled(index)?gain:0));
    const exporter=await startExport(api,options,speed,tones);
    exporters.push(exporter);
    return exporter;
  }
  let frames=0;
  try{
    const backing=await bus(i=>!stems.has(i));
    for(const [track,stem] of stems){
      progress(0);
      stem.bus=await bus(i=>i===track);
    }
    while(true){
      const chunk=await backing.render(2000);
      if(!chunk)break;
      if(chunk.endTime>1800000||frames>rate*1800)throw Error('整曲超过 30 分钟，请保存原声');
      for(const stem of stems.values()){
        const lane=await stem.bus.render(2000);
        if(lane?.samples.length!==chunk.samples.length)throw Error('伴奏长度不一致，请重新渲染');
        replacePart(chunk.samples,lane.samples,frames,stem);
      }
      parts.push(combine(chunk.samples));
      frames+=chunk.samples.length/2;
      progress(Math.min(99,Math.round(frames/rate*100000/Math.max(1,chunk.endTime))));
    }
  }finally{for(const exporter of exporters)exporter[Symbol.dispose]?.();}
  if(!frames)throw Error('伴奏渲染失败，请重新打开曲谱');
  return new Blob([waveHeader(frames*4),...parts],{type:'audio/wav'});
}
