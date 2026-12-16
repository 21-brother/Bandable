import {versionLabel} from './work-title.mjs';
import {createCatalogBulk} from './catalog-bulk.mjs';
import {createRegrading} from './regrade.mjs';
import {createWorks} from './works.mjs';
import {catalogSearch} from './search.mjs';
import {validateScore} from './safety.mjs';
export {validateScore};
// Both library entries and personal uploads share the content-addressed media store.
// A public ID never changes bytes: recordings and annotations refer to that exact score.
export function createCatalog({access,db,one,all,run,transaction,fail,check,label,key,hash,media,cleanup,rater}){
  db.exec(`
    CREATE TABLE IF NOT EXISTS catalog(
      id TEXT PRIMARY KEY,sha TEXT UNIQUE NOT NULL REFERENCES score_bytes(sha),ext TEXT NOT NULL,
      title TEXT NOT NULL,author TEXT NOT NULL,instrument TEXT NOT NULL,source TEXT NOT NULL,
      difficulty INTEGER NOT NULL,bpm INTEGER,tracks INTEGER,tags TEXT NOT NULL,
      active INTEGER NOT NULL,priority INTEGER NOT NULL,revision INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE IF NOT EXISTS catalog_picks(
      position INTEGER PRIMARY KEY CHECK(position BETWEEN 1 AND 9),
      song TEXT UNIQUE NOT NULL REFERENCES catalog(id) ON DELETE CASCADE);
    CREATE TRIGGER IF NOT EXISTS catalog_unpick AFTER UPDATE OF active ON catalog
      WHEN new.active=0 BEGIN DELETE FROM catalog_picks WHERE song=new.id; END;
    CREATE INDEX IF NOT EXISTS catalog_rank ON catalog(active,priority);
    CREATE TABLE IF NOT EXISTS cloud_scores(
      uid TEXT REFERENCES users(id),song TEXT NOT NULL,created INTEGER NOT NULL,PRIMARY KEY(uid,song));
    CREATE INDEX IF NOT EXISTS cloud_song ON cloud_scores(song);
    CREATE TABLE IF NOT EXISTS catalog_log(actor TEXT,song TEXT,operation TEXT,at INTEGER,detail TEXT);
    CREATE INDEX IF NOT EXISTS catalog_log_song ON catalog_log(song,at);
    CREATE INDEX IF NOT EXISTS catalog_names ON catalog(lower(title),lower(author));
    CREATE INDEX IF NOT EXISTS entry_song ON entries(song);
    CREATE INDEX IF NOT EXISTS band_song ON scores(song);
    CREATE INDEX IF NOT EXISTS member_user ON members(uid);
    CREATE INDEX IF NOT EXISTS session_expiry ON sessions(until);
  `);
  transaction(()=>{
    db.exec(`CREATE TABLE IF NOT EXISTS catalog_detail(
      song TEXT PRIMARY KEY REFERENCES catalog(id) ON DELETE CASCADE,trashed INTEGER NOT NULL DEFAULT 0,
      version TEXT NOT NULL DEFAULT '',arranger TEXT NOT NULL DEFAULT '',transcriber TEXT NOT NULL DEFAULT '',
      added INTEGER NOT NULL DEFAULT 0, clicks INTEGER NOT NULL DEFAULT 0);
      INSERT OR IGNORE INTO catalog_detail(song,added) SELECT c.id,
        COALESCE((SELECT min(at) FROM catalog_log WHERE song=c.id AND operation IN ('import','create','approve')),0) FROM catalog c;`);
    // Permanent deletion ends a publication history, even if the same ID is imported again.
    if(!one("SELECT 1 FROM pragma_table_info('catalog_detail') WHERE name='ever_live'")){
      db.exec(`ALTER TABLE catalog_detail ADD COLUMN ever_live INTEGER NOT NULL DEFAULT 0;
        UPDATE catalog_detail AS v SET ever_live=1
        WHERE song IN (SELECT id FROM catalog WHERE active=1) OR EXISTS(
          SELECT 1 FROM catalog_log l WHERE l.song=v.song AND l.rowid>COALESCE(
            (SELECT max(d.rowid) FROM catalog_log d WHERE d.song=v.song AND d.operation='delete'),0)
          AND (l.operation IN ('publish','hide','approve','feature') OR
            CASE WHEN json_valid(l.detail) THEN
              json_extract(l.detail,'$.active')=1 OR
              1 IN (json_extract(l.detail,'$.detail.active[0]'),json_extract(l.detail,'$.detail.active[1]')) OR
              'live' IN (json_extract(l.detail,'$.detail.state[0]'),json_extract(l.detail,'$.detail.state[1]'))
            END));
        DROP TRIGGER IF EXISTS catalog_profile;`);
    }
    db.exec(`CREATE TRIGGER IF NOT EXISTS catalog_profile AFTER INSERT ON catalog BEGIN
        INSERT INTO catalog_detail(song,added,ever_live) VALUES(new.id,unixepoch('subsec')*1000,new.active); END;
      CREATE TRIGGER IF NOT EXISTS catalog_published AFTER UPDATE OF active ON catalog
        WHEN new.active=1 AND old.active=0 BEGIN
        UPDATE catalog_detail SET ever_live=1 WHERE song=new.id AND ever_live=0; END;`);
    if(!one("SELECT 1 FROM sqlite_master WHERE name='playlist_migrated'")){
      db.exec(`INSERT OR IGNORE INTO cloud_scores
        SELECT o.uid,c.id,0 FROM organizers o,json_each(o.body,'$.groups') g,json_each(g.value,'$.ids') i
        JOIN catalog c ON c.id=i.value;
        CREATE TABLE playlist_migrated(version INTEGER);`);
    }
  });
  const ratings=createRegrading({db,one,run,transaction,hash,media,rater,check,fail});
  const creditKeys=['version','arranger','transcriber'];
  const detailRow=db.prepare('SELECT * FROM catalog_detail WHERE song=?');
  const details=id=>detailRow.get(id);
  function credits(id,data){
    const old=details(id);
    const values=creditKeys.map(k=>data[k]===undefined?old[k]:labelOrEmpty(data[k],100));
    if(creditKeys.some((k,i)=>values[i]!==old[k])){
      run('UPDATE catalog_detail SET version=?,arranger=?,transcriber=? WHERE song=?',...values,id);
      run('INSERT OR IGNORE INTO catalog_dirty VALUES(?)',id);
    }
  }
  function store(raw,ext,sha){
    const existing=one('SELECT extension FROM score_bytes WHERE sha=?',sha);
    const saved=media.put('scores',raw,existing?.extension||ext,sha);
    run('INSERT OR IGNORE INTO score_bytes VALUES(?,?,?)',sha,saved.size,saved.extension);
  }
  const catalogRow=db.prepare('SELECT * FROM catalog WHERE id=?');
  const get=id=>catalogRow.get(id);
  const visible=id=>!!one('SELECT 1 FROM catalog WHERE id=? AND active=1',id);
  const stateOf=(active,trashed,everLive)=>trashed?'trash':active?'live':everLive?'unlisted':'draft';
  const meta=({source,...r},staff=false)=>{
    const {trashed,ever_live,version,arranger,transcriber,added,clicks}=details(r.id);
    return {...r,...(staff?{source,rating:ratings.info(r.id)}:{}),version,arranger,transcriber,added,clicks,
      state:stateOf(r.active,trashed,ever_live),unavailable:!!trashed,catalog:true,filename:r.title+'.'+r.ext};
  };
  const canOpen=(uid,id)=>!!one(`SELECT 1 FROM catalog c JOIN catalog_detail d ON c.id=d.song WHERE c.id=? AND d.trashed=0
    AND (c.active=1 OR EXISTS(SELECT 1 FROM cloud_scores WHERE song=c.id AND uid=?))`,id,uid);

  const works=createWorks({db,one,all,run,transaction,check,fail,key,label});
  const query=catalogSearch({db,one,all,transaction,check,label,meta,works});
  const bulk=createCatalogBulk({db,one,all,check,fail,key,query,ratings,batch,validatePatch,refreshIndex:query.refreshIndex});
  function picks(){
    return all(`SELECT c.* FROM catalog_picks p JOIN catalog c ON p.song=c.id
      JOIN catalog_detail d ON c.id=d.song WHERE c.active=1 AND d.trashed=0 ORDER BY p.position`).map(r=>meta(r));
  }
  const pickKey=rows=>hash(Buffer.from(JSON.stringify(rows.map(r=>[r.id,r.revision]))));
  function browse(data,staff=false){
    const result=query(data,staff);
    // Count only this page; a grouped song may have several arrangements.
    if(!staff&&result.items.length){
      const grouped=data.groupWorks===true;
      const ids=result.items.map(s=>grouped?s.work.id:s.id);
      const field=grouped?'e.work':'c.id';
      const counts=all(`SELECT ${field} AS target,count(*) AS n FROM catalog c
        ${grouped?'JOIN editions e ON e.score=c.id':''}
        JOIN live_editions p ON p.sha=c.sha
        WHERE c.active=1 AND ${field} IN (${ids.map(()=>'?').join(',')})
        GROUP BY ${field}`,...ids);
      const index=new Map(counts.map(r=>[r.target,r.n]));
      result.items.forEach((s,i)=>{if(index.has(ids[i]))s.editionCount=index.get(ids[i]);});
    }
    if(staff&&data.stats===true)result.ratingStatus=ratings.summary();
    if(data.featured===true){
      result.featured=picks();
      if(staff)result.featureKey=pickKey(result.featured);
    }
    return result;
  }
  function setPicks(me,{account,featureKey,items},now){
    check(account===me.id&&Array.isArray(items)&&items.length<=9,'精选最多 9 份，请核对账号');
    const ids=items.map(r=>label(r?.id,120));
    check(new Set(ids).size===ids.length,'请勿重复选择同一份曲谱');
    transaction(()=>{
      const before=picks();
      if(featureKey!==pickKey(before))fail(409,'精选已更改，请重新打开精选管理');
      for(const {id,revision} of items){
        const row=get(id);
        if(!row?.active||row.revision!==revision||details(id).trashed)fail(409,'曲谱已变更或下架，请重新打开精选管理');
      }
      run('DELETE FROM catalog_picks');
      ids.forEach((id,i)=>run('INSERT INTO catalog_picks(position,song) VALUES(?,?)',i+1,id));
      for(const id of new Set([...before.map(x=>x.id),...ids])){
        const from=before.findIndex(x=>x.id===id)+1,to=ids.indexOf(id)+1;
        if(from!==to)run('INSERT INTO catalog_log VALUES(?,?,?,?,?)',me.id,id,'feature',now,JSON.stringify({from,to}));
      }
    });
    return {featured:picks()};
  }
  function labelOrEmpty(value,n){return value==null||value===''?'':label(value,n);}
  function scoreTags(value){
    const seen=new Map();
    for(const part of labelOrEmpty(value,150).split(/[,，、;；\n]+/)){
      const tag=part.trim().replace(/^[#＃]+/u,'').trim(),id=tag.normalize('NFKC').toLowerCase();
      if(tag&&!seen.has(id))seen.set(id,tag);
    }
    return [...seen.values()].join(',');
  }
  function fields(data){
    const title=label(data.title,150),author=label(data.author,100),instrument=label(data.instrument,24),
      source=label(data.source,100),tags=scoreTags(data.tags);
    const {difficulty=0}=data;
    check(Number.isInteger(difficulty)&&difficulty>=0&&difficulty<=5);
    check(['乐队合奏','木吉他','电吉他','钢琴','贝斯','鼓','其他'].includes(instrument));
    return {title,author,instrument,source,difficulty,tags};
  }
  function incomplete({author,source}){
    return author==='待补充'||source==='手动导入'||source==='待补充';
  }
  async function importPack(me,options,raw,now,{rate,guard}){
    const {preview,publish,confirmed}=options;
    check(typeof preview==='boolean'&&typeof publish==='boolean','请选择导入方式');
    if(!preview&&publish)check(confirmed===true,'请先确认上架授权');
    const pack=JSON.parse(raw.toString('utf8'));
    check(pack?.format==='riffroom-library'&&Array.isArray(pack.items)&&pack.items.length>0&&pack.items.length<=100,'请选择含 1 至 100 首曲谱的曲库包');
    const ids=new Map(),seen=new Set(),rows=[],pending=[],updates=[];
    const refresh=options.refreshTags===true;
    if(refresh)check(!preview&&me.id===options.account,'请先核对当前管理员账号');
    let total=0;
    const checked=[];
    for(const item of pack.items){
      check(item&&typeof item==='object'&&typeof item.file==='string'&&typeof item.ext==='string','曲库包缺少原件或格式');
      const info=fields(item);
      for(const k of creditKeys)info[k]=labelOrEmpty(item[k],100);
      const {ext,bpm=null,tracks=null}=item;
      check(bpm===null||Number.isInteger(bpm)&&bpm>=1&&bpm<=1000,'无效速度');
      check(tracks===null||Number.isInteger(tracks)&&tracks>=1&&tracks<=4096,'无效轨道数');
      const bytes=Buffer.from(item.file,'base64');
      total+=bytes.length;
      check(total<=12*1024*1024&&bytes.length>0,'原谱总量须在 12 MiB 以内');
      const sha=hash(bytes);
      check(bytes.toString('base64')===item.file&&sha===item.sha,'原谱校验失败 · '+info.title);
      validateScore(bytes,ext,check);
      const id=item.id??'import-'+sha;
      check(typeof id==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(id),'曲目编号无效');
      checked.push({item,id,info,bytes,ext,bpm,tracks,sha,searchTags:works.parseTags(item.searchTags)});
    }
    // Do no work on preview or duplicates. Apply all DB-dependent decisions again
    // after parsing, so a concurrent edit or delete cannot silently be overwritten.
    const levels=new Map();
    if(!preview){
      const deadline=Date.now()+75000;
      for(const {info,bytes,sha,ext} of checked){
        if(info.difficulty||ext==='pdf'||levels.has(sha)||one('SELECT 1 FROM catalog WHERE sha=?',sha))continue;
        if(Date.now()>deadline)fail(503,'本次评级耗时过长，请分批导入');
        levels.set(sha,await rate(bytes,ext,sha));
      }
      guard();
    }
    for(const {item,id,info,bytes,ext,bpm,tracks,sha,searchTags} of checked){
      const old=get(id);
      const removed=!old&&one("SELECT detail FROM catalog_log WHERE song=? AND operation='delete' ORDER BY rowid DESC LIMIT 1",id);
      const prior=removed?JSON.parse(removed.detail):null;
      if(prior&&prior.sha!==sha)fail(409,'此编号曾用于不同原谱，请更换编号 · '+info.title);
      if(old&&old.sha!==sha||ids.has(id)&&ids.get(id)!==sha)fail(409,'曲目编号冲突，未导入 · '+info.title);
      ids.set(id,sha);
      const existing=old||one('SELECT * FROM catalog WHERE sha=?',sha);
      const skip=!!existing||seen.has(sha);
      // A tag refresh is opt-in and only matches the exact original tag set and source bytes.
      const canRefresh=!!existing&&!seen.has(sha)&&typeof item.previousTags==='string'&&
        scoreTags(existing.tags)===scoreTags(item.previousTags)&&existing.tags!==info.tags&&existing.title===info.title&&existing.author===info.author;
      if(canRefresh)updates.push({id:existing.id,revision:existing.revision,previous:existing.tags,tags:info.tags,searchTags});
      seen.add(sha);
      const review=item.review!==false||incomplete(info);
      const manual=!!info.difficulty;
      if(!preview&&!skip&&!manual&&ext!=='pdf'){
        if(!levels.has(sha))fail(409,'曲库已变化，请重新预览');
        info.difficulty=levels.get(sha);
      }
      rows.push({title:info.title,author:info.author,source:info.source,ext,skip,review,canRefresh,tags:info.tags,searchTags,
        difficulty:existing?.difficulty??info.difficulty});
      if(!skip)pending.push({...info,manual,id,sha,revision:(prior?.revision??0)+1,bytes,ext,bpm,tracks,searchTags,active:publish&&!review});
    }
    const refreshKey=updates.length?hash(Buffer.from(JSON.stringify(updates))):null;
    if(refresh&&(!refreshKey||options.refreshKey!==refreshKey))fail(409,'标签或曲谱已变化，请重新预览');
    // Repeated imports skip existing scores unless the administrator confirmed a tag refresh.
    if(!preview&&(pending.length||refresh))transaction(()=>{
      const rank=one('SELECT COALESCE(MAX(priority),-1) AS n FROM catalog').n;
      pending.forEach(({id,sha,revision,bytes,ext,title,author,instrument,source,difficulty,bpm,tracks,tags,active},i)=>{
        store(bytes,ext,sha);
        run('INSERT INTO catalog VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',id,sha,ext,title,author,instrument,source,difficulty,bpm,tracks,tags,+active,rank+1+i,revision);
        ratings.initial(id,difficulty,pending[i].manual);
        credits(id,{...pending[i],version:versionLabel(title,pending[i].version)});
        run('INSERT INTO catalog_log VALUES(?,?,?,?,?)',me.id,id,'import',now,JSON.stringify({title,source,active,confirmed:active===true}));
      });
      if(refresh)for(const item of updates){
        run('UPDATE catalog SET tags=?,revision=revision+1 WHERE id=?',item.tags,item.id);
        run('INSERT INTO catalog_log VALUES(?,?,?,?,?)',me.id,item.id,'refresh-tags',now,JSON.stringify(item));
      }
      works.importTags(refresh?[...pending,...updates]:pending);
    });
    return {tagSchema:2,autoRated:pending.filter(r=>levels.get(r.sha)>0).length,
      unrated:pending.filter(r=>!r.difficulty).length,refreshKey,canRefresh:updates.length,refreshed:refresh?updates.length:0,preview,items:rows,added:pending.length,skipped:rows.length-pending.length,published:pending.filter(r=>r.active).length};
  }
  function validatePatch(patch,confirmed){
    const allowed=['instrument','author','source','difficulty','tags','addSearchTags','removeSearchTags','active','state'];
    check(patch&&typeof patch==='object'&&Object.keys(patch).length&&Object.keys(patch).every(k=>allowed.includes(k)));
    if('state' in patch)check(Object.keys(patch).length===1&&['draft','unlisted','live','trash','restore'].includes(patch.state)&&confirmed===true,'请确认状态变更');
    if('active' in patch)check(typeof patch.active==='boolean'&&confirmed===true,'请确认上下架影响及发布权限');
    if('tags' in patch)label(patch.tags,150);
    if('author' in patch)label(patch.author,100);
    if('source' in patch)label(patch.source,100);
    if('difficulty' in patch)check(Number.isInteger(patch.difficulty)&&patch.difficulty>=0&&patch.difficulty<=5);
    if('instrument' in patch)check(['乐队合奏','木吉他','电吉他','钢琴','贝斯','鼓','其他'].includes(patch.instrument));
    return works.tagPatch(patch);
  }
  const updateListing=db.prepare('UPDATE catalog SET active=?,revision=revision+1 WHERE id=?');
  const changeLog=db.prepare('INSERT INTO catalog_log VALUES(?,?,?,?,?)');
  function batch(me,data,now){
    const {items,patch,confirmed}=data;
    if(data.account!==me.id)fail(409,'账号已变化，请刷新');
    check(Array.isArray(items)&&items.length>0&&items.length<=100,'每次可整理 1 至 100 首');
    const related=validatePatch(patch,confirmed);
    if(related)works.sync();
    const seen=new Set();
    let changed=0;
    transaction(()=>{
      for(const ref of items){
        const id=label(ref?.id,100);
        check(!seen.has(id),'请勿重复选择同一首曲谱');
        seen.add(id);
        const old=get(id);
        if(!old||old.revision!==ref.revision)fail(409,'《'+(old?.title||id)+'》已变化，整批未保存，请刷新后重选');
        const {trashed,ever_live}=details(id);
        // Older clients send "draft" for both withdrawal and restoration.
        if(trashed&&!['restore','draft'].includes(patch.state))fail(409,'请先从回收站恢复');
        if(!trashed&&patch.state==='restore')fail(409,'只能恢复回收站中的曲谱');
        if(patch.state==='unlisted'&&!ever_live)fail(409,'未上架的曲谱无需下架');
        const next={...old,...patch};
        if(patch.state)next.active=patch.state==='live';
        if('tags' in patch){
          const tags=new Map();
          for(const tag of (old.tags+','+patch.tags).split(/[,，、;；]/).map(t=>t.trim()).filter(Boolean)){
            if(!tags.has(tag.toLowerCase()))tags.set(tag.toLowerCase(),tag);
          }
          check(tags.size&&[...tags.values()].join(',').length<=150,'请检查《'+old.title+'》的标签，合并后须在 150 字以内');
          next.tags=[...tags.values()].join(',');
        }
        const info=fields(next),active=+next.active;
        if(active&&!old.active)check(!incomplete(info),'请先补齐《'+old.title+'》的作者和来源');
        const values={...info,active,state:stateOf(active,patch.state==='trash',ever_live)};
        old.state=stateOf(old.active,trashed,ever_live);
        if(patch.state&&(trashed||patch.state==='trash'))run('UPDATE catalog_detail SET trashed=? WHERE song=?',+(patch.state==='trash'),id);
        const keys=Object.keys(patch).filter(k=>old[k]!==values[k]);
        if('difficulty' in patch){
          const mode=patch.difficulty?'manual':'auto';
          if(!patch.difficulty)info.difficulty=old.difficulty;
          if(!patch.difficulty||ratings.info(id)?.mode!==mode){
            ratings.setMode(id,mode,me.id);
            if(!keys.includes('difficulty'))keys.push('difficulty');
          }
        }
        if(trashed)ratings.stale(id);
        const searchTags=related&&works.editTags(id,related);
        if(!keys.length&&!searchTags)continue;
        // A listing change must not dirty the full-text index for every score.
        if(keys.every(k=>k==='state'||k==='active'))updateListing.run(active,id);
        else run('UPDATE catalog SET author=?,source=?,instrument=?,difficulty=?,tags=?,active=?,revision=revision+1 WHERE id=?',
          info.author,info.source,info.instrument,info.difficulty,info.tags,active,id);
        const detail=Object.fromEntries(keys.map(k=>[k,[old[k],values[k]]]));
        if(searchTags)detail.searchTags=searchTags;
        changeLog.run(me.id,id,'batch',now,JSON.stringify({detail,confirmed:confirmed===true}));
        changed++;
      }
    });
    return {changed};
  }
  function removeDrafts(me,{account,items,preview,confirmed,impactKey},now){
    if(me.role!=='super')fail(403,'仅超级管理员可永久删除曲谱');
    if(account!==me.id)fail(409,'账号已变化，请刷新');
    check(typeof preview==='boolean'&&(preview||confirmed===true),'请确认永久删除');
    check(Array.isArray(items)&&items.length>0&&items.length<=100,'请选 1 至 100 份回收站曲谱');
    const selected=new Map(),blocked=[];
    let reclaimed=0,impact,impactHash;
    transaction(()=>{
      for(const item of items){
        const id=label(item?.id,100),row=get(id);
        check(!selected.has(id),'重复的曲谱编号');
        if(!row||row.sha!==item.sha||row.revision!==item.revision)fail(409,'曲谱已变化，请刷新重选');
        if(row.active||!details(id).trashed)fail(409,'请先移入回收站《'+row.title+'》');
        selected.set(id,row);
      }
      const ids=JSON.stringify([...selected.keys()]);
      const privateRows=all(`WITH wanted AS (SELECT value id FROM json_each(?))
        SELECT uid,revision,body FROM organizers o WHERE EXISTS(
          SELECT 1 FROM json_each(o.body,'$.tags') t WHERE t.key IN (SELECT id FROM wanted))
        OR EXISTS(SELECT 1 FROM json_each(o.body,'$.groups') g,json_each(g.value,'$.ids') i
          WHERE i.value IN (SELECT id FROM wanted)) ORDER BY uid`,ids);
      const pins=all('SELECT uid,song FROM cloud_scores WHERE song IN (SELECT value FROM json_each(?)) ORDER BY uid,song',ids);
      const entries=all('SELECT list,song FROM entries WHERE song IN (SELECT value FROM json_each(?)) ORDER BY list,song',ids);
      impact={users:new Set([...privateRows,...pins].map(r=>r.uid)).size,lists:new Set(entries.map(r=>r.list)).size};
      impactHash=hash(Buffer.from(JSON.stringify([ids,privateRows.map(r=>[r.uid,r.revision]),pins,entries])));
      for(const {id,title,sha} of selected.values()){
        const reasons=[];
        if(['scores','notes','configs','practice','stems'].some(t=>one('SELECT 1 FROM '+t+' WHERE song=?',id)))reasons.push('乐队资料或录音');
        if(one('SELECT 1 FROM extra_links WHERE song=? OR sha=?',id,sha))reasons.push('精校数据');
        if(one("SELECT 1 FROM submissions WHERE score=? OR (sha=? AND state='pending')",id,sha))reasons.push('投稿');
        if(one("SELECT 1 FROM tickets WHERE kind IN ('score','score-error','violation','other') AND target=?",id))reasons.push('举报记录');
        if(reasons.length)blocked.push({id,title,reasons});
      }
      if(preview)return;
      if(blocked.length)fail(409,'《'+blocked[0].title+'》仍有关联，整批未删除');
      if((impact.users||impact.lists||impactKey)&&impactKey!==impactHash)fail(409,'收藏或歌单引用有变化，请重新预检');
      for(const row of privateRows){
        const body=JSON.parse(row.body);
        for(const g of body.groups)g.ids=g.ids.filter(id=>!selected.has(id));
        for(const id of selected.keys())if(body.tags)delete body.tags[id];
        run('UPDATE organizers SET body=?,revision=revision+1 WHERE uid=?',JSON.stringify(body),row.uid);
      }
      run('DELETE FROM entries WHERE song IN (SELECT value FROM json_each(?))',ids);
      run('DELETE FROM cloud_scores WHERE song IN (SELECT value FROM json_each(?))',ids);
      for(const {id,title,sha,revision} of selected.values()){
        run('DELETE FROM work_pending WHERE score=?',id);
        run('DELETE FROM catalog WHERE id=?',id);
        // The existing media GC rechecks ownership after commit.
        reclaimed+=run('DELETE FROM score_bytes WHERE sha=? AND NOT EXISTS(SELECT 1 FROM score_assets WHERE sha=?)',sha,sha).changes;
        run('INSERT INTO catalog_log VALUES(?,?,?,?,?)',me.id,id,'delete',now,JSON.stringify({title,sha,revision}));
      }
      works.prune();
    });
    return {preview,blocked,impact,impactKey:impactHash,changed:preview?0:selected.size,reclaimed};
  }
  async function edit(action,me,data,raw,now,grading){
    if(!me?.admin)fail(403,'仅平台管理员可管理曲库');
    if(action==='catalog-rating-status')return ratings.status();
    if(action==='catalog-regrade'){
      if(data.op===undefined)return ratings.start(me,data);
      const result=ratings.control(me,data);
      if(data.op==='cancel')bulk.stopRatingJobs();
      return result;
    }
    if(action==='catalog-accept-ratings')return ratings.applyLegacy(me,data);
    if(action==='catalog-feature')return setPicks(me,data,now);
    if(action==='catalog-aliases')return works.aliases(me,data,now);
    if(action==='catalog-work')return works.update(me,data,now);
    if(action==='catalog-credits'){
      const {account,id,revision,sha,workId,workRevision,patch,confirmed}=data;
      check(account===me.id&&confirmed===true,'请确认管理员和变更内容');
      check(patch&&typeof patch==='object'&&Object.keys(patch).length>0);
      const old=get(label(id,100));
      if(!old||old.revision!==revision||old.sha!==sha||details(id).trashed)fail(409,'原谱或版本已变化，请刷新');
      works.sync();
      const profile=works.enrich([old],true)[0].work;
      if(profile.id!==workId||profile.revision!==workRevision)fail(409,'歌曲已变化，请刷新');
      const version={},shared={};
      for(const [k,v] of Object.entries(patch)){
        check(typeof v==='string');
        if(creditKeys.includes(k))version[k]=labelOrEmpty(v,100);
        else if(['artist','composer','lyricist','originalArranger'].includes(k))shared[k==='originalArranger'?'arranger':k]=label(v,k==='artist'?100:150);
        else fail(400,'仅支持版本与署名字段');
      }
      const apply=()=>{
        credits(id,version);
        if(shared.artist)run('UPDATE catalog SET author=? WHERE id=?',shared.artist,id);
        run('INSERT INTO catalog_log VALUES(?,?,?,?,?)',me.id,id,'credits',now,JSON.stringify(patch));
      };
      if(Object.keys(shared).length){
        if(profile.versions>1)check(data.sharedVersions===profile.versions,'请核对歌曲共享版本数量');
        if(shared.artist&&profile.artist!==shared.artist)profile.artistMbid=null;
        works.update(me,{mode:'edit',account,items:[{id,revision}],workId,revision:workRevision,profile:{...profile,...shared}},now,apply);
      }else transaction(()=>{
        apply();
        run('UPDATE catalog SET revision=revision+1 WHERE id=?',id);
      });
      return browse({id},true).items[0];
    }
    if(action==='catalog-import')return importPack(me,data,raw,now,grading);
    if(action==='catalog-delete')return removeDrafts(me,data,now);
    if(action==='catalog-batch')return batch(me,data,now);
    if(action==='catalog-bulk')return bulk.handle(me,data,grading.guard);
    if(action==='catalog-admin')return {...browse(data,true),relatedTagsEnabled:true,artistAliasesEnabled:true,artistScanEnabled:true,...(data.stats===true?{bulkEnabled:true,bulkJob:bulk.status(me.id)}:{})};
    const create=action==='catalog-create',id=create?'score:'+key():label(data.id,100);
    const old=create?null:get(id);
    if(old&&details(id).trashed)fail(409,'请先恢复回收站曲谱');
    if(!create&&!old)fail(404,'未找到曲谱');
    if(old&&old.revision!==data.revision)fail(409,'曲谱已变化，请刷新后重试');
    const {title,author,instrument,source,tags,difficulty=0}=fields({...data,difficulty:data.difficulty??old?.difficulty??0});
    const {active}=data;
    check(typeof active==='boolean');
    if(active&&!old?.active){
      check(data.confirmed===true,'请确认已获得发布权限');
      check(!incomplete({author,source}),'请补齐作者和来源后再上架');
    }
    const searchTags=data.searchTags===undefined?null:works.parseTags(data.searchTags);
    check(create||!searchTags,'请在歌曲资料中编辑关联标签');
    if(!create&&data.workId!==undefined)works.sync();
    const ext=data.ext,sha=create?hash(raw):old.sha;
    let level=difficulty;
    if(create){
      validateScore(raw,ext,check);
      if(one('SELECT 1 FROM catalog WHERE sha=?',sha))fail(409,'曲库中已有该原谱，请编辑已有条目');
      if(!level)level=await grading.rate(raw,ext,sha);
      grading.guard();
    }
    transaction(()=>{
      if(create){
        if(one('SELECT 1 FROM catalog WHERE sha=?',sha))fail(409,'曲库中已有该原谱，请编辑已有条目');
        store(raw,ext,sha);
        run('INSERT INTO catalog VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,1)',id,sha,ext,title,author,instrument,source,
          level,null,null,tags,+active,-now);
        ratings.initial(id,level,!!difficulty);
      }else{
        if(data.workId!==undefined){
          // A version title or printed credit can differ from the song it belongs to.
          if(one('SELECT work FROM editions WHERE score=?',id)?.work!==data.workId)
            fail(409,'曲谱归属已变化，请重新打开歌曲');
          if((title!==old.title||author!==old.author)&&!(author!==old.author&&works.fillsArtist(id,author)))
            run('UPDATE editions SET manual=1 WHERE score=?',id);
        }
        // Older clients echo the current grade even on unrelated edits.
        if(data.difficulty!==undefined&&(difficulty!==old.difficulty||data.setRating===true))
          ratings.setMode(id,difficulty?'manual':'auto',me.id);
        run('UPDATE catalog SET title=?,author=?,instrument=?,source=?,difficulty=?,tags=?,active=?,revision=revision+1 WHERE id=?',
          title,author,instrument,source,difficulty||old.difficulty,tags,+active,id);
      }
      if(create)credits(id,{...data,version:versionLabel(title,labelOrEmpty(data.version,100))});
      else credits(id,data);
      if(create&&searchTags)works.importTags([{id,searchTags}]);
      run('INSERT INTO catalog_log VALUES(?,?,?,?,?)',me.id,id,create?'create':old.active===+active?'edit':active?'publish':'hide',now,JSON.stringify({title,source,active,confirmed:active===true}));
    });
    return meta(get(id),true);
  }
  function pin(uid,id,now){
    if(!one('SELECT 1 FROM cloud_scores WHERE uid=? AND song=?',uid,id)){
      check(one('SELECT count(*) n FROM cloud_scores WHERE uid=?',uid).n<1000,'云端曲谱已达 1000 首');
      run('INSERT INTO cloud_scores VALUES(?,?,?)',uid,id,now);
    }
    run('UPDATE score_assets SET pending=0 WHERE id=? AND owner=?',id,uid);
  }
  function cloud(action,uid,d,now){
    if(!uid)fail(401,'请先登录');
    if(d.account!==uid)fail(409,'账号已变化，请刷新');
    if(action==='cloud'){
      const rows=all(`SELECT c.*,a.id AS personal,a.title AS personalTitle,a.ext AS personalExt,a.sha AS personalSha,r.level AS personalLevel
        FROM cloud_scores s LEFT JOIN catalog c ON s.song=c.id
        LEFT JOIN score_assets a ON s.song=a.id AND a.owner=s.uid LEFT JOIN ratings r ON r.asset=a.id
        WHERE s.uid=? AND (c.id IS NOT NULL OR a.id IS NOT NULL) ORDER BY s.created DESC,s.song`,uid);
      // List personal annotations even when the owner kept the original offline.
      // Only resolve a catalog ID when this user can actually open that version.
      const reviews=all(`SELECT e.sha,COALESCE(NULLIF(p.title,''),c.title) AS title,
        COALESCE(p.updated,0) AS updated,c.id AS catalogId,
        json_extract(x.body,'$.ext') AS ext,x.size AS bytes,e.digest,
        pub.id AS publicationId,pub.digest=e.digest AS publishedCurrent,pub.revision AS publicationRevision,
        (SELECT reason FROM edition_holds h WHERE h.uid=? AND h.sha=e.sha) AS held
        FROM extra_links e JOIN extra_data x USING(digest)
        LEFT JOIN edition_posts pub ON pub.uid=? AND pub.sha=e.sha
        LEFT JOIN personal_reviews p ON p.scope=e.scope AND p.song=e.song
        LEFT JOIN catalog c ON c.sha=e.sha AND (c.active=1 OR EXISTS(
          SELECT 1 FROM cloud_scores s WHERE s.uid=? AND s.song=c.id))
        AND EXISTS(SELECT 1 FROM catalog_detail d WHERE d.song=c.id AND d.trashed=0)
        WHERE e.scope=? ORDER BY updated DESC,e.sha`,uid,uid,uid,'user:'+uid);
      return {space:access.profile(uid),organizer:access.organizer(uid),reviews,items:rows.map(({personal,personalTitle:title,personalExt:ext,personalSha:sha,personalLevel:difficulty,...entry})=>
        personal?{id:personal,title,ext,sha,difficulty,asset:personal,filename:title+'.'+ext}:meta(entry))};
    }
    const id=label(d.id,120);
    transaction(()=>{
      if(action==='cloud-save'){
        check(visible(id)||one('SELECT 1 FROM score_assets WHERE id=? AND owner=?',id,uid),'无权保存该曲谱');
        if(visible(id))access.favorite(uid,id);
        pin(uid,id,now);
      }else{
        access.forget(uid,id);
        if(!run('DELETE FROM cloud_scores WHERE uid=? AND song=?',uid,id).changes)fail(404,'已移除');
        cleanup(uid);
      }
    });
    return {ok:true};
  }
  return {get,visible,credits,canOpen,meta,browse,edit,cloud,store,fields,pin,initialRating:ratings.initial,close(){bulk.close();ratings.close();}};
}
