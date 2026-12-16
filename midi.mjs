// Standard MIDI File reader. All times stay in the source PPQ until notation.
// Never pass SysEx, text commands or device control messages to the player.
export class MidiError extends Error {}
export function isMidi(bytes){
  return bytes[0]===77&&bytes[1]===84&&bytes[2]===104&&bytes[3]===100;
}
export function checkMidi(ok,reason='MIDI 文件不完整或事件格式有误。'){
  if(!ok)throw new MidiError(reason);
}
// SMF text has no mandatory charset. Keep valid UTF-8, then compare the
// actual bytes, not the filename or the user's system language.
const utf=new TextDecoder('utf-8',{fatal:true});
const sjis=new TextDecoder('shift_jis',{fatal:true});
const gb=new TextDecoder('gb18030');
const latin=new TextDecoder('windows-1252');
const kana=/[\u3041-\u3096\u30a1-\u30fa]/u;
function legacyText(bytes){
  // An isolated accent inside a Latin word can consume the following ASCII
  // letter as part of a double-byte code (e.g. "Violín").
  const letter=c=>c>=65&&c<=90||c>=97&&c<=122;
  if(bytes.some((b,i)=>b>=192&&letter(bytes[i-1])&&letter(bytes[i+1]))&&
     bytes.filter(b=>b>=128).length===1)return latin.decode(bytes);
  const chinese=gb.decode(bytes);
  let japanese;
  try{japanese=sjis.decode(bytes);}catch{return chinese;}
  if(chinese.includes('\ufffd'))return japanese;
  if(kana.test(chinese))return chinese;
  if(kana.test(japanese))return japanese;
  // Common GB Chinese byte pairs often decode as half-width katakana.
  // For kanji-only labels prefer Shift JIS only with strong lead-byte evidence.
  let leads=0,other=0;
  for(let i=0;i<bytes.length;i++){
    const b=bytes[i];
    if(b<128)continue;
    if(b>=0xa1&&b<=0xdf){other++;continue;}
    if(b>=0x81&&b<=0x9f)leads++;else other++;
    i++;
  }
  return leads>other?japanese:chinese;
}
function label(data){
  let value;
  try{value=utf.decode(data);}catch{value=legacyText(data);}
  return value.replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,80);
}

