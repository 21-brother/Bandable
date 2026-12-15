// Keep display strings and exact tags intact. Compact each field separately so
// a title suffix and an artist prefix can never form a single search hit.
export function searchKey(value){
  return value.normalize('NFKC').toLowerCase().replace(/[\p{P}\s~〜]+/gu,'');
}
export function scoreQuery(value){
  const tags=new Set(),terms=[];
  for(const token of value.normalize('NFKC').toLowerCase().match(/#"[^"]+"|\S+/gu)||[]){
    if(token.startsWith('#"')&&token.endsWith('"')&&token.length>3)tags.add(token.slice(2,-1));
    else if(token.startsWith('#')&&token.length>1)tags.add(token.slice(1));
    else{
      const term=searchKey(token);
      if(term)terms.push(term);
    }
  }
  return {tags,terms};
}
export function localScoreFilter(value){
  if(!value.trim())return ()=>true;
  const {tags,terms}=scoreQuery(value);
  if(!terms.length&&!tags.size)return ()=>false;
  return song=>{
    if(tags.size){
      const labels=(song.tags||'').normalize('NFKC').toLowerCase().split(/[,、;\n]+/u).map(t=>t.trim().replace(/^#+/u,''));
      for(const tag of tags)if(!labels.includes(tag))return false;
    }
    if(!terms.length)return true;
    const doc=[song.title,song.author,song.filename,song.version,song.arranger,song.transcriber,song.name,song.ext]
      .filter(Boolean).map(searchKey).join(' ');
    return terms.every(term=>doc.includes(term));
  };
}
