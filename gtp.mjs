import {isMidi} from './midi.mjs';
import {midiScore} from './midi-score.mjs';

// Legacy Guitar Pro uses a 30-byte Pascal header. Never replace the original
// bytes: cloud hashes, reviewed editions and downloads refer to those bytes.
export class GtpError extends Error {}
function check(ok,message='GTP 曲谱内容不完整或格式异常，请检查原文件。'){
  if(!ok)throw new GtpError(message);
}
function version(bytes){
  if(bytes.length<31||bytes[0]>30||bytes[1]!==70)return '';
  return String.fromCharCode(...bytes.subarray(1,1+bytes[0]));
}
const old=/^FICHIER GUITARE? PRO v(1(?:\.0[0-4])?|2\.2[01])$/;
const modern=/^FICHIER GUITAR PRO v[345]\.\d{1,2}(?: \w+)?$/;
const unsupported='暂不支持此 GTP 版本，请用 Guitar Pro 或 TuxGuitar 另存为 GP5 后打开。';

export function validateGtp(bytes){
  const header=version(bytes);
  if(modern.test(header)){
    // Validate the first eight length-prefixed metadata fields before passing
    // GP3–5 through to the same importer as their native extensions.
    const data=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    let pos=31;
    for(let i=0;i<8;i++){
      check(pos+4<=bytes.length);
      const n=data.getInt32(pos,true);
      check(n>=0&&n<=1024*1024);
      pos+=4+n;
    }
    check(pos+64*12<=bytes.length);
    return;
  }
  readLegacy(bytes,header);
}

export function loadOriginal(bytes,alpha,ext){
  if(ext==='mid'||ext==='midi'||(!ext&&isMidi(bytes)))return midiScore(bytes,alpha);
  const header=version(bytes);
  if(old.test(header))return readLegacy(bytes,header,alpha);
  if(ext==='gtp')validateGtp(bytes);
  return alpha.importer.ScoreLoader.loadScoreFromBytes(bytes,new alpha.Settings());
}

