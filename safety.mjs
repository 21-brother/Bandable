import {validateGtp,GtpError} from './gtp.mjs';
import {MidiError} from './midi.mjs';
import {midiScore} from './midi-score.mjs';
import {inflateRawSync,crc32} from 'node:zlib';

// A bounded token bucket per purpose and principal. Never use forwarded client
// headers as identities on an origin reachable without a trusted proxy.
export function limiter(clock=Date.now,maxKeys=12000){
  const buckets=new Map();
  let sweep=0;
  return (key,burst,perMinute=burst)=>{
    const now=clock();
    if(now>=sweep){
      for(const [k,b] of buckets)if(b.until<=now)buckets.delete(k);
      sweep=now+30000;
    }
    const b=buckets.get(key);
    const available=b?Math.min(burst,b.left+Math.max(0,now-b.at)*perMinute/60000):burst;
    if(available<1||(!b&&buckets.size>=maxKeys)){
      const retry=Math.max(1,Math.ceil((1-available)*60/perMinute));
      throw Object.assign(Error('操作过于频繁，请稍后再试'),{status:429,retry});
    }
    buckets.set(key,{left:available-1,at:now,until:now+Math.ceil(burst*60000/perMinute)});
  };
}
const requireValid=(condition,message='谱件内容与扩展名不符')=>{
  if(!condition)throw Object.assign(Error(message),{status:400});
};
function xml(bytes,gp=false){
  const text=bytes.toString('utf8').replace(/^\uFEFF/,'').trim();
  requireValid(!/<!ENTITY\b/i.test(text),'不支持自定义 XML 实体');
  const body=text.replace(/<!--[\s\S]*?-->/g,'').trim()
    .replace(/^<\?xml\s[^?]*\?>\s*/i,'').replace(/^<!DOCTYPE\s[^>]*>\s*/i,'');
  if(gp)return /^<GPIF[\s>]/.test(body)&&/<\/GPIF>\s*$/.test(body);
  const tag=body.match(/^<(score-partwise|score-timewise)[\s>]/)?.[1];
  return !!tag&&body.endsWith('</'+tag+'>');
}
function archive(bytes,ext){
  const bad='曲谱压缩包损坏或超出安全限制';
  const ok=c=>requireValid(c,bad);
  const u16=n=>bytes.readUInt16LE(n),u32=n=>bytes.readUInt32LE(n);
  ok(bytes.length>30&&u32(0)===0x04034b50);
  const end=bytes.lastIndexOf(Buffer.from([80,75,5,6]));
  ok(end>=0&&end+22<=bytes.length&&end+22+u16(end+20)===bytes.length);
  const count=u16(end+10);
  let pos=u32(end+16),size=0,found=false;
  const directory=pos,names=new Set(),ranges=[];
  ok(!u32(end+4)&&count===u16(end+8)&&count>0&&count<=512&&pos+u32(end+12)===end);
  for(let i=0;i<count;i++){
    ok(pos+46<=end&&u32(pos)===0x02014b50);
    const flags=u16(pos+8),method=u16(pos+10),packed=u32(pos+20),length=u32(pos+24);
    const n=u16(pos+28),offset=u32(pos+42),name=bytes.toString('utf8',pos+46,pos+46+n);
    ok(n>0&&n<=1024&&!/[\0\\:]/.test(name)&&!name.startsWith('/')&&!name.split('/').includes('..')&&!names.has(name));
    names.add(name);
    ok(!(flags&1)&&(method===0||method===8)&&offset+30<=directory&&u32(offset)===0x04034b50&&u16(offset+8)===method&&u16(offset+6)===flags);
    ok(n===u16(offset+26)&&name===bytes.toString('utf8',offset+30,offset+30+n));
    if(!(flags&8))ok(u32(offset+18)===packed&&u32(offset+22)===length);
    const start=offset+30+n+u16(offset+28);
    size+=length;
    ok(start+packed<=directory&&size<=32*1024*1024&&length<=Math.max(1024*1024,packed*200));
    ranges.push([offset,start+packed]);
    const input=bytes.subarray(start,start+packed);
    const data=method===0?input:inflateRawSync(input,{maxOutputLength:Math.max(1,length)});
    ok(data.length===length&&crc32(data)===u32(pos+16));
    if(ext==='gp'&&/^content\/score\.gpif$/i.test(name))found=xml(data,true);
    if(ext==='mxl'&&/\.(musicxml|xml)$/i.test(name)&&!/^META-INF\//i.test(name)&&xml(data))found=true;
    pos+=46+n+u16(pos+30)+u16(pos+32);
  }
  ranges.sort((a,b)=>a[0]-b[0]);
  ok(pos===end&&ranges.every(([start],i)=>!i||start>=ranges[i-1][1]));
  requireValid(found,'压缩包未包含对应格式的乐谱');
}
export function validateScore(raw,ext){
  requireValid(raw.length>0&&raw.length<=12*1024*1024,'单份曲谱最大 12 MiB');
  if(ext==='mid'||ext==='midi'){
    try{return midiScore(raw);}catch(e){requireValid(false,e instanceof MidiError?e.message:'MIDI 校验失败');}
  }
  if(ext==='gtp'){
    try{return validateGtp(raw);}catch(e){requireValid(false,e instanceof GtpError?e.message:'GTP 校验失败');}
  }
  if(ext==='gp'||ext==='mxl'){
    try{return archive(raw,ext);}catch(e){if(e.status)throw e;requireValid(false,'压缩包校验失败');}
  }
  const prefix=raw.subarray(0,40).toString('ascii');
  const ok=ext==='pdf'?/^%PDF-\d\.\d/.test(prefix)&&raw.subarray(-2048).includes('%%EOF')
    :['gp3','gp4','gp5'].includes(ext)?raw.length>32&&prefix.slice(1).startsWith('FICHIER GUITAR PRO v'+ext.at(-1))
    :ext==='gpx'?raw.length>8&&/^BCF[ZS]/.test(prefix)&&(prefix.startsWith('BCFS')||raw.readUInt32LE(4)<=32*1024*1024)
    :['xml','musicxml'].includes(ext)&&xml(raw);
  requireValid(ok);
}
export function validateAudio(bytes){
  requireValid(bytes.length>=16&&(bytes.readUInt32BE(0)===0x1a45dfa3||bytes.toString('ascii',0,4)==='OggS'||bytes.toString('ascii',4,8)==='ftyp'),'请上传 WebM、Ogg 或 MP4 录音');
}
