import {Converter} from 'opencc-js/t2cn';
import {searchKey} from './search-text.mjs';
let simplify;
const usable=s=>s.length>=2&&!/^\d+$/u.test(s)&&!/^(?:乐队|组合|吉他|歌手|个人|原版|原唱|乐团|其他|欧美|日本|中国|台湾|香港|韩国|band|live|cover|solo|guitar|ost|unknown|variousartists)$/iu.test(s);
const compact=s=>searchKey(simplify(s)).replace(/[^\p{L}\p{N}]/gu,'');
const byCount=(a,b)=>Number(b.locked)-Number(a.locked)||b.songs-a.songs||a.name.length-b.name.length||a.id.localeCompare(b.id);

// Build inverted indexes. Avoid comparing every pair of artists and ignore common song titles.
export function mixedCredit(name){
  if(/^ac\/dc$/iu.test(name.trim()))return false;
  return /[,;、&+\/|×]|\b(?:feat(?:uring)?|ft|vs|with|and|written by|arranged by)\b|\s[xX]\s|合唱|合演|联合演唱|聯合演唱/iu.test(name.normalize('NFKC'));
}
export function scanArtists(rows,unknownArtist){
  simplify??=Converter({from:'tw',to:'cn'});
  const mixed=[],artists=new Map(),names=new Map(),titles=new Map(),edges=new Map();
  function add(index,key,value){
    if(!index.has(key))index.set(key,[]);
    index.get(key).push(value);
  }
  let works=0;
  for(const {id,name,mbid,aliases,title,guest,collab} of rows){
    if(title&&!guest)works++;
    if(!artists.has(id)){
      const row={id,name,locked:!!(mbid||aliases.length),room:32-aliases.length,songs:0,keys:new Set(),titles:new Map(),links:[]};
      artists.set(id,row);
      if(mixedCredit(name)){row.mixed=true;mixed.push(row);}
      else {
        if(unknownArtist(name)||aliases.length>=32||name.length>100||/[\x00-\x1f]/u.test(name))continue;
        for(const text of [name,...aliases]){
          const s=text.normalize('NFKC').trim().toLowerCase();
          const full=compact(s);
          if(!usable(full))continue;
          row.full??=full;
          function put(part,type){
            const k=compact(part);
            if(!usable(k)||row.keys.has(k))return;
            row.keys.add(k);
            add(names,k,{row,type});
          }
          put(s,text===name?'name':'alias');
          const match=s.match(/^(.+?)\s*[(【\[]([^()【】\[\]]+)[)】\]]$/u);
          if(match){put(match[1],'paren');put(match[2],'paren');}
          const base=s.replace(/^the\s+(?=[a-z]{3})/u,'').replace(/(?:乐队|樂隊|乐团|樂團|组合|組合|\s+band)$/u,'');
          if(base!==s)put(base,'band');
        }
      }
    }
    const row=artists.get(id);
    if(!title||row.mixed&&(collab||guest))continue;
    row.songs++;
    if(!row.full)continue;
    const k=compact(title);
    if(!usable(k)||row.titles.has(k)||/^(?:intro|outro|untitled|练习曲|无题|无名|未命名|前奏|间奏|尾奏|test|jam|track\d*)$/iu.test(k))continue;
    row.titles.set(k,title);
    add(titles,k,row);
  }
  function pair(x,y){
    const [a,b]=x.id<y.id?[x,y]:[y,x],k=a.id+':'+b.id;
    if(!edges.has(k))edges.set(k,{a,b,reason:'',rank:0,common:0,samples:[]});
    return edges.get(k);
  }
  function pairs(buckets,max,fn){
    for(const bucket of buckets.values()){
      if(bucket.length<2||bucket.length>max)continue;
      for(let i=0;i<bucket.length;i++)for(let j=i+1;j<bucket.length;j++)fn(bucket[i],bucket[j]);
    }
  }
  pairs(names,32,(a,b)=>{
    if(a.row.locked&&b.row.locked)return;
    const types=[a.type,b.type];
    if(types.every(t=>t!=='name'&&t!=='alias'))return;
    const edge=pair(a.row,b.row);
    const [rank,reason]=types.includes('paren')?[3,'括号内外名称匹配']:types.includes('band')?[2,'乐队称谓不同']:
      types.includes('alias')?[4,'与已登记别名相似']:[5,'忽略标点、空格或繁简后相同'];
    a.row.hasNameMatch=b.row.hasNameMatch=true;
    if(edge.rank<rank)Object.assign(edge,{rank,reason});
  });
  for(const [key,bucket] of titles){
    if(bucket.length<2||bucket.length>8)continue;
    for(let i=0;i<bucket.length;i++)for(let j=i+1;j<bucket.length;j++){
      const a=bucket[i],b=bucket[j];
      if(a.locked&&b.locked)continue;
      const edge=pair(a,b);
      edge.common++;
      if(edge.samples.length<3)edge.samples.push(a.titles.get(key));
    }
  }
  for(const edge of edges.values()){
    const {a,b,common}=edge;
    if(!edge.rank){
      if(a.hasNameMatch||b.hasNameMatch||common<2||common*2<Math.min(a.titles.size,b.titles.size))continue;
      edge.rank=1;edge.reason='多首曲名重合，可能是翻唱';
    }
    edge.strong=edge.rank>=4||edge.rank===2&&common>0;
    a.links.push({other:b,edge});b.links.push({other:a,edge});
  }
  // Group direct matches only. Never suggest a transitive match solely through a third artist.
  const groups=[],seen=new Set();
  const candidates=[...artists.values()].filter(r=>r.links.length);
  for(const main of candidates.sort((a,b)=>Number(b.locked)-Number(a.locked)||b.links.length-a.links.length||byCount(a,b))){
    if(seen.has(main.id))continue;
    const links=main.links.filter(l=>!l.other.locked&&!seen.has(l.other.id))
      .sort((a,b)=>b.edge.rank-a.edge.rank||b.edge.common-a.edge.common||byCount(a.other,b.other)).slice(0,main.room);
    if(!links.length)continue;
    const brief=({id,name,locked,songs})=>({id,name,locked,songs});
    const members=[brief(main)];
    seen.add(main.id);
    for(const {other,edge:{strong,reason,common,samples}} of links){
      seen.add(other.id);
      members.push({...brief(other),strong,reason,common,samples});
    }
    groups.push({members,weak:links.every(l=>l.edge.rank===1),strong:members.slice(1).every(m=>m.strong),songs:members.reduce((s,m)=>s+m.songs,0)});
  }
  groups.sort((a,b)=>Number(b.strong)-Number(a.strong)||b.songs-a.songs||a.members[0].name.localeCompare(b.members[0].name));
  return {artists:artists.size,works,groups,mixed:mixed.filter(r=>r.songs).sort(byCount).map(({id,name,songs})=>({id,name,songs}))};
}
