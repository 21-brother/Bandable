// Original difficulty is evaluated before arranging, transposing or adjusting speed.
export const gradesOfScore=['待评估','入门','基础','进阶','高阶','挑战'];
const catalog={coast:2,train:3,sunset:1,tide:2,pine:2,Canon_in_D:3,Fur_Elise_Easy_Piano:2,'Erik_Satie_-_Gymnopedie_No.1':3};
const known=new Map();
export function estimateDifficulty(score){
  let peak=0;
  const bpm=Math.max(40,Math.min(260,Number(score.tempo)||100));
  for(const track of score.tracks){
    const bars=[];
    for(const staff of track.staves)for(const bar of staff.bars){
      let attacks=0,techniques=0,extra=0,short=0;
      for(const voice of bar.voices)for(const beat of voice.beats){
        if(beat.isRest)continue;
        const notes=beat.notes.filter(n=>!n.isTieDestination);
        if(!notes.length)continue;
        attacks++;
        extra+=Math.max(0,notes.length-1);
        if(beat.duration>=16||beat.hasTuplet)short++;
        if(beat.graceType||notes.some(n=>n.hasBend||n.slideTarget||n.hammerPullDestination||n.isHarmonic))techniques++;
      }
      if(!attacks)continue;
      const m=bar.masterBar;
      const quarters=m?.timeSignatureNumerator*4/m?.timeSignatureDenominator||4;
      const density=attacks*bpm/(60*quarters);
      bars.push(density+Math.min(extra/attacks,3)*.65+short/attacks*1.2+techniques/attacks*2.8);
    }
    bars.sort((a,b)=>a-b);
    peak=Math.max(peak,bars[Math.floor(bars.length*.85)]||0);
  }
  return peak?1+[2.1,3.5,5.2,7.6].filter(n=>peak>=n).length:0;
}
export function originalLevel(song){
  const id=song.songId||song.id;
  return catalog[id]||song.difficulty||known.get(id)||0;
}
export function rateScore(song,score){
  const level=originalLevel(song)||estimateDifficulty(score);
  if(level){known.set(song.songId||song.id,level);song.difficulty=level;}
  return level;
}
export function difficultyBadge(song){
  const badge=document.createElement('span'),level=originalLevel(song);
  badge.className='original-level rank-'+level;
  badge.textContent=song.ext==='pdf'?'PDF · 未评级':'原谱 · '+gradesOfScore[level];
  badge.title=song.ext==='pdf'?'PDF 缺少可计算的音符信息':level?'原谱难度参考，独立于各轨道的简化设置':'打开曲谱后估算原谱难度';
  return badge;
}