// Some legacy type-0 exports retain fragments of an old track after the
// declared track and its end marker. Never interpret those bytes as music.
function validTrailer(bytes,pos,type){
  const size=bytes.length-pos;
  if(!size)return true;
  if(size===1)return bytes[pos]===10||bytes[pos]===13;
  if(size===2)return bytes[pos]===13&&bytes[pos+1]===10;
  if(type!==0||size>512*1024)return false;
  // Require repeated note messages followed by zero delta and another
  // channel status. A few high bytes alone are not evidence of MIDI.
  if(isMidi(bytes.subarray(pos)))return false;
  let pairs=0;
  const end=Math.min(bytes.length,pos+1024);
  for(let i=pos;i+5<end;i++){
    if(bytes[i]>=128&&bytes[i]<160&&bytes[i+1]<128&&bytes[i+2]<128&&
      bytes[i+3]===0&&bytes[i+4]>=128&&bytes[i+4]<240&&bytes[i+5]<128){
      if(++pairs>=6)return true;
      i+=3;
    }
  }
  return false;
}
export function readMidi(bytes){
  checkMidi(bytes.length<=12*1024*1024,'单份 MIDI 最大 12 MiB。');
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  let pos=0,end=bytes.length,events=0;
  function take(size){
    const at=pos;pos+=size;checkMidi(pos<=end);return at;
  }
  function u8(){return bytes[take(1)];}
  function u16(){return view.getUint16(take(2));}
  function u32(){return view.getUint32(take(4));}
  function data(){const value=u8();checkMidi(value<128);return value;}
  function variable(){
    let value=0;
    for(let i=0;i<4;i++){
      const b=u8();value=value*128+(b&127);
      if(b<128)return value;
    }
    throw new MidiError('MIDI 事件长度异常。');
  }
  checkMidi(isMidi(bytes),'请选择标准 MIDI 文件（.mid 或 .midi）。');
  take(4);
  const header=u32();
  checkMidi(header>=6);
  const type=u16(),count=u16(),ppq=u16();
  checkMidi(type<=1,'仅支持标准 MIDI 0、1 型，请将独立序列另存为多轨 MIDI。');
  checkMidi(count>0&&count<=256&&(type===1||count===1));
  checkMidi(ppq>0&&ppq<32768,'请将 MIDI 时间基准改为每拍脉冲数（PPQ）后再打开。');
  take(header-6);
  const tracks=[],parts=new Map(),tempos=new Map([[0,120]]),meters=new Map([[0,[4,4]]]);
  const keys=new Map(),markers=new Map();
  for(let i=0;i<count;i++){
    checkMidi(u32()===0x4d54726b);
    const length=u32();
    checkMidi(length<=bytes.length-pos);
    end=pos+length;
    const info={name:'',instrument:''};
    tracks.push(info);
    const program=new Uint8Array(16),active=new Map();
    let tick=0,running=0,finished=false;
    // Simultaneous unisons can have separate note-offs (e.g. two strings).
    // A later re-strike still closes any lingering attack on that key.
    function release(key,all=false){
      const held=active.get(key);
      if(!held)return;
      do{
        const n=held.notes[held.cursor++];
        n.end=Math.max(n.start+1,tick);
      }while(all&&held.cursor<held.notes.length);
      if(held.cursor===held.notes.length)active.delete(key);
    }
    while(pos<end){
      checkMidi(++events<=350000,'MIDI 事件过多，请按段落拆分后再打开。');
      tick+=variable();
      checkMidi(tick<=ppq*32768,'MIDI 时长超出可读范围。');
      let status=u8();
      if(status<128){checkMidi(running!==0);status=running;pos--;}
      // Some writers continue the preceding channel message across a marker.
      // SysEx and track boundaries still cancel running status.
      if(status!==255)running=status<240?status:0;
      if(status===255){
        const kind=u8(),size=variable(),p=take(size);
        if(kind===47){checkMidi(!size&&pos===end);finished=true;break;}
        if(kind===81){
          checkMidi(size===3);
          const us=bytes[p]*65536+view.getUint16(p+1);
          checkMidi(us>0);
          tempos.set(tick,Math.max(1,Math.min(1000,Math.round(60000000/us))));
        }else if(kind===88){
          checkMidi(size===4&&bytes[p]>=1&&bytes[p]<=32&&bytes[p+1]<=5,'MIDI 拍号无效或暂不支持。');
          meters.set(tick,[bytes[p],2**bytes[p+1]]);
        }else if(kind===89){
          if(size===0)continue; // No key specified; preserve the last valid key.
          checkMidi(size===2);
          const fifths=view.getInt8(p);
          if(Math.abs(fifths)<=7&&bytes[p+1]<=1)keys.set(tick,[fifths,bytes[p+1]]);
        }else if(kind===3||kind===4||kind===6){
          const name=label(bytes.subarray(p,p+Math.min(size,256)));
          if(kind===3)info.name||=name;
          else if(kind===4)info.instrument=name;
          else if(name&&markers.size<4096)markers.set(tick,name);
        }
        checkMidi(tempos.size+meters.size+keys.size<=16000,'MIDI 速度或拍号变化过多。');
        continue;
      }
      if(status===240||status===247){take(variable());continue;}
      checkMidi(status<240);
      const op=status>>4,ch=status&15;
      // Ignore out-of-range controller/patch values at their fixed width.
      // Never mask off high bits on notes or guess the next byte boundary.
      const a=op===11||op===12?u8():data();
      const b=op===12||op===13?0:op===11?u8():data();
      if(a>=128||b>=128)continue;
      const key=ch*128+a;
      if(op===12)program[ch]=a;
      if(op===11&&(a===120||a===123)){
        for(const k of active.keys())if((k>>7)===ch)release(k,true);
      }
      if(op!==8&&op!==9)continue;
      const held=active.get(key);
      if(op===8||!b){
        // Two staves can emit a new attack before the previous note-off
        // at the same tick. That release belongs to the older voice.
        if(held?.start===tick&&held.priorOffs>0)held.priorOffs--;
        else release(key);
        continue;
      }
      let priorOffs=0;
      if(held&&held.start!==tick){
        priorOffs=held.notes.length-held.cursor;
        release(key,true);
      }
      const id=i+'-'+ch;
      if(!parts.has(id)){
        checkMidi(parts.size<32,'MIDI 的有效声部超过 32 轨，请精简后再打开。');
        parts.set(id,{info,channel:ch,program:program[ch],drums:ch===9,notes:[]});
      }
      const note={start:tick,end:0,pitch:a,velocity:b,program:program[ch]};
      parts.get(id).notes.push(note);
      if(!active.has(key))active.set(key,{start:tick,cursor:0,priorOffs,notes:[]});
      active.get(key).notes.push(note);
    }
    checkMidi(finished);
    for(const {notes,cursor} of active.values())for(let j=cursor;j<notes.length;j++){
      const n=notes[j];
      n.end=tick>n.start?tick:n.start+ppq/4;
    }
    end=bytes.length;
  }
  checkMidi(validTrailer(bytes,pos,type));
  checkMidi(parts.size>0,'MIDI 中没有可演奏的音符。');
  const name=tracks[0].name;
  const title=/^(?:untitled|(?:track|channel|音轨)\s*\d*)$/i.test(name)?'':name;
  return {ppq,parts:[...parts.values()],tempos,meters,keys,markers,title};
}
