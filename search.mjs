import {scoreQuery,searchKey} from './search-text.mjs';
import {pinyin} from 'pinyin-pro';

import {Converter} from 'opencc-js/t2cn';
const simplify=Converter({from:'tw',to:'cn'});
const norm=s=>simplify(s.normalize('NFKC').toLowerCase().trim());
const words=s=>s.split(/[,，、;；\n]+/u).map(t=>t.trim()).filter(Boolean);
function phonetics(text){
  if(!/\p{Script=Han}/u.test(text))return [];
  const parts=pinyin(norm(text),{toneType:'none',type:'array',nonZh:'consecutive'}).filter(s=>s.trim());
  return [parts.join(''),parts.map(s=>/^[a-zü]+$/i.test(s)?s[0]:s).join('')];
}
function documentFor(r){
  const fields=[r.title,r.author,r.version,r.arranger,r.transcriber,...phonetics(r.title),...phonetics(r.author)];
  if(r.workTitle){
    const info=JSON.parse(r.workInfo);
    for(const name of JSON.parse(r.guestNames))fields.push(name,...phonetics(name));
    for(const alias of JSON.parse(r.artistAliases))fields.push(alias,...phonetics(alias));
    for(const tag of info.searchTags||[])fields.push(tag,...phonetics(tag));
    fields.push(info.genre,info.album,info.composer,info.lyricist,info.arranger);
    if(r.workTitle!==r.title)fields.push(r.workTitle,...phonetics(r.workTitle));
    if(r.workArtist!==r.author)fields.push(r.workArtist,...phonetics(r.workArtist));
  }
  return simplify(fields.filter(Boolean).map(searchKey).join(' '));
}
// Index one- and two-character queries as well as longer substrings. Verify
// the complete terms against the normalized text after FTS narrows the set.
function grams(s){
  const out=new Set();
  for(const w of s.match(/[\p{L}\p{N}]+/gu)||[]){
    const chars=Array.from(w);
    for(let i=0;i<chars.length;i++)for(let n=1;n<=3&&i+n<=chars.length;n++)out.add(chars.slice(i,i+n).join(''));
  }
  return [...out].join(' ');
}
function needles(s){
  const tokens=[];
  for(const w of s.match(/[\p{L}\p{N}]+/gu)||[]){
    const chars=Array.from(w);
    for(let i=0;i<Math.max(1,chars.length-2);i++)tokens.push('"'+chars.slice(i,i+3).join('')+'"');
  }
  return tokens;
}
export function catalogSearch({db,one,all,transaction,check,label,meta,works}){
  transaction(()=>{
    const init=!one("SELECT 1 FROM sqlite_master WHERE name='catalog_fts'");
    db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS catalog_fts USING fts5(tokens,doc UNINDEXED,detail=none,columnsize=0);
      CREATE TABLE IF NOT EXISTS catalog_docs(n INTEGER PRIMARY KEY,song TEXT UNIQUE);
      CREATE TABLE IF NOT EXISTS catalog_dirty(song TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS catalog_tags(tag TEXT,song TEXT,PRIMARY KEY(tag,song)) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS tag_song ON catalog_tags(song);
      CREATE TRIGGER IF NOT EXISTS catalog_new AFTER INSERT ON catalog BEGIN
        INSERT OR IGNORE INTO catalog_dirty VALUES(new.id); END;
      CREATE TRIGGER IF NOT EXISTS catalog_changed AFTER UPDATE OF title,author,instrument,tags,source ON catalog BEGIN
        INSERT OR IGNORE INTO catalog_dirty VALUES(new.id); END;
      CREATE TRIGGER IF NOT EXISTS catalog_remove BEFORE DELETE ON catalog BEGIN
        DELETE FROM catalog_fts WHERE rowid=(SELECT n FROM catalog_docs WHERE song=old.id);
        DELETE FROM catalog_docs WHERE song=old.id;
        DELETE FROM catalog_tags WHERE song=old.id;
        DELETE FROM catalog_dirty WHERE song=old.id; END;`);
    // Rebuild older documents once. Their n-grams stop at punctuation and spaces.
    db.exec('CREATE TABLE IF NOT EXISTS catalog_public_index(version INTEGER)');
    if(!init&&one('SELECT 1 FROM catalog_public_index WHERE version=4'))return;
    if(init||!one('SELECT 1 FROM catalog_public_index WHERE version=3')){
      db.exec('DELETE FROM catalog_public_index; INSERT INTO catalog_public_index VALUES(4); INSERT OR IGNORE INTO catalog_dirty SELECT id FROM catalog');
    }else{
      // Upgrade only the index documents still attached to historical aliases.
      db.exec(`INSERT OR IGNORE INTO catalog_dirty SELECT score FROM editions WHERE work IN (
        SELECT id FROM works WHERE artist IN (SELECT original FROM artist_members WHERE original<>canonical)
        UNION SELECT work FROM work_guests WHERE artist IN (SELECT original FROM artist_members WHERE original<>canonical));
        UPDATE catalog_public_index SET version=4`);
    }
  });
  const rebuild=`DELETE FROM catalog_fts WHERE rowid IN (SELECT n FROM catalog_dirty d CROSS JOIN catalog_docs m ON m.song=d.song);
    INSERT OR IGNORE INTO catalog_docs(song) SELECT song FROM catalog_dirty;
    DELETE FROM catalog_tags WHERE song IN (SELECT song FROM catalog_dirty);`;
  const put=db.prepare('INSERT INTO catalog_fts(rowid,tokens,doc) VALUES(?,?,?)');
  const putTag=db.prepare('INSERT OR IGNORE INTO catalog_tags VALUES(?,?)');
  function flush(){
    if(!one('SELECT 1 FROM catalog_dirty LIMIT 1'))return;
    transaction(()=>{
      db.exec(rebuild);
      const pending=db.prepare(`SELECT m.n,c.*,v.version,v.arranger,v.transcriber,w.title workTitle,w.info workInfo,a.name workArtist,
        (SELECT json_group_array(name) FROM artist_aliases WHERE artist=a.id OR artist IN
          (SELECT ga.id FROM work_guests g JOIN artist_identity ga ON ga.original=g.artist WHERE g.work=w.id)) artistAliases,
        (SELECT json_group_array(ga.name) FROM work_guests g JOIN artist_identity ga ON ga.original=g.artist WHERE g.work=w.id) guestNames
        FROM catalog_dirty d CROSS JOIN catalog c ON d.song=c.id CROSS JOIN catalog_docs m ON d.song=m.song
        JOIN catalog_detail v ON v.song=c.id JOIN editions e ON e.score=c.id JOIN works w ON w.id=e.work JOIN artist_identity a ON w.artist=a.original`);
      for(const row of pending.iterate()){
        const doc=documentFor(row);
        put.run(row.n,grams(doc),doc);
        for(const tag of words(norm(row.tags))){
          const value=tag.replace(/^#+/u,'').trim();
          if(value)putTag.run(value,row.id);
        }
      }
      db.exec('DELETE FROM catalog_dirty');
    });
  }
  flush();
  let facetCache;
  const changes=db.prepare('SELECT total_changes() writes,(SELECT data_version FROM pragma_data_version) dataVersion');
  function browse(d,admin=false,capture=null){
    const optional=(s,n)=>s==null||s===''?'':label(s,n);
    const genre=optional(d.genre,12),input=norm(optional(d.q,80));
    const {tags,terms}=scoreQuery(input);
    if(d.tag)tags.add(norm(optional(d.tag,150)).replace(/^#+/u,''));
    check(terms.length+tags.size<=12,'请缩短搜索词');
    const q=terms.join(' ');
    const limit=d.limit??30,offset=d.offset??0;
    check(Number.isSafeInteger(limit)&&limit>0&&limit<=(admin?300:100)&&Number.isSafeInteger(offset)&&offset>=0);
    const filters=[admin?'1':'c.active=1'],args=[],order=[];
    if(input&&!q&&!tags.size)filters.push('0');
    let from=' FROM catalog c';
    const missing="(c.author='待补充' OR c.source IN ('手动导入','待补充') OR c.difficulty=0 OR trim(c.tags)='')";
    const states={live:'c.active=1',draft:'c.active=0 AND v.trashed=0 AND v.ever_live=0',
      unlisted:'c.active=0 AND v.trashed=0 AND v.ever_live=1',trash:'v.trashed=1'};
    let sort='c.priority',state='';
    if(admin){
      // Earlier clients used a pseudo-tab for missing metadata.
      state=d.state==='missing'?'':d.state||'';
      check(typeof state==='string'&&(!state||Object.hasOwn(states,state)));
      check(d.missing===undefined||typeof d.missing==='boolean','待补资料筛选无效');
      if(d.missing||d.state==='missing')filters.push(missing);
      const sorts={title:'c.title COLLATE NOCASE',hard:'c.difficulty DESC',easy:'c.difficulty=0,c.difficulty',source:'c.source COLLATE NOCASE'};
      if(d.sort){check(Object.hasOwn(sorts,d.sort));sort=sorts[d.sort];}
      if(d.source){filters.push('instr(lower(c.source),lower(?))>0');args.push(label(d.source,100));}
      if(d.difficulty!==undefined){
        check(Number.isInteger(d.difficulty)&&d.difficulty>=0&&d.difficulty<=5);
        filters.push('c.difficulty=?');args.push(d.difficulty);
      }
      if(d.rating){
        check(['auto','manual','legacy','failed'].includes(d.rating));
        if(d.rating==='failed')filters.push('c.id IN (SELECT song FROM catalog_rating WHERE failed=1)');
        else{filters.push("c.ext!='pdf' AND c.id IN (SELECT song FROM catalog_rating WHERE mode=?)");args.push(d.rating);}
      }
      if(d.format){
        const formats={gp:"(c.ext LIKE 'gp%' OR c.ext='gtp')",midi:"c.ext IN ('mid','midi')",xml:"c.ext IN ('musicxml','xml','mxl')",pdf:"c.ext='pdf'"};
        check(Object.hasOwn(formats,d.format));filters.push(formats[d.format]);
      }
    }
    if(d.playable)filters.push("c.ext!='pdf'");
    if(d.id!==undefined){filters.push('c.id=?');args.push(label(d.id,120));}
    if(d.ids!==undefined){
      check(Array.isArray(d.ids)&&d.ids.length>0&&d.ids.length<=(admin?300:100));
      filters.push('c.id IN ('+d.ids.map(()=>'?').join(',')+')');
      args.push(...d.ids.map(id=>label(id,120)));
    }
    if(d.sha!==undefined){check(typeof d.sha==='string'&&/^[a-f0-9]{64}$/.test(d.sha));filters.push('c.sha=?');args.push(d.sha);}
    works.sync();
    if(q||tags.size||d.facets)flush();
    if(q){
      const match=[...new Set(needles(q))];
      check(match.length<=100,'请缩短搜索词');
      from=' FROM catalog_fts f CROSS JOIN catalog_docs m ON m.n=f.rowid CROSS JOIN catalog c ON c.id=m.song';
      if(match.length){filters.push('catalog_fts MATCH ?');args.push(match.join(' AND '));}
      for(const term of terms){filters.push('instr(f.doc,?)>0');args.push(term);}
      if(!admin||!d.sort)order.push(terms.join(''),terms.join(''));
    }
    for(const tag of tags){filters.push('c.id IN (SELECT song FROM catalog_tags WHERE tag=?)');args.push(tag);}
    if(genre){filters.push('instr(c.instrument,?)>0');args.push(genre);}
    from+=' JOIN catalog_detail v ON v.song=c.id';
    const metrics={favorites:'(SELECT count(*) FROM cloud_scores cs WHERE cs.song=c.id)',clicks:'v.clicks',latest:'v.added'};
    const chart=!admin&&d.chart;
    if(chart){
      check(Object.hasOwn(metrics,chart),'榜单无效');
      sort=metrics[chart]+' DESC,'+(chart==='latest'?'c.rowid DESC':'c.priority');
    }
    const grouped=d.groupWorks===true;
    if(grouped||d.workId||d.artistId){
      from+=' JOIN editions e ON e.score=c.id JOIN works w ON w.id=e.work';
      if(d.workId){filters.push('w.id=?');args.push(label(d.workId,48));}
      if(d.artistId){
        const artist=one('SELECT id FROM artist_identity WHERE original=?',label(d.artistId,48))?.id??null;
        filters.push(`w.id IN (SELECT id FROM works WHERE artist IN (SELECT original FROM artist_members WHERE canonical=?)
          UNION SELECT work FROM work_guests WHERE artist IN (SELECT original FROM artist_members WHERE canonical=?))`);
        args.push(artist,artist);
      }
    }
    // Count each tab against the same search and filters. The checkbox count
    // is scoped to the active tab, before pagination or cross-page selection.
    let stats;
    if(admin&&d.stats===true&&!capture){
      const counts=Object.entries(states).map(([name,condition])=>'count(*) FILTER(WHERE '+condition+') AS '+name);
      stats=one('SELECT count(*) AS total,'+counts.join(',')+
        ',count(*) FILTER(WHERE '+missing+') AS missing'+
        (state?',count(*) FILTER(WHERE '+states[state]+' AND '+missing+') AS missingInState':'')+
        from+' WHERE '+filters.join(' AND '),...args);
      if(!state)stats.missingInState=stats.missing;
    }
    if(state)filters.push(states[state]);
    if(admin&&capture)return capture(from,filters.join(' AND '),args);
    const where=from+' WHERE '+filters.join(' AND ');
    const total=stats&&!grouped?stats[state||'total']:one((grouped?'SELECT count(DISTINCT e.work) n':'SELECT count(*) n')+where,...args).n;
    const rank=q&&!(admin&&d.sort)?'search_key(c.title)=? DESC,instr(search_key(c.title),?)=1 DESC,':'';
    // Open a management detail with the selected arrangement first, even beyond page one.
    if(admin&&d.workId&&d.focusId){
      sort='c.id=? DESC,'+sort;
      order.push(label(d.focusId,120));
    }
    const sorting=rank+sort+',c.id';
    const hits=grouped?all('WITH ranked AS (SELECT c.id,ROW_NUMBER() OVER(PARTITION BY e.work ORDER BY '+sorting+
      ') AS pos'+where+') SELECT c.* FROM ranked JOIN catalog c ON c.id=ranked.id JOIN catalog_detail v ON v.song=c.id WHERE ranked.pos=1 ORDER BY '+
      sorting+' LIMIT ? OFFSET ?',...order,...args,...order,limit,offset):
      all('SELECT c.*'+where+' ORDER BY '+sorting+' LIMIT ? OFFSET ?',...args,...order,limit,offset);
    const items=hits.map(r=>{
      const item=meta(r,admin);
      if(chart)item.favorites=one('SELECT count(*) n FROM cloud_scores WHERE song=?',r.id).n;
      return item;
    });
    const result={items:grouped||admin||d.workId||d.artistId?works.enrich(items,admin):items,total};
    if(stats)result.stats=stats;
    if(d.facets){
      const {writes,dataVersion}=changes.get();
      if(facetCache?.writes!==writes||facetCache.dataVersion!==dataVersion){
        const tags=all(`SELECT tag,count(*) n FROM catalog_tags t JOIN catalog c ON c.id=t.song
          WHERE c.active=1 GROUP BY tag ORDER BY n DESC,tag LIMIT 8`);
        facetCache={writes,dataVersion,tags};
      }
      result.tags=facetCache.tags;
    }
    return result;
  }
  browse.refreshIndex=()=>{works.sync();flush();};
  return browse;
}
