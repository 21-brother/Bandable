// General MIDI program numbers are zero based. These are the banks in sonivox.sf2.
const groups=[
  '钢琴 大钢琴 明亮钢琴 电声钢琴 酒吧钢琴 电钢琴Ⅰ 电钢琴Ⅱ 羽管键琴 击弦古钢琴',
  '键盘打击乐 钢片琴 钟琴 八音盒 颤音琴 马林巴 木琴 管钟 扬琴',
  '风琴 拉杆风琴 打击风琴 摇滚风琴 管风琴 簧风琴 手风琴 口琴 探戈手风琴',
  '吉他 尼龙弦吉他 钢弦木吉他 爵士电吉他 清音电吉他 闷音电吉他 过载电吉他 失真电吉他 吉他泛音',
  '贝斯 原声贝斯 指弹贝斯 拨片贝斯 无品贝斯 击弦贝斯Ⅰ 击弦贝斯Ⅱ 合成贝斯Ⅰ 合成贝斯Ⅱ',
  '弦乐 小提琴 中提琴 大提琴 低音提琴 弦乐颤弓 弦乐拨奏 竖琴 定音鼓',
  '合奏 弦乐组Ⅰ 弦乐组Ⅱ 合成弦乐Ⅰ 合成弦乐Ⅱ 人声啊 人声呜 合成人声 乐队齐奏',
  '铜管 小号 长号 大号 弱音小号 圆号 铜管组 合成铜管Ⅰ 合成铜管Ⅱ',
  '簧管 高音萨克斯 中音萨克斯 次中音萨克斯 上低音萨克斯 双簧管 英国管 大管 单簧管',
  '木管 短笛 长笛 竖笛 排箫 瓶笛 尺八 口哨 陶笛',
  '合成主音 方波 锯齿波 汽笛风琴 吹管 吉他主音 人声主音 五度主音 贝斯与主音',
  '合成铺底 新世纪 温暖 复音 合唱 弓弦 金属 光环 扫频',
  '合成效果 雨声 电影 水晶 大气 明亮 精灵 回声 科幻',
  '民族乐器 西塔琴 班卓琴 三味线 筝 卡林巴 风笛 民间提琴 唢呐',
  '打击乐 铃铛 非洲鼓 钢鼓 木鱼 太鼓 通鼓 合成鼓 反向镲',
  '音效 换把声 呼吸声 海浪 鸟鸣 电话铃 直升机 掌声 枪声'
].map(row=>row.split(' '));
const kits=new Map([[0,'标准鼓组'],[8,'房间鼓组'],[32,'爵士鼓组'],[40,'鼓刷']]);
export function toneChoices(track){
  if(track.isPercussion)return [['鼓组',kits]];
  const original=track.playbackInfo.program>>3;
  return groups.map(([label,...names],i)=>[label,names.map((name,j)=>[i*8+j,name])])
    .sort(([a],[b])=>Number(b===groups[original]?.[0])-Number(a===groups[original]?.[0]));
}
export function originalTone(track){
  const p=track.playbackInfo.program;
  return (track.isPercussion?kits.get(p):groups[p>>3]?.[1+(p&7)])||'默认';
}
export function readTones(tracks,saved){
  let drum;
  return tracks.map((t,i)=>{
    const p=saved?.[i];
    if(t.isPercussion)return drum??=(kits.has(p)?p:-1);
    return Number.isInteger(p)&&p>=0&&p<128?p:-1;
  });
}
// Overlapping melodic channels would share program changes, mute and volume.
// Remap only the playback model. alphaTab reserves channel 9 for all drum kits.
export function separateChannels(tracks){
  const used=new Set([9]);
  for(const {playbackInfo:p} of tracks){used.add(p.primaryChannel);used.add(p.secondaryChannel);}
  const claimed=new Set([9]);
  let free=0;
  function assign(channel){
    if(claimed.has(channel)){
      while(used.has(free))free++;
      channel=free++;
    }
    claimed.add(channel);
    return channel;
  }
  for(const {playbackInfo:p,isPercussion} of tracks){
    const same=p.primaryChannel===p.secondaryChannel;
    p.primaryChannel=isPercussion?9:assign(p.primaryChannel);
    p.secondaryChannel=isPercussion?9:same?p.primaryChannel:assign(p.secondaryChannel);
  }
}
// Override both normal notes and bends, including later program switches.
// Keep the score unchanged for notation, fingering and GP downloads.
export function applyTones(midi,tones){
  if(!tones.some(p=>p>=0))return;
  for(const e of midi.events){
    const p=tones[e.track];
    if(!(p>=0))continue;
    if(e.type===192)e.program=p;
    if(e.type===176&&(e.controller===0||e.controller===32))e.value=0;
  }
}
// Audio export generates its own MIDI synchronously without firing midiLoad.
export function exportWithTones(score,tones,generate){
  if(!tones?.some(p=>p>=0))return generate();
  const restore=[];
  function set(obj,key,value){
    if(obj[key]===value)return;
    restore.push([obj,key,obj[key]]);obj[key]=value;
  }
  try{
    for(const track of score.tracks){
      const p=tones[track.index];
      if(!(p>=0))continue;
      set(track.playbackInfo,'program',p);
      set(track.playbackInfo,'bank',0);
      for(const staff of track.staves)for(const bar of staff.bars)for(const voice of bar.voices)
        for(const beat of voice.beats)for(const a of beat.automations){
          if(a.type===2)set(a,'value',p);
          if(a.type===5)set(a,'value',0);
        }
    }
    return generate();
  }finally{for(const [obj,key,value] of restore)obj[key]=value;}
}
