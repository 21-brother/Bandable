import {estimateDifficulty} from '../grade.mjs';
export {estimateDifficulty};
// Original difficulty is evaluated before arranging, transposing or adjusting speed.
export const gradesOfScore=['待评估','入门','基础','进阶','高阶','挑战'];
const known=new Map();
export function originalLevel(song){
  const id=song.songId||song.id;
  return song.difficulty||known.get(id)||0;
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
