import {indexTitle,titleKey} from './work-title.mjs';
import {scanArtists,mixedCredit} from './artist-scan.mjs';
import {createHash} from 'node:crypto';

// One canonical artist owns each normalized alias. Never infer aliases from punctuation.
export function createArtistAliases({db,one,all,run,transaction,check,fail,label,norm,parseTags,unknownArtist,sync,prune,artistFor,setGuests}){
  const stored=id=>all('SELECT name FROM artist_aliases WHERE artist=? ORDER BY matchKey',id).map(r=>r.name);
  function list(data){
    const q=data.q?norm(label(data.q,100)):'',offset=data.offset??0;
    check(Number.isSafeInteger(offset)&&offset>=0);
    const rows=all(`SELECT a.id,a.name,a.matchKey,CASE WHEN EXISTS(SELECT 1 FROM artist_aliases WHERE artist=a.id)
        THEN (SELECT count(*) FROM (
          SELECT id FROM works WHERE artist IN (SELECT original FROM artist_members WHERE canonical=a.id)
          UNION SELECT work FROM work_guests WHERE artist IN (SELECT original FROM artist_members WHERE canonical=a.id)))
        ELSE (SELECT count(*) FROM works WHERE artist=a.id)+(SELECT count(*) FROM work_guests WHERE artist=a.id) END songs
      FROM artists a WHERE a.matchKey IS NOT NULL AND NOT EXISTS(SELECT 1 FROM artist_aliases WHERE matchKey=a.matchKey)
      AND (instr(a.matchKey,?) OR EXISTS(SELECT 1 FROM artist_aliases x WHERE x.artist=a.id AND instr(x.matchKey,?)))
      ORDER BY a.matchKey=? DESC, EXISTS(SELECT 1 FROM artist_aliases WHERE artist=a.id) DESC,
        instr(a.matchKey,?)=1 DESC,songs DESC,a.matchKey LIMIT 13 OFFSET ?`,q,q,q,q,offset);
    return {more:rows.length>12,items:rows.slice(0,12).map(({id,name,songs})=>({id,name,songs,aliases:stored(id)}))};
  }
  const worksFor=db.prepare(`SELECT w.*,
    (SELECT count(*) FROM editions e WHERE e.work=w.id) versions,
    (SELECT json_group_array(artist ORDER BY position) FROM work_guests WHERE work=w.id) guests,
    EXISTS(SELECT 1 FROM editions e WHERE e.work=w.id AND e.manual=1) manual,
    CASE WHEN w.curated=1 THEN EXISTS(SELECT 1 FROM editions e JOIN catalog_log l ON l.song=e.score
      WHERE e.work=w.id AND l.operation='work-edit') ELSE 0 END edited
    FROM works w WHERE w.artist=? ORDER BY w.title,w.id`);
  function plan(data,onlyNew=false){
    const artist=one('SELECT * FROM artists WHERE id=?',label(data.artistId,48));
    if(!artist?.matchKey||one('SELECT 1 FROM artist_aliases WHERE matchKey=?',artist.matchKey))fail(409,'艺人已变化，请重新选择主艺人');
    check(!unknownArtist(artist.name),'无法为未知艺人建立别名');
    const before=stored(artist.id);
    if(JSON.stringify(data.previous)!==JSON.stringify(before))fail(409,'艺人别名已变化，请重新选择主艺人');
    check(Array.isArray(data.aliases)&&data.aliases.length<=32,'每位艺人最多 32 个别名');
    const aliases=new Map(),sources=[];
    for(const value of data.aliases){
      const name=label(value,100),k=norm(name);
      check(!/[\x00-\x1f]/u.test(name)&&!unknownArtist(name)&&k!==artist.matchKey,'别名不能是主艺人名、未知艺人或包含控制字符');
      check(!aliases.has(k),'别名重复：'+name);
      const owner=one('SELECT a.name FROM artist_aliases x JOIN artists a ON a.id=x.artist WHERE x.matchKey=? AND x.artist<>?',k,artist.id);
      if(owner)fail(409,name+' 已归属「'+owner.name+'」');
      if(onlyNew&&before.includes(name))continue;
      const source=one('SELECT * FROM artists WHERE matchKey=?',k);
      if(source){
        if(onlyNew&&mixedCredit(name)&&!before.includes(name))fail(409,name+' 疑似合作署名，请先核对歌曲资料');
        if(source.mbid)fail(409,name+' 已关联 MusicBrainz，请核对身份并以该艺人为主艺人');
        if(one('SELECT 1 FROM artist_aliases WHERE artist=?',source.id))fail(409,name+' 已有自己的别名，请先整理该艺人的别名');
        sources.push(source);
      }
      aliases.set(k,name);
    }
    const groups=new Map(),rows=[],changes=[],snapshot=[];
    function load(a){
      const works=worksFor.all(a.id);
      snapshot.push([a,works]);
      return works;
    }
    const similar=new Map();
    function remember(w){
      groups.set(w.matchKey,w);
      indexTitle(similar,w);
    }
    for(const w of load(artist))if(w.matchKey)remember({...w,info:JSON.parse(w.info)});
    let merged=0,moved=0,skipped=0,affected=0;
    const creditChanges=[];
    const coWorks=sources.length?all(`SELECT w.id,w.artist,w.title,w.revision,
      (SELECT count(*) FROM editions WHERE work=w.id) versions,
      (SELECT json_group_array(artist ORDER BY position) FROM work_guests WHERE work=w.id) guests
      FROM works w WHERE w.id IN (SELECT work FROM work_guests WHERE artist IN (${sources.map(()=>'?').join(',')})) ORDER BY w.id`,...sources.map(s=>s.id)):[];
    snapshot.push(coWorks);
    for(const w of coWorks){
      if(sources.some(s=>s.id===w.artist))continue;
      const guests=JSON.parse(w.guests);
      const from=sources.filter(s=>guests.includes(s.id));
      const row={title:w.title,from:from.map(s=>s.name).join('、'),versions:w.versions};
      rows.push(row);
      if(from.length>1||artist.id===w.artist||guests.includes(artist.id)){
        row.reason='合作艺人身份重叠';skipped++;continue;
      }
      creditChanges.push({work:w.id,old:from[0].id});
      moved++;affected+=w.versions;
    }
    for(const source of sources){
      for(const w of load(source)){
        const info=JSON.parse(w.info),target=groups.get(w.matchKey)||similar.get(titleKey(w.title));
        const item={title:w.title,from:source.name,versions:w.versions};
        rows.push(item);
        const guests=JSON.parse(w.guests);
        if(guests.length){
          if(guests.includes(artist.id)||sources.some(s=>guests.includes(s.id))){
            item.reason='合作艺人身份重叠';skipped++;
          }else{
            changes.push({id:w.id});affected+=w.versions;moved++;
          }
          continue;
        }
        // Artist identity is already confirmed. Only a work-to-work merge
        // depends on album metadata, manual grouping or tag compatibility.
        if(!w.matchKey||w.manual||w.edited)item.keep='手动归组或编辑过';
        else if(w.mbid||Object.keys(info).some(k=>k!=='searchTags'))item.keep='有独立歌曲资料';
        else if(target?.manual)item.keep='目标含手动归组';
        let tags;
        if(!item.keep&&target){
          const unique=new Map();
          for(const tag of [...target.info.searchTags||[],...info.searchTags||[]])if(!unique.has(norm(tag)))unique.set(norm(tag),tag);
          try{tags=parseTags([...unique.values()]);}
          catch(e){if(e.status!==400)throw e;item.keep='合并后关联标签超限';}
        }
        affected+=w.versions;
        if(target&&!item.keep){
          merged++;item.to=target.title;
          if(tags.length)target.info.searchTags=tags;
          changes.push({id:w.id,to:target.id,info:JSON.stringify(target.info),curated:w.curated});
        }else{
          moved++;
          if(w.matchKey&&!target)remember({...w,info});
          // A protected same-title work stays independent under the same artist.
          changes.push({id:w.id,detachKey:!!target});
        }
      }
    }
    const token=createHash('sha256').update(JSON.stringify([data.account,before,[...aliases],snapshot,changes,creditChanges])).digest('hex');
    return {artist,aliases,before,changes,creditChanges,summary:{token,merged,moved,skipped,affected,rows}};
  }
  function invalidateArtist(id){
    run(`INSERT OR IGNORE INTO catalog_dirty SELECT score FROM editions WHERE work IN (
      SELECT id FROM works WHERE artist IN (SELECT original FROM artist_members WHERE canonical=?)
      UNION SELECT work FROM work_guests WHERE artist IN (SELECT original FROM artist_members WHERE canonical=?))`,id,id);
  }
  function apply(me,now,{artist,aliases,before,changes,creditChanges,summary}){
    // Removing a name must invalidate the old, still independent works too.
    invalidateArtist(artist.id);
    run('DELETE FROM artist_aliases WHERE artist=?',artist.id);
    for(const [k,name] of aliases)run('INSERT INTO artist_aliases VALUES(?,?,?)',k,name,artist.id);
    const log=db.prepare(`INSERT INTO catalog_log SELECT ?,score,'artist-regroup',?,? FROM editions WHERE work=?`);
    for(const {work,old} of creditChanges){
      run('UPDATE work_guests SET artist=? WHERE work=? AND artist=?',artist.id,work,old);
      run('UPDATE works SET revision=revision+1 WHERE id=?',work);
      run('UPDATE catalog SET revision=revision+1 WHERE id IN (SELECT score FROM editions WHERE work=?)',work);
      log.run(me.id,now,JSON.stringify({guest:old,artist:artist.id}),work);
    }
    for(const {id,to,info,curated,detachKey} of changes){
      log.run(me.id,now,JSON.stringify({from:id,to:to||id,artist:artist.id}),id);
      run('UPDATE catalog SET revision=revision+1 WHERE id IN (SELECT score FROM editions WHERE work=?)',id);
      if(to){
        run('UPDATE editions SET work=? WHERE work=?',to,id);
        run('UPDATE works SET revision=revision+1,info=?,curated=max(curated,?) WHERE id=?',info,curated,to);
      }else run('UPDATE works SET artist=?,matchKey=CASE WHEN ? THEN NULL ELSE matchKey END,revision=revision+1 WHERE id=?',
        artist.id,detachKey?1:0,id);
    }
    invalidateArtist(artist.id);
    const {merged,moved,skipped,affected}=summary;
    run('INSERT INTO artist_alias_log VALUES(?,?,?,?)',me.id,artist.id,now,
      JSON.stringify({name:artist.name,before,after:[...aliases.values()],merged,moved,skipped,affected}));
  }
  function scan(){
    const aliases=new Map();
    for(const {artist,name} of all('SELECT artist,name FROM artist_aliases')){
      if(!aliases.has(artist))aliases.set(artist,[]);
      aliases.get(artist).push(name);
    }
    const rows=all(`WITH credits AS (
        SELECT a.id artist,w.id,w.title,0 guest,EXISTS(SELECT 1 FROM work_guests g WHERE g.work=w.id) collab
          FROM works w JOIN artist_identity a ON a.original=w.artist
        UNION SELECT ga.id,w.id,w.title,1,1 FROM work_guests g JOIN works w ON w.id=g.work
          JOIN artist_identity ga ON ga.original=g.artist JOIN artist_identity a ON a.original=w.artist WHERE ga.id<>a.id)
      SELECT a.id,a.name,a.mbid,w.title,w.guest,w.collab FROM artists a LEFT JOIN credits w ON w.artist=a.id
      WHERE a.matchKey IS NOT NULL AND NOT EXISTS(SELECT 1 FROM artist_aliases WHERE matchKey=a.matchKey)
      ORDER BY a.matchKey,w.id`);
    for(const row of rows)row.aliases=aliases.get(row.id)||[];
    const result=scanArtists(rows,unknownArtist);
    result.works=one('SELECT count(*) total FROM works').total;
    result.artists=one('SELECT count(DISTINCT id) total FROM artist_identity').total;
    return result;
  }
  const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
  function batch(me,data,now){
    const {groups}=data,used=new Set();
    check(Array.isArray(groups)&&groups.length>0&&groups.length<=50,'每批请选择 1 至 50 组');
    function member(id){
      check(!used.has(id),'同一艺人不能重复选择');
      used.add(id);
      const a=one('SELECT * FROM artists WHERE id=?',label(id,48));
      if(!a?.matchKey||mixedCredit(a.name)||one('SELECT 1 FROM artist_aliases WHERE matchKey=?',a.matchKey))
        fail(409,'艺人已变化或含合作署名，请重新扫描');
      return a;
    }
    const plans=groups.map(g=>{
      check(Array.isArray(g?.sources)&&g.sources.length>0&&g.sources.length<=32);
      const artist=member(g.artistId),before=stored(artist.id);
      const aliases=g.sources.map(id=>member(id).name);
      return plan({artistId:artist.id,account:me.id,previous:before,aliases:[...before,...aliases]},true);
    });
    const token=digest(plans.map(p=>p.summary.token));
    const result={token,merged:0,moved:0,affected:0,skipped:0,groups:[]};
    for(const {artist,summary,aliases,before} of plans){
      for(const k of ['merged','moved','affected','skipped'])result[k]+=summary[k];
      result.groups.push({...summary,name:artist.name,added:[...aliases.values()].slice(before.length)});
    }
    // A collaboration may be touched by different selected artist groups.
    const touched=new Set();
    for(const p of plans){
      for(const {id} of p.changes)touched.add(id);
      for(const {work} of p.creditChanges)touched.add(work);
    }
    const count=db.prepare('SELECT count(*) total FROM editions WHERE work=?');
    result.affected=0;
    for(const id of touched)result.affected+=count.get(id).total;
    if(data.op==='batchApply'){
      if(token!==data.token)fail(409,'曲库或选择已变化，请重新预览');
      for(const p of plans)apply(me,now,p);
      prune();
    }
    return result;
  }
  const mixedRows=id=>all(`SELECT w.id,w.title,w.revision,
    (SELECT count(*) FROM editions WHERE work=w.id) versions
    FROM works w WHERE w.artist=? AND NOT EXISTS(SELECT 1 FROM work_guests WHERE work=w.id)
    ORDER BY w.title,w.id`,id);
  function split(me,data,now){
    const source=one('SELECT * FROM artists WHERE id=?',label(data.artistId,48));
    if(!source||!mixedCredit(source.name))fail(409,'合作署名已变化，请重新扫描');
    const items=mixedRows(source.id);
    if(data.op==='mixedWorks')return {items,name:source.name};
    check(!source.mbid&&!stored(source.id).length,'该艺人已有身份资料，请在单首歌曲资料中核对');
    check(Array.isArray(data.works)&&data.works.length&&data.works.length<=300,'每次请选择 1 至 300 首歌曲');
    const selected=new Set(data.works),targets=items.filter(w=>selected.has(w.id));
    if(targets.length!==data.works.length)fail(409,'歌曲归属已变化，请重新扫描');
    check(Array.isArray(data.names)&&data.names.length>=2&&data.names.length<=16,'请按顺序填写 2 至 16 位艺人');
    const ids=new Set();
    const names=data.names.map(value=>{
      const name=label(value,100),match=norm(name);
      check(!unknownArtist(name)&&!/[\x00-\x1f]/u.test(name),'请填写有效的艺人名');
      const artist=one('SELECT id,name FROM artists WHERE id=COALESCE((SELECT artist FROM artist_aliases WHERE matchKey=?),(SELECT id FROM artists WHERE matchKey=?))',match,match);
      const key=artist?.id||'new:'+match;
      check(key!==source.id&&!ids.has(key),'请移除原组合署名或重复艺人：'+name);
      ids.add(key);
      return artist?.name||name;
    });
    const token=digest([me.id,source,targets,names,[...ids]]);
    if(data.op==='splitApply'){
      if(token!==data.token)fail(409,'署名或歌曲已变化，请重新预览');
      const primary=artistFor(names[0]);
      for(const w of targets){
        run('UPDATE works SET artist=?,matchKey=NULL,curated=1,revision=revision+1 WHERE id=?',primary,w.id);
        setGuests(w.id,primary,names.slice(1));
        run('UPDATE catalog SET revision=revision+1 WHERE id IN (SELECT score FROM editions WHERE work=?)',w.id);
        run('INSERT OR IGNORE INTO catalog_dirty SELECT score FROM editions WHERE work=?',w.id);
        run(`INSERT INTO catalog_log SELECT ?,score,'work-credit-split',?,? FROM editions WHERE work=?`,me.id,now,JSON.stringify({from:source.name,names}),w.id);
      }
      prune();
    }
    return {token,names,items:targets,affected:targets.reduce((n,w)=>n+w.versions,0)};
  }
  return (me,data,now)=>{
    if(!me?.admin)fail(403,'仅管理员可维护艺人别名');
    if(data.account!==me.id)fail(409,'账号已变化，请刷新');
    sync();
    if(data.op==='list')return list(data);
    if(data.op==='scan')return scan();
    check(['preview','apply','batchPreview','batchApply','mixedWorks','splitPreview','splitApply'].includes(data.op));
    let result;
    transaction(()=>{
      if(data.op.startsWith('batch')){result=batch(me,data,now);return;}
      if(data.op.startsWith('split')||data.op==='mixedWorks'){result=split(me,data,now);return;}
      const p=plan(data);
      result=p.summary;
      if(data.op==='apply'){
        if(!data.token||data.token!==result.token)fail(409,'曲库或别名已变化，请重新预览');
        apply(me,now,p);prune();
      }
    });
    return result;
  };
}
