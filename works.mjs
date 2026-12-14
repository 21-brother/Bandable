const norm=s=>s.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu,' ');
const suffix=/^(?:指弹|弹唱|木吉他|电吉他|吉他|钢琴|贝斯|贝司|鼓谱|总谱|乐队|原调|原曲|原版|简化|简单|入门|进阶|独奏|双吉他|伴奏|前奏|尾奏|间奏|solo|fingerstyle|acoustic|piano|guitar|bass|drums?)(?:版|谱|编配|改编|版本|教学|谱面|独奏|曲|ver\.?)?$/iu;
export function workTitle(title){
  const name=title.trim();
  if(/串烧|组曲|medley/i.test(name))return name;
  let out=name;
  for(let i=0;i<4;i++){
    const part=out.match(/\s*(?:[（(\[【]([^【】()[\]（）]+)[）)\]】]|\s+[-–—]\s+(.+))$/u);
    if(!part||!part.index||!suffix.test(norm(part[1]||part[2])))break;
    out=out.slice(0,part.index).trim();
  }
  return out||name;
}
const uuid=/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
export function createWorks({db,one,all,run,transaction,check,fail,key,label}){
  // Catalog IDs and media hashes stay stable. Profiles are independent of score annotations.
  transaction(()=>db.exec(`
    CREATE TABLE IF NOT EXISTS artists(id TEXT PRIMARY KEY, name TEXT NOT NULL, matchKey TEXT UNIQUE, mbid TEXT UNIQUE);
    CREATE TABLE IF NOT EXISTS works(id TEXT PRIMARY KEY, artist TEXT NOT NULL REFERENCES artists(id),
      title TEXT NOT NULL, matchKey TEXT, mbid TEXT UNIQUE, info TEXT NOT NULL DEFAULT '{}',
      revision INTEGER NOT NULL DEFAULT 1, curated INTEGER NOT NULL DEFAULT 0, UNIQUE(artist,matchKey));
    CREATE INDEX IF NOT EXISTS works_artist ON works(artist,title);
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
  const artistByName=db.prepare('SELECT id,mbid FROM artists WHERE matchKey=?');
  const artistById=db.prepare('SELECT id,mbid FROM artists WHERE mbid=?');
  const addArtist=db.prepare('INSERT INTO artists(id,name,matchKey,mbid) VALUES(?,?,?,?)');
  function artistFor(name,mbid=null){
    const match=norm(name);
    if(mbid){
      const byId=artistById.get(mbid);
      if(byId)return byId.id;
    }
    const prior=artistByName.get(match);
    if(prior&&(!mbid||prior.mbid===mbid))return prior.id;
    const id=key();
    // An ambiguous name must never attach an external ID to unrelated local songs.
    addArtist.run(id,name,prior?null:match,mbid);
    return id;
  }
  const pending=db.prepare(`SELECT c.id,c.title,c.author,e.manual,w.curated FROM work_pending p
    JOIN catalog c ON c.id=p.score LEFT JOIN editions e ON e.score=c.id LEFT JOIN works w ON w.id=e.work`);
  const find=db.prepare('SELECT id FROM works WHERE artist=? AND matchKey=?');
  const insert=db.prepare('INSERT INTO works(id,artist,title,matchKey) VALUES(?,?,?,?)');
  const connect=db.prepare(`INSERT INTO editions(score,work,manual) VALUES(?,?,?)
    ON CONFLICT(score) DO UPDATE SET work=excluded.work,manual=excluded.manual`);
  const dirty=db.prepare('INSERT OR IGNORE INTO catalog_dirty VALUES(?)');
  const hasPending=db.prepare('SELECT 1 FROM work_pending LIMIT 1');
  function syncPending(){
    for(const c of pending.all()){
      if(c.manual||c.curated)continue;
      if(c.work)run('UPDATE works SET revision=revision+1 WHERE id=?',c.work);
      const artist=artistFor(c.author),title=workTitle(c.title);
      const match=/^(?:待补充|未知|佚名|其他|动漫游戏|原声带|unknown|various artists)$/iu.test(c.author)?null:norm(title);
      let id=match&&find.get(artist,match)?.id;
      if(!id){id=key();insert.run(id,artist,title,match);}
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
      info.searchTags=tags;
      run('UPDATE works SET info=?,revision=revision+1,curated=1 WHERE id=?',JSON.stringify(info),id);
      run('INSERT OR IGNORE INTO catalog_dirty SELECT score FROM editions WHERE work=?',id);
    }
  }
  function prune(){
    db.exec(`DELETE FROM works WHERE NOT EXISTS(SELECT 1 FROM editions WHERE work=works.id);
      DELETE FROM artists WHERE NOT EXISTS(SELECT 1 FROM works WHERE artist=artists.id)`);
  }
  sync();
  function enrich(rows,admin){
    if(!rows.length)return rows;
    const ids=rows.map(r=>r.id);
    const details=all(`SELECT e.score,w.id,w.title,w.revision,w.info,w.mbid,w.curated,a.name artist,
      a.id artistId,a.mbid artistMbid,(SELECT COUNT(*) FROM editions x JOIN catalog c ON c.id=x.score
        WHERE x.work=w.id AND (? OR c.active=1)) versions
      FROM editions e JOIN works w ON e.work=w.id JOIN artists a ON a.id=w.artist
      WHERE e.score IN (`+ids.map(()=>'?').join(',')+')',+admin,...ids);
    const byId=new Map(details.map(({score,info,...entry})=>{
      const {searchTags=[],...visible}=JSON.parse(info);
      return [score,{...entry,...visible,...(admin?{searchTags}:{})}];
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
    let id,affected=0;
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
        const f=data.profile;
        check(f&&typeof f==='object');
        const title=label(f.title,150),name=label(f.artist,100),mbid=external(f.mbid);
        const info={};
        const previous=prior?JSON.parse(prior.info).searchTags:[];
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
        const artistMbid=external(f.artistMbid);
        const existing=prior&&one('SELECT name,mbid FROM artists WHERE id=?',prior.artist);
        const artist=existing&&existing.name===name&&existing.mbid===artistMbid?prior.artist:artistFor(name,artistMbid);
        const match=mode==='edit'&&prior.matchKey!==null&&!one('SELECT 1 FROM works WHERE artist=? AND matchKey=? AND id<>?',artist,norm(title),id)?norm(title):null;
        if(prior)run('UPDATE works SET title=?,artist=?,mbid=?,info=?,matchKey=?,curated=1,revision=revision+1 WHERE id=?',
          title,artist,mbid,JSON.stringify(info),match,id);
        else run('INSERT INTO works(id,title,artist,mbid,info,curated) VALUES(?,?,?,?,?,1)',id,title,artist,mbid,JSON.stringify(info));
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
      prune();
    });
    return {id,affected};
  }
  return {sync,prune,enrich,update,parseTags,importTags};
}
