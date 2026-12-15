import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';

export const root='work/section-eval/';
export const packIds=Array.from({length:400},(_,i)=>1+(i*241)%587);
export const labels=['前奏','主歌','预副歌','副歌','桥段','间奏','独奏','尾奏'];
const aliases=[
  /^(intro(duction)?|前奏|序奏|イントロ)$/,
  /^(verse|verso|couplet|strophe|主歌|主唱|歌メロ|aメロ)$/,
  /^(prechorus|precor(o|us)|prerefrain|预副歌|導歌|导歌|bメロ)$/,
  /^(chorus|refrain|refren|coro|副歌|サビ)$/,
  /^(bridge|pont|middle8|桥段|橋段|桥|ブリッジ)$/,
  /^(interlude|intermezzo|instrumental|间奏|間奏)$/,
  /^(solo|guitarsolo|basssolo|drumsolo|solodeguitare|独奏|吉他独奏|ソロ)$/,
  /^(outro|ending|finale|coda|end|尾奏|尾声|結尾|结尾|アウトロ)$/
];
export function label(text){
  const value=text.normalize('NFKC').toLowerCase().replace(/^[0-9]+(st|nd|rd|th)?\s*/,'')
    .replace(/[\s\-:._()[\]#]/g,'').replace(/(?:\d+|i{1,3}|iv)$/,'');
  return aliases.findIndex(re=>re.test(value));
}
// First occurrence wins. Register *both* keys even for a rejected duplicate.
export function* dataset(split){
  const works=new Set(),notes=new Set();
  for(const [k,id] of packIds.entries()){
    const part=k<250?'train':k<310?'dev':'test';
    if(split==='train'&&part!=='train'||split==='dev'&&part==='test')break;
    const pack=JSON.parse(gunzipSync(readFileSync(root+id+'.gz')));
    if(pack.errors)throw Error('Check extraction errors in '+id);
    for(const r of pack.rows){
      const key=r.work.replace(/[^\p{L}\p{N}]/gu,'')||r.work;
      const dupe=works.has(key)||notes.has(r.notes);
      works.add(key);notes.add(r.notes);
      if(dupe||part!==split)continue;
      const refs=r.marks.map(([start,text])=>({start,type:label(text),name:text}));
      for(const b of r.bars)b.kit=new Set(b.kit);
      yield {...r,refs};
    }
  }
}
