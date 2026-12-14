import {pinyin} from 'pinyin-pro';

import {Converter} from 'opencc-js/t2cn';
const simplify=Converter({from:'tw',to:'cn'});
const norm=s=>simplify(s.normalize('NFKC').toLowerCase().trim());
const words=s=>s.split(/[,，、;；\n]+/u).map(t=>t.trim()).filter(Boolean);
function phonetics(text){
  if(!/\p{Script=Han}/u.test(text))return '';
  const parts=pinyin(norm(text),{toneType:'none',type:'array',nonZh:'consecutive'}).filter(s=>s.trim());
  return parts.join('')+' '+parts.map(s=>/^[a-zü]+$/i.test(s)?s[0]:s).join('');
}
function documentFor(r){
  const aliases=r.instrument==='乐队合奏'?'主音 和弦 节奏吉他 贝斯 bass 鼓':'';
  const fields=[r.title,r.author,r.version,r.arranger,r.transcriber,r.instrument,r.tags,aliases,phonetics(r.title),phonetics(r.author),...words(r.tags).map(phonetics)];
  if(r.workTitle){
    const info=JSON.parse(r.workInfo);
    for(const tag of info.searchTags||[])fields.push(tag,phonetics(tag));
    fields.push(info.genre,info.album,info.composer,info.lyricist,info.arranger);
    if(r.workTitle!==r.title)fields.push(r.workTitle,phonetics(r.workTitle));
    if(r.workArtist!==r.author)fields.push(r.workArtist,phonetics(r.workArtist));
  }
  return norm(fields.join(' '));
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
    // Drop previously indexed private source notes on the first 0.11 startup.
    if(init||!one("SELECT 1 FROM sqlite_master WHERE name='catalog_public_index'")){
      db.exec('CREATE TABLE IF NOT EXISTS catalog_public_index(version INTEGER); INSERT OR IGNORE INTO catalog_dirty SELECT id FROM catalog');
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
      const pending=db.prepare(`SELECT m.n,c.*,v.version,v.arranger,v.transcriber,w.title workTitle,w.info workInfo,a.name workArtist
        FROM catalog_dirty d CROSS JOIN catalog c ON d.song=c.id CROSS JOIN catalog_docs m ON d.song=m.song
        JOIN catalog_detail v ON v.song=c.id JOIN editions e ON e.score=c.id JOIN works w ON w.id=e.work JOIN artists a ON w.artist=a.id`);
      for(const row of pending.iterate()){
        const doc=documentFor(row);
        put.run(row.n,grams(doc),doc);
        for(const tag of words(norm(row.tags)))putTag.run(tag,row.id);
      }
      db.exec('DELETE FROM catalog_dirty');
    });
  }
  flush();
  let facetCache;
  const changes=db.prepare('SELECT total_changes() writes,(SELECT data_version FROM pragma_data_version) dataVersion');
  function browse(d,admin=false,capture=null){
    const optional=(s,n)=>s==null||s===''?'':label(s,n);
    const q=norm(optional(d.q,80)),genre=optional(d.genre,12),tag=norm(optional(d.tag,150));
    const limit=d.limit??30,offset=d.offset??0;
    check(Number.isSafeInteger(limit)&&limit>0&&limit<=(admin?300:100)&&Number.isSafeInteger(offset)&&offset>=0);
    const filters=[admin?'1':'c.active=1'],args=[],order=[];
    let from=' FROM catalog c';
    const missing="(c.author='待补充' OR c.source IN ('手动导入','待补充') OR c.difficulty=0 OR trim(c.tags)='')";
    let sort='c.priority';
    if(admin){
      const states={live:'c.active=1',draft:'c.active=0 AND v.trashed=0 AND v.ever_live=0',
        unlisted:'c.active=0 AND v.trashed=0 AND v.ever_live=1',trash:'v.trashed=1',missing};
      const sorts={title:'c.title COLLATE NOCASE',hard:'c.difficulty DESC',easy:'c.difficulty=0,c.difficulty',source:'c.source COLLATE NOCASE'};
      if(d.state){check(Object.hasOwn(states,d.state));filters.push(states[d.state]);}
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
        const formats={gp:"(c.ext LIKE 'gp%' OR c.ext='gtp')",xml:"c.ext IN ('musicxml','xml','mxl')",pdf:"c.ext='pdf'"};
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
    if(q||tag||d.facets)flush();
    if(q){
      const terms=q.split(/\s+/u),match=[...new Set(needles(q))];
      check(terms.length<=12&&match.length<=100,'请缩短搜索词');
      from=' FROM catalog_fts f CROSS JOIN catalog_docs m ON m.n=f.rowid CROSS JOIN catalog c ON c.id=m.song';
      if(match.length){filters.push('catalog_fts MATCH ?');args.push(match.join(' AND '));}
      for(const term of terms){filters.push('instr(f.doc,?)>0');args.push(term);}
      if(!admin||!d.sort)order.push(q,q);
    }
    if(tag){filters.push('c.id IN (SELECT song FROM catalog_tags WHERE tag=?)');args.push(tag);}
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
      if(d.artistId){filters.push('w.artist=?');args.push(label(d.artistId,48));}
    }
    if(admin&&capture)return capture(from,filters.join(' AND '),args);
    const where=from+' WHERE '+filters.join(' AND ');
    const total=one((grouped?'SELECT count(DISTINCT e.work) n':'SELECT count(*) n')+where,...args).n;
    const rank=q&&!(admin&&d.sort)?'lower(c.title)=? DESC,instr(lower(c.title),?)=1 DESC,':'';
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
    if(admin&&d.stats===true){
      result.stats=one('SELECT count(*) AS total,count(*) FILTER(WHERE active=1) AS live,'+
        'count(*) FILTER(WHERE active=0 AND v.trashed=0 AND v.ever_live=0) AS draft,'+
        'count(*) FILTER(WHERE active=0 AND v.trashed=0 AND v.ever_live=1) AS unlisted,count(*) FILTER(WHERE v.trashed=1) AS trash,count(*) FILTER(WHERE '+missing+') AS missing FROM catalog c JOIN catalog_detail v ON v.song=c.id');
    }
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