// GP1.00–1.02 store a single instrument. Later versions allocate eight
// fixed slots. Parse once with or without an alphaTab model (server validation).
function readLegacy(bytes,header,alpha){
  check(bytes.length<=12*1024*1024);
  const match=old.exec(header);
  check(match,unsupported);
  const v=Math.round(Number(match[1])*100),multi=v>=103,gp2=v>=200;
  const data=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  let pos=31,nBeats=0,nNotes=0;
  const take=n=>{const start=pos;pos+=n;check(pos<=bytes.length);return start;};
  const u8=()=>data.getUint8(take(1)),int=()=>data.getInt32(take(4),true);
  const utf=new TextDecoder('utf-8',{fatal:true}),legacy=new TextDecoder('gb18030');
  function string(padded=false){
    const width=padded?u8():0,length=u8(),size=width>1?width-1:length;
    check(length<=size);
    const start=take(size);
    if(!alpha)return '';
    const value=bytes.subarray(start,start+length);
    try{return utf.decode(value);}catch{return legacy.decode(value);}
  }
  const title=string(true),artist=string(true),notice=string(true);
  const tempo=int(),swing=int(),key=multi?int():0;
  check(tempo>0&&tempo<=1000);
  const slots=Array.from({length:multi?8:1},(_,index)=>{
    const n=v>=102?int():6;
    check(n>=0&&n<=7);
    const tuning=Array.from({length:n},()=>int());
    check(tuning.every(pitch=>pitch>=-1&&pitch<=127));
    return {index,tuning,previous:[],active:false};
  });
  const count=int();
  check(count>0&&count<=1000);
  const m=alpha?.model,score=m&&new m.Score();
  if(score)Object.assign(score,{title,artist,notices:notice});
  for(const slot of slots){
    const program=int();
    if(multi)take(4);
    const name=multi?string(true):'';
    if(multi)take(17);
    const capo=multi?int():0;
    if(!m)continue;
    const track=new m.Track(),staff=new m.Staff();
    const i=slot.index;
    track.name=name||'音轨 '+(i+1);
    track.addStaff(staff);
    staff.isPercussion=i===7;
    staff.showTablature=i!==7;
    staff.stringTuning=new m.Tuning('',slot.tuning,false);
    staff.capo=capo>=0&&capo<=36?capo:0;
    Object.assign(track.playbackInfo,{
      program:program>=0&&program<=127?program:25,
      primaryChannel:[0,2,4,6,8,11,13,9][i],
      secondaryChannel:[1,3,5,7,10,12,14,9][i]
    });
    slot.track=track;
    slot.staff=staff;
    score.addTrack(track);
  }
  if(multi)take(10);
  function mix(){
    const f=u8();
    const bpm=f&32?int():0;
    if(f&32)take(1);
    for(const mask of [16,8,4,2])if(f&mask)take(2);
    if(f&1)take(1);
    return bpm>0&&bpm<=1000?bpm:0;
  }
  function bend(){
    take(6);
    const pitch=Math.max(1,Math.round((u8()-208)/4));
    take(1);
    return pitch;
  }
  function readBeat(slot,voice,master){
    check(++nBeats<=60000);
    take(4);
    const duration=data.getInt8(take(1)),f=u8(),fx=gp2?u8():0;
    check(duration>=-2&&duration<=5);
    const change=fx&2?mix():0;
    if(fx&1)take(2);
    if(f&32)take(1);
    const effect=f&4?u8():0;
    const bendAll=effect===3?bend():0;
    let chord='';
    if(f&2){
      chord=string(v<104);
      if(v>=104){
        take(1);
        if(int()<12)take(32);
        if(int()!==0)take(24);
      }
    }
    const text=f&1?string():'';
    const beat=m&&new m.Beat();
    if(m){
      voice.addBeat(beat);
      beat.duration=2**(duration+2);
      if(f&16)beat.dots=1;
      if(f&32){beat.tupletNumerator=3;beat.tupletDenominator=2;}
      if(text||chord)beat.text=[chord,text].filter(Boolean).join(' ');
      if(effect===1||effect===2)beat.vibrato=effect;
      if(effect===4)beat.fade=m.FadeType.FadeIn;
      beat.tap=effect===5;beat.slap=effect===6;beat.pop=effect===7;
      if(change){
        const auto=m.Automation.buildTempoAutomation(false,0,change,2);
        beat.automations.push(auto);
        master.tempoAutomations.push(auto);
      }
    }
    const tied=!!(f&64),notes=[];
    if(tied){
      for(const n of slot.previous)notes.push({string:n.string,fret:n.fret,dyn:n.dyn});
    }else if(!(f&8)){
      const mask=u8(),effects=u8(),grace=gp2?u8():0;
      check(!(mask&192));
      for(let bit=5;bit>=0;bit--){
        if(!(mask&(1<<bit))){if(grace&(1<<bit))take(3);continue;}
        const fret=u8(),dyn=gp2?u8():6;
        const type=effects&(1<<bit)?u8():0;
        const amount=type===5||type===6?bend():bendAll;
        if(grace&(1<<bit))take(3);
        check(bit<slot.tuning.length||slot.index===7);
        notes.push({string:bit+1,fret,dyn,type,amount});
      }
    }
    slot.previous=notes;
    nNotes+=notes.length;
    check(nNotes<=120000);
    if(notes.length)slot.active=true;
    if(!m)return;
    for(const n of notes){
      const note=new m.Note();
      if(slot.index===7)note.percussionArticulation=n.fret;
      else{
        note.string=n.string;
        note.isDead=n.fret>=100;
        note.fret=note.isDead?0:n.fret;
      }
      note.isTieDestination=tied;
      if(n.dyn>=1&&n.dyn<=8)note.dynamics=n.dyn-1;
      if(n.type===1||n.type===2)note.isHammerPullOrigin=true;
      if(n.type===3||n.type===4)note.slideOutType=m.SlideOutType.Shift;
      if(effect===8||effect===9)note.harmonicType=effect===8?m.HarmonicType.Natural:m.HarmonicType.Artificial;
      if(n.amount){
        note.addBendPoint(new m.BendPoint(0,0));
        note.addBendPoint(new m.BendPoint(60,n.amount));
      }
      beat.addNote(note);
    }
  }
  for(let i=0;i<count;i++){
    const num=u8(),den=u8();
    check(num>=1&&num<=64&&[1,2,4,8,16,32,64].includes(den));
    take(6);
    for(const slot of slots){
      take(2);const n=u8();take(9);
      slot.beats=n>127?0:n;
    }
    take(2);
    const flags=u8(),repeat=flags&2?u8():0,ending=flags&4?u8():0;
    check(repeat<=32);
    const master=m&&new m.MasterBar();
    if(m){
      master.timeSignatureNumerator=num;
      master.timeSignatureDenominator=den;
      master.tripletFeel=swing===1?m.TripletFeel.Triplet8th:0;
      master.isRepeatStart=!!(flags&1);
      master.repeatCount=repeat?repeat+1:0;
      master.alternateEndings=ending>=1&&ending<=8?1<<(ending-1):0;
      if(!i)master.tempoAutomations.push(m.Automation.buildTempoAutomation(false,0,tempo,2));
      score.addMasterBar(master);
    }
    for(const slot of slots){
      const voice=m&&new m.Voice();
      if(m){
        const bar=new m.Bar();
        bar.keySignature=key>=-7&&key<=7?key:0;
        if(slot.index===7)bar.clef=m.Clef.Neutral;
        slot.staff.addBar(bar);
        bar.addVoice(voice);
        if(!slot.beats){
          const rest=new m.Beat();
          rest.duration=m.Duration.Whole;rest.isEmpty=true;
          voice.addBeat(rest);
        }
      }
      for(let j=0;j<slot.beats;j++)readBeat(slot,voice,master);
      if(!slot.beats)slot.previous=[];
    }
  }
  check(nNotes>0,'GTP 中没有可演奏的音符。');
  if(!m)return;
  score.tracks=slots.filter(s=>s.active).map(s=>s.track);
  score.tracks.forEach((track,i)=>{track.index=i;});
  score.finish(new alpha.Settings());
  return score;
}
