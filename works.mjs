import {createArtistAliases} from './artist-aliases.mjs';
const norm=s=>s.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu,' ');
import {workTitle,titleKey,indexTitle,unknownArtist} from './work-title.mjs';
export {workTitle};
const uuid=/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
export function createWorks({db,one,all,run,transaction,check,fail,key,label}){
  // Catalog IDs and media hashes stay stable. Profiles are independent of score annotations.
  transaction(()=>db.exec(`
    CREATE TABLE IF NOT EXISTS artists(id TEXT PRIMARY KEY, name TEXT NOT NULL, matchKey TEXT UNIQUE, mbid TEXT UNIQUE);
    CREATE TABLE IF NOT EXISTS artist_aliases(matchKey TEXT PRIMARY KEY,name TEXT NOT NULL,artist TEXT NOT NULL REFERENCES artists(id));
    CREATE INDEX IF NOT EXISTS aliases_artist ON artist_aliases(artist);
    -- Keep an edited work separate without creating a second public artist.
    -- Resolve only explicit aliases, never identities with an independent MBID.
    CREATE TEMP VIEW IF NOT EXISTS artist_identity AS
      SELECT raw.id original,a.id,a.name,a.mbid FROM artists raw
      LEFT JOIN artist_aliases x ON x.matchKey=raw.matchKey AND raw.mbid IS NULL
      JOIN artists a ON a.id=coalesce(x.artist,raw.id);
    CREATE TEMP VIEW IF NOT EXISTS artist_members AS
      SELECT id canonical,id original FROM artists
      UNION ALL SELECT x.artist,raw.id FROM artist_aliases x
        JOIN artists raw ON raw.matchKey=x.matchKey WHERE raw.mbid IS NULL;
    CREATE TABLE IF NOT EXISTS artist_alias_log(actor TEXT,artist TEXT,at INTEGER,detail TEXT);
    CREATE TABLE IF NOT EXISTS works(id TEXT PRIMARY KEY, artist TEXT NOT NULL REFERENCES artists(id),
      title TEXT NOT NULL, matchKey TEXT, mbid TEXT UNIQUE, info TEXT NOT NULL DEFAULT '{}',
      revision INTEGER NOT NULL DEFAULT 1, curated INTEGER NOT NULL DEFAULT 0, UNIQUE(artist,matchKey));
    CREATE INDEX IF NOT EXISTS works_artist ON works(artist,title);
    CREATE TABLE IF NOT EXISTS work_guests(work TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
      artist TEXT NOT NULL REFERENCES artists(id),position INTEGER NOT NULL,PRIMARY KEY(work,artist),UNIQUE(work,position));
    CREATE INDEX IF NOT EXISTS guest_works ON work_guests(artist,work);
    CREATE TABLE IF NOT EXISTS editions(score TEXT PRIMARY KEY REFERENCES catalog(id) ON DELETE CASCADE,
      work TEXT NOT NULL REFERENCES works(id),manual INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS editions_work ON editions(work,score);
    CREATE TABLE IF NOT EXISTS catalog_dirty(song TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS work_pending(score TEXT PRIMARY KEY);
    CREATE TRIGGER IF NOT EXISTS work_created AFTER INSERT ON catalog BEGIN
      INSERT OR IGNORE INTO work_pending VALUES(new.id); END;
    CREATE TRIGGER IF NOT EXISTS work_renamed AFTER UPDATE OF author,title ON catalog
      WHEN new.title<>old.title OR new.author<>old.author BEGIN
      INSERT OR IGNORE INTO work_pending VALUES(new.id); END;
    INSERT OR IGNORE INTO work_pending SELECT c.id FROM catalog c LEFT JOIN editions e ON c.id=e.score WHERE e.score IS NULL;
  `));
  // Legacy aliases were stored on the work. Keep them searchable, never send them to browsers as public metadata.
  function parseTags(input){
    if(input===undefined)return [];
    const values=Array.isArray(input)?input:[input];
    check(values.length<=64&&values.every(v=>typeof v==='string'&&v.length<=2048),'关联标签格式无效');
    const list=new Map();
    for(const part of values.flatMap(v=>v.split(/[,，;；\r\n]+/u))){
      const value=part.trim().replace(/\s+/gu,' ');
      if(!value)continue;
      check(value.length<=150&&!/[\x00-\x1f]/.test(value),'每个关联标签最多 150 个字符');
      const k=norm(value);
      if(!list.has(k))list.set(k,value);
    }
    check(list.size<=64&&[...list.values()].join(',').length<=2048,'每首歌最多 64 个关联标签，共 2048 个字符');
    return [...list.values()];
  }
  if(!one("SELECT 1 FROM sqlite_master WHERE name='catalog_search_tags_v1'")){
    transaction(()=>{
      for(const row of all("SELECT id,info FROM works WHERE json_extract(info,'$.alias') IS NOT NULL")){
        const info=JSON.parse(row.info);
        info.searchTags=parseTags(info.alias);
        delete info.alias;
        run('UPDATE works SET info=?,revision=revision+1 WHERE id=?',JSON.stringify(info),row.id);
      }
      db.exec('INSERT OR IGNORE INTO catalog_dirty SELECT id FROM catalog; CREATE TABLE catalog_search_tags_v1(version INTEGER)');
    });
  }
  const aliasByName=db.prepare('SELECT artist id FROM artist_aliases WHERE matchKey=?');
  const artistByName=db.prepare('SELECT id,mbid FROM artists WHERE matchKey=?');
  const artistById=db.prepare('SELECT id,mbid FROM artists WHERE mbid=?');
  const addArtist=db.prepare('INSERT INTO artists(id,name,matchKey,mbid) VALUES(?,?,?,?)');
  function artistFor(name,mbid=null){
    const match=norm(name);
    if(mbid){
      const byId=artistById.get(mbid);
      if(byId)return byId.id;
    }
    if(!mbid){
      const alias=aliasByName.get(match);
      if(alias)return alias.id;
    }
    const prior=artistByName.get(match);
    if(prior&&(!mbid||prior.mbid===mbid))return prior.id;
    const id=key();
    // An ambiguous name must never attach an external ID to unrelated local songs.
    addArtist.run(id,name,prior?null:match,mbid);
    return id;
  }
  function setGuests(work,primary,names){
    check(Array.isArray(names)&&names.length<=15,'最多添加 15 位合作艺人');
    const ids=new Set([primary]);
    run('DELETE FROM work_guests WHERE work=?',work);
    for(const name of names){
      const value=label(name,100);
      check(!unknownArtist(value)&&!/[\x00-\x1f]/u.test(value),'请填写有效的合作艺人');
      const id=artistFor(value);
      check(!ids.has(id),'主艺人、合作艺人或别名重复：'+value);
      ids.add(id);
      run('INSERT INTO work_guests VALUES(?,?,?)',work,id,ids.size-1);
    }
  }
  const pending=db.prepare(`SELECT c.id,c.title,c.author,e.work,e.manual,w.curated,w.title workTitle FROM work_pending p
    JOIN catalog c ON c.id=p.score LEFT JOIN editions e ON e.score=c.id LEFT JOIN works w ON w.id=e.work`);
  const find=db.prepare('SELECT id FROM works WHERE artist=? AND matchKey=?');
  const insert=db.prepare('INSERT INTO works(id,artist,title,matchKey) VALUES(?,?,?,?)');
  const connect=db.prepare(`INSERT INTO editions(score,work,manual) VALUES(?,?,?)
    ON CONFLICT(score) DO UPDATE SET work=excluded.work,manual=excluded.manual`);
  const dirty=db.prepare('INSERT OR IGNORE INTO catalog_dirty VALUES(?)');
  const hasPending=db.prepare('SELECT 1 FROM work_pending LIMIT 1');
  // Only automatically-created, unassigned singletons are eligible. A manual
  // split also has a null matchKey, but its edition carries manual=1.
  const unassigned=db.prepare(`SELECT a.name FROM editions e JOIN works w ON w.id=e.work
    JOIN artists a ON a.id=w.artist WHERE e.score=? AND e.manual=0 AND w.matchKey IS NULL
    AND NOT EXISTS(SELECT 1 FROM work_guests WHERE work=w.id)
    AND NOT EXISTS(SELECT 1 FROM editions x WHERE x.work=w.id AND x.score<>e.score)`);
  function fillsArtist(score,name){
    if(unknownArtist(name))return false;
    const prev=unassigned.get(score);
    return !!prev&&unknownArtist(prev.name);
  }
  // A credit corrected before 0.20.1 can still be missing its match key.
  // Reuse only an unambiguous, credited root; never adopt a manual split.
  const oldRoots=db.prepare(`SELECT w.id FROM works w WHERE artist=? AND title=? AND matchKey IS NULL
    AND w.id<>? AND NOT EXISTS(SELECT 1 FROM work_guests WHERE work=w.id)
    AND EXISTS(SELECT 1 FROM editions e JOIN catalog_log l ON l.song=e.score
      WHERE e.work=w.id AND e.manual=0 AND l.operation='credits'
        AND json_valid(l.detail) AND json_extract(l.detail,'$.artist') IS NOT NULL)
    LIMIT 2`);
  // Keep exact keys intact for older databases and explicit splits. Build a
  // secondary index lazily per artist and only for this transaction.
  const eligible=db.prepare('SELECT id,title FROM works WHERE artist=? AND matchKey IS NOT NULL');
  function lookup(artist,title,match,exclude='',cache=new Map()){
    if(!match)return null;
    const current=find.get(artist,match);
    if(current)return current.id;
    if(!cache.has(artist)){
      const index=new Map();
      for(const w of eligible.iterate(artist))indexTitle(index,w);
      cache.set(artist,index);
    }
    const index=cache.get(artist),similar=index.get(titleKey(title));
    if(similar&&similar.id!==exclude)return similar.id;
    const legacy=oldRoots.all(artist,title,exclude);
    if(legacy.length!==1)return null;
    run('UPDATE works SET matchKey=? WHERE id=?',match,legacy[0].id);
    indexTitle(index,{id:legacy[0].id,title});
    return legacy[0].id;
  }
  function completeArtist(score,source,artist,title,actor,at){
    const match=norm(title),other=lookup(artist,title,match,source);
    if(!other||other===source){
      run('UPDATE works SET artist=?,matchKey=?,revision=revision+1 WHERE id=?',artist,match,source);
      dirty.run(score);
      return {id:source,grouping:'indexed'};
    }
    return mergeWork(source,other,artist,actor,at,'credit-regroup');
  }
  // Explicit splits are intentional even when both works have the same title.
  const splitLog=db.prepare(`SELECT 1 FROM editions e JOIN catalog_log l ON l.song=e.score
    WHERE e.work=? AND l.operation='work-split' AND json_valid(l.detail)
    AND json_extract(l.detail,'$.to')=e.work LIMIT 1`);
  function renameTarget(source,artist,title){
    const match=norm(title),normalized=titleKey(title);
    // Older credit edits may have left a null key. Check actual titles too,
    // only within this artist, and never guess between competing works.
    const candidates=all(`SELECT id,title FROM works w WHERE artist IN (SELECT original FROM artist_members WHERE canonical=?) AND id<>?
      AND NOT EXISTS(SELECT 1 FROM work_guests WHERE work=w.id)`,artist,source)
      .filter(w=>titleKey(w.title)===normalized);
    const other=candidates[0]?.id;
    const owner=find.get(artist,match)?.id;
    if(candidates.length>1||splitLog.get(source)||(other&&splitLog.get(other))||
      (owner&&owner!==source&&owner!==other))return {grouping:'conflict'};
    return other?{other,artist,match}:{grouping:'indexed',match};
  }
  function mergeWork(source,other,artist,actor,at,operation){
    const from=one('SELECT info,mbid FROM works WHERE id=?',source);
    const to=one('SELECT info,mbid FROM works WHERE id=?',other);
    const a=JSON.parse(from.info),b=JSON.parse(to.info);
    let conflict=!!(from.mbid&&to.mbid&&from.mbid!==to.mbid);
    for(const [field,value] of Object.entries(a)){
      if(field==='searchTags')continue;
      if(b[field]===undefined)b[field]=value;
      else if(norm(String(value))!==norm(String(b[field])))conflict=true;
    }
    if(!conflict&&a.searchTags?.length){
      const tags=new Map();
      for(const v of [...(b.searchTags||[]),...a.searchTags])if(!tags.has(norm(v)))tags.set(norm(v),v);
      try{b.searchTags=parseTags([...tags.values()]);}
      catch(err){if(err.status!==400)throw err;conflict=true;}
    }
    if(conflict){
      run('UPDATE works SET artist=?,matchKey=NULL,revision=revision+1 WHERE id=?',artist,source);
      run('INSERT OR IGNORE INTO catalog_dirty SELECT score FROM editions WHERE work=?',source);
      return {id:source,grouping:'conflict'};
    }
    if(from.mbid)run('UPDATE works SET mbid=NULL WHERE id=?',source);
    run('UPDATE works SET mbid=coalesce(mbid,?),info=?,revision=revision+1,curated=1 WHERE id=?',
      from.mbid,JSON.stringify(b),other);
    run('INSERT INTO catalog_log SELECT ?,score,?,?,? FROM editions WHERE work=?',
      actor,operation,at,JSON.stringify({from:source,to:other}),source);
    run('UPDATE editions SET work=? WHERE work=?',other,source);
    run('INSERT OR IGNORE INTO catalog_dirty SELECT score FROM editions WHERE work=?',other);
    return {id:other,grouping:'merged'};
  }
  function syncPending(){
    const cache=new Map();
    for(const c of pending.all()){
      if(c.manual)continue;
      if(c.work&&fillsArtist(c.id,c.author)){
        const title=c.curated?c.workTitle:workTitle(c.title);
        if(title!==c.workTitle)run('UPDATE works SET title=? WHERE id=?',title,c.work);
        const artist=artistFor(c.author);
        completeArtist(c.id,c.work,artist,title,null,Date.now());
        cache.delete(artist);
        continue;
      }
      if(c.curated)continue;
      if(c.work)run('UPDATE works SET revision=revision+1 WHERE id=?',c.work);
      const artist=artistFor(c.author),title=workTitle(c.title);
      const match=unknownArtist(c.author)?null:norm(title);
      let id=lookup(artist,title,match,'',cache);
      if(!id){
        id=key();insert.run(id,artist,title,match);
        if(match)indexTitle(cache.get(artist),{id,title});
      }
      else run('UPDATE works SET revision=revision+1 WHERE id=?',id);
      connect.run(c.id,id,0);dirty.run(c.id);
    }
    db.exec('DELETE FROM work_pending');
    prune();
  }
  function sync(){
    if(hasPending.get())transaction(syncPending);
  }
  // Called inside the import transaction, after catalog rows have been inserted.
  function importTags(items){
    if(!items.some(r=>r.searchTags.length))return;
    if(hasPending.get())syncPending();
    const groups=new Map();
    for(const r of items){
      if(!r.searchTags.length)continue;
      const {work}=one('SELECT work FROM editions WHERE score=?',r.id);
      if(!groups.has(work))groups.set(work,[]);
      groups.get(work).push(...r.searchTags);
    }
    for(const [id,values] of groups){
      const info=JSON.parse(one('SELECT info FROM works WHERE id=?',id).info);
      const before=info.searchTags||[];
      const unique=new Map();
      for(const tag of [...before,...values])if(!unique.has(norm(tag)))unique.set(norm(tag),tag);
      const tags=parseTags([...unique.values()]);
      if(tags.length===before.length)continue;
      saveTags(id,info,tags);
    }
  }
  function saveTags(id,info,tags){
    info.searchTags=tags;
    run('UPDATE works SET info=?,revision=revision+1,curated=1 WHERE id=?',JSON.stringify(info),id);
    run('INSERT OR IGNORE INTO catalog_dirty SELECT score FROM editions WHERE work=?',id);
  }
  // Batch additions and removals are idempotent across editions of one song.
  const readWork=db.prepare('SELECT w.id,w.info FROM editions e JOIN works w ON w.id=e.work WHERE e.score=?');
  function editTags(score,change){
    const work=readWork.get(score);
    if(!work)fail(409,'曲谱归属已变化，请刷新后重试');
    const info=JSON.parse(work.info),before=info.searchTags||[];
    const values=new Map(before.map(tag=>[norm(tag),tag]));
    for(const tag of change.remove)values.delete(norm(tag));
    for(const tag of change.add)if(!values.has(norm(tag)))values.set(norm(tag),tag);
    const after=parseTags([...values.values()]);
    if(JSON.stringify(before)===JSON.stringify(after))return null;
    saveTags(work.id,info,after);
    return [before,after];
  }
  function tagPatch(patch){
    if(!('addSearchTags' in patch||'removeSearchTags' in patch))return null;
    const add=parseTags(patch.addSearchTags),remove=parseTags(patch.removeSearchTags);
    check(add.length||remove.length,'请输入要修改的关联标签');
    const removed=new Set(remove.map(norm));
    check(!add.some(tag=>removed.has(norm(tag))),'同一关联标签不能同时追加和移除');
    return {add,remove};
  }
  function prune(){
    db.exec(`DELETE FROM work_guests WHERE NOT EXISTS(SELECT 1 FROM editions WHERE work=work_guests.work);
      DELETE FROM works WHERE NOT EXISTS(SELECT 1 FROM editions WHERE work=works.id);
      DELETE FROM artists WHERE NOT EXISTS(SELECT 1 FROM works WHERE artist=artists.id)
        AND NOT EXISTS(SELECT 1 FROM artist_aliases WHERE artist=artists.id)
        AND NOT EXISTS(SELECT 1 FROM work_guests WHERE artist=artists.id)`);
  }
  sync();
  function enrich(rows,admin){
    if(!rows.length)return rows;
    const ids=rows.map(r=>r.id);
    const details=all(`SELECT e.score,w.id,w.title,w.revision,w.info,w.mbid,w.curated,a.name artist,
      a.id artistId,a.mbid artistMbid,
      (SELECT json_group_array(json_object('id',ga.id,'name',ga.name,'mbid',ga.mbid) ORDER BY g.position)
        FROM work_guests g JOIN artist_identity ga ON ga.original=g.artist WHERE g.work=w.id) guests,
      (SELECT COUNT(*) FROM editions x JOIN catalog c ON c.id=x.score
        WHERE x.work=w.id AND (? OR c.active=1)) versions
      FROM editions e JOIN works w ON e.work=w.id JOIN artist_identity a ON a.original=w.artist
      WHERE e.score IN (`+ids.map(()=>'?').join(',')+')',+admin,...ids);
    const byId=new Map(details.map(({score,info,...entry})=>{
      const {searchTags=[],...visible}=JSON.parse(info);
      const guests=JSON.parse(entry.guests);
      const artists=[{id:entry.artistId,name:entry.artist,mbid:entry.artistMbid}];
      for(const guest of guests)if(!artists.some(a=>a.id===guest.id))artists.push(guest);
      delete entry.guests;
      return [score,{...entry,...visible,artists,...(admin?{searchTags}:{})}];
    }));
    return rows.map(row=>({...row,work:byId.get(row.id)}));
  }
  const text=(s,n)=>s==null||s===''?'':label(s,n);
  function external(value){
    if(!value)return null;
    check(typeof value==='string'&&uuid.test(value),'MusicBrainz 编号格式不正确');
    return value.toLowerCase();
  }
  function update(me,data,now,onSave){
    if(!me?.admin)fail(403,'仅管理员可维护歌曲资料');
    if(me.id!==data.account)fail(409,'账号已变化，请刷新');
    const {mode,items}=data;
    check(['edit','move','split'].includes(mode));
    check(Array.isArray(items)&&items.length>=1&&items.length<=100&&new Set(items.map(r=>r?.id)).size===items.length);
    sync();
    let id,affected=0,fill=null,rename,grouping;
    transaction(()=>{
      const refs=items.map(r=>{
        const c=one('SELECT c.revision,e.work FROM catalog c JOIN editions e ON e.score=c.id WHERE c.id=?',label(r?.id,100));
        if(!c||c.revision!==r.revision)fail(409,'曲谱已变化，请刷新后重选');
        return {...c,id:r.id};
      });
      const prior=mode==='split'?null:one('SELECT * FROM works WHERE id=?',label(data.workId,48));
      if(mode!=='split'&&(!prior||prior.revision!==data.revision))fail(409,'歌曲资料已变化，请刷新后重试');
      id=prior?.id||key();
      let targets=refs;
      if(mode==='edit'){
        check(refs.length===1&&refs[0].work===id,'请选择这首歌的曲谱');
        targets=all('SELECT score id FROM editions WHERE work=?',id);
      }
      if(mode!=='move'){
        check(data.profile&&typeof data.profile==='object');
        const title=label(data.profile.title,150),name=label(data.profile.artist,100);
        const changingTitle=prior&&prior.title!==title;
        const {searchTags:previous,...saved}=prior?JSON.parse(prior.info):{};
        // A title-only API edit must not drop credits or hide a metadata conflict.
        const f=changingTitle?{...saved,mbid:prior.mbid,...data.profile}:data.profile;
        const mbid=external(f.mbid),info={};
        const tags=parseTags(f.searchTags!==undefined?f.searchTags:f.alias!==undefined?f.alias:previous);
        if(tags.length)info.searchTags=tags;
        for(const k of ['album','composer','lyricist','arranger','genre','year','tonic']){
          const value=text(f[k],k==='year'?4:k==='tonic'?24:150);
          if(value)info[k]=value;
        }
        if(info.year)check(/^\d{4}$/.test(info.year),'请填写四位发行年份');
        if(f.bpm!=null&&f.bpm!==''){
          check(Number.isInteger(f.bpm)&&f.bpm>=1&&f.bpm<=1000,'原曲速度超出范围');
          info.bpm=f.bpm;
        }
        if(f.recordingMbid)info.recordingMbid=external(f.recordingMbid);
        if(mbid&&one('SELECT 1 FROM works WHERE mbid=? AND id<>?',mbid,id))fail(409,'该作品编号已关联，请用「归入已有歌曲」');
        const existing=prior&&one('SELECT id,name,mbid FROM artist_identity WHERE original=?',prior.artist);
        const artistMbid=changingTitle&&existing.name===name&&f.artistMbid===undefined?existing.mbid:external(f.artistMbid);
        const sameArtist=existing&&existing.name===name&&existing.mbid===artistMbid;
        // Editing an album must not silently reassign a protected work or guest.
        const priorGuests=prior?all('SELECT a.id,a.name FROM work_guests g JOIN artist_identity a ON a.original=g.artist WHERE g.work=? ORDER BY g.position',id):[];
        const displayed=[...new Set(priorGuests.filter(a=>a.id!==existing.id).map(a=>a.name))];
        const guests=f.guests===undefined?displayed:f.guests;
        check(Array.isArray(guests),'请逐行填写合作艺人');
        const keepGuests=sameArtist&&JSON.stringify(guests)===JSON.stringify(displayed);
        const artist=sameArtist?(changingTitle&&!priorGuests.length?existing.id:prior.artist):artistFor(name,artistMbid);
        const hasGuests=keepGuests?priorGuests.length:guests.length;
        if(prior&&!hasGuests&&fillsArtist(refs[0].id,name))fill={artist,title,name};
        let match=null;
        if(prior&&!unknownArtist(name)&&!hasGuests){
          if(changingTitle&&!priorGuests.length){
            rename=renameTarget(id,artist,title);
            grouping=rename.grouping;
            if(grouping==='indexed')match=rename.match;
          }else if(!fill&&(prior.matchKey!==null||priorGuests.length>0)&&!one('SELECT 1 FROM works WHERE artist=? AND matchKey=? AND id<>?',artist,norm(title),id)){
            match=norm(title);
          }
        }
        if(prior)run('UPDATE works SET title=?,artist=?,mbid=?,info=?,matchKey=?,curated=1,revision=revision+1 WHERE id=?',
          title,artist,mbid,JSON.stringify(info),match,id);
        else run('INSERT INTO works(id,title,artist,mbid,info,curated) VALUES(?,?,?,?,?,1)',id,title,artist,mbid,JSON.stringify(info));
        if(!keepGuests)setGuests(id,artist,guests);
      }
      if(mode!=='edit'){
        // Invalidate stale shared edits when versions arrive or leave.
        for(const old of new Set([...refs.map(r=>r.work),...(prior?[id]:[])]))run('UPDATE works SET revision=revision+1 WHERE id=?',old);
      }
      for(const target of targets){
        if(mode!=='edit')connect.run(target.id,id,1);
        run('UPDATE catalog SET revision=revision+1 WHERE id=?',target.id);
        dirty.run(target.id);
        run('INSERT INTO catalog_log VALUES(?,?,?,?,?)',me.id,target.id,'work-'+mode,now,JSON.stringify({from:target.work||id,to:id}));
        affected++;
      }
      onSave?.();
      if(fill){
        const score=refs[0].id;
        // Keep real printed credits, but don't leave an empty placeholder behind.
        if(unknownArtist(one('SELECT author FROM catalog WHERE id=?',score).author))
          run('UPDATE catalog SET author=? WHERE id=?',fill.name,score);
        if(!rename){
          const result=completeArtist(score,id,fill.artist,fill.title,me.id,now);
          id=result.id;grouping=result.grouping;
        }
      }
      if(rename?.other){
        const result=mergeWork(id,rename.other,rename.artist,me.id,now,'title-regroup');
        id=result.id;grouping=result.grouping;
        if(grouping==='merged')run('UPDATE works SET artist=?,matchKey=? WHERE id=?',rename.artist,rename.match,id);
      }
      prune();
    });
    return {id,affected,...(grouping?{grouping}:{})};
  }
  const aliases=createArtistAliases({db,one,all,run,transaction,check,fail,label,norm,parseTags,unknownArtist,sync,prune,artistFor,setGuests});
  return {sync,prune,enrich,update,parseTags,importTags,editTags,tagPatch,aliases,fillsArtist};
}
