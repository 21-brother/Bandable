// A song and its printed score keep separate titles. Remove only recognized
// arrangement descriptions, never arbitrary bracketed subtitles or part numbers.
const normalize=s=>s.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu,' ');
const arrangement=/^(?:指弹|弹唱|木吉他|电吉他|吉他|钢琴|贝斯|贝司|鼓谱|总谱|乐队|原调|原曲|原版|简化|简单|入门|进阶|独奏|双吉他|伴奏|前奏|尾奏|间奏|solo|fingerstyle|acoustic|piano|guitar|bass|drums?)(?:版|谱|编配|改编|版本|教学|谱面|独奏|曲|ver\.?)?$/iu;
const explicit=/(?:完美版|修订版|演唱会版|现场版|乐队完整版(?:总谱)?|完整版(?:总谱|乐队谱)?|全乐器(?:主鼓)?版|乐队总谱|全乐器总谱|指弹版|弹唱版|简化版|独奏版|钢琴版|吉他版|贝斯版|鼓谱版|乐队版)(?:\s*[0-9０-９]{1,2})?$/u;
const players=/^(?:\d{1,2}\s*(?:人|persons?|players?|members?)\s*(?:版|ver\.?|version)|full\s+(?:band|version|score))$/iu;
const edition=/^(?:(?:live(?: acoustic)?|unplugged|acoustic|instrumental|demo|intro|solos?|(?:guitar|bass|chord) solo|guitar|piano|fingerstyle|metal|short|full|tv size)(?: ver\.?| version|版)?|版本\s*\d{1,2}|乐队谱|原版总谱|吉他独奏|原版伴奏|修正版|修改版|简易版|精简版|原曲版|原声版|原版谱|精华版|TV版)$/iu;
export function titleParts(title){
  let name=title.trim();
  const labels=[];
  if(!/串烧|组曲|medley/iu.test(name))for(let i=0;i<6;i++){
    const end=name.match(/\s*(?:[（(\[【]([^【】()[\]（）]+)[）)\]】]|\s+[-–—]\s+([^-–—]+))$/u);
    let label=end&&(end[1]||end[2]).trim(),pos=end?.index;
    if(!label||![arrangement,explicit,players,edition].some(re=>re.exec(normalize(label))?.index===0)){
      // Bare suffixes require an explicit version marker. "Solo", "吉他" and
      // numbers on their own can be part of the actual title.
      const bare=name.match(explicit);
      if(!bare)break;
      label=bare[0];pos=bare.index;
    }
    const rest=name.slice(0,pos).trim().replace(/[-－–—]+$/u,'').trim();
    if(!/[\p{L}\p{N}]/u.test(rest))break;
    labels.unshift(label);name=rest;
  }
  return {name,labels};
}
export const workTitle=title=>titleParts(title).name;
export function versionLabel(title,version=''){
  const {labels}=titleParts(title);
  const parts=version?[version]:[];
  for(const label of labels){
    if(parts.some(p=>normalize(p).includes(normalize(label))))continue;
    if([...parts,label].join(' · ').length<=100)parts.push(label);
  }
  return parts.join(' · ');
}
// Group more conservatively than search. Preserve meaningful symbols (+, #,
// &, slash), numeric separators, word boundaries and short ambiguous titles.
export function titleKey(title){
  const raw=normalize(workTitle(title));
  const cleaned=raw.replace(/['"‘’“”《》「」『』«»ʼ`]/gu,'')
    .replace(/(?<!\d)[.,!?。…、:;·]+|[.,!?。…、:;·]+(?!\d)/gu,' ')
    .replace(/[－–—‐‑]/gu,'-').replace(/\s*([&/-])\s*/gu,'$1')
    .replace(/\s+/gu,' ').replace(/(?<=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]) (?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])/gu,'').trim();
  return (cleaned.match(/[\p{L}\p{N}]/gu)||[]).length>=2?cleaned:raw;
}

// A null entry means more than one historical work matches. Never select
// a winner based on SQLite row order.
export function indexTitle(map,work){
  const k=titleKey(work.title);
  if(!map.has(k))map.set(k,work);
  else if(map.get(k)?.id!==work.id)map.set(k,null);
}
export const unknownArtist=name=>/^(?:待补充|未知|佚名|其他|动漫游戏|原声带|unknown|various artists)$/iu.test(normalize(name));
