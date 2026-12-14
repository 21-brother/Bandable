// Private roster and public recruiting have separate projections. An archived
// band keeps its media references but has no active memberships or invite.
export function createTeams({db,one,all,run,transaction,fail,check,label,key,cleanup,media,access}){
  db.exec(`
    CREATE TABLE IF NOT EXISTS musicians(uid TEXT PRIMARY KEY,avatar TEXT,instrument TEXT,city TEXT,bio TEXT);
    CREATE TABLE IF NOT EXISTS band_info(band TEXT PRIMARY KEY,avatar TEXT,bio TEXT,notice TEXT);
    CREATE TABLE IF NOT EXISTS duties(band TEXT,uid TEXT,role TEXT,PRIMARY KEY(band,uid));
    CREATE TABLE IF NOT EXISTS archived(band TEXT PRIMARY KEY,until INTEGER,roster TEXT);
    CREATE TABLE IF NOT EXISTS openings(id TEXT PRIMARY KEY,band TEXT UNIQUE,part TEXT,city TEXT,mode TEXT,body TEXT,updated INTEGER);
    CREATE TABLE IF NOT EXISTS requests(post TEXT REFERENCES openings(id) ON DELETE CASCADE,uid TEXT,body TEXT,status TEXT,created INTEGER,PRIMARY KEY(post,uid));
    CREATE INDEX IF NOT EXISTS requests_by_user ON requests(uid);
    CREATE TABLE IF NOT EXISTS setlist(band TEXT,song TEXT,pos INTEGER,PRIMARY KEY(band,song),FOREIGN KEY(band,song) REFERENCES scores(band,song) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS practice(band TEXT,song TEXT,uid TEXT,level INTEGER,PRIMARY KEY(band,song,uid));
    CREATE TABLE IF NOT EXISTS ratings(asset TEXT PRIMARY KEY REFERENCES score_assets(id) ON DELETE CASCADE,level INTEGER);
  `);
  const optional=(value,n)=>value==null||value===''?'':label(value,n);
  const avatar=v=>['','🎸','🥁','🎤','🎹','🎧','🎺','🎻','🎷','🎵','🪕'].includes(v??'')?v||'':'';
  const member=(band,uid)=>one('SELECT 1 FROM members WHERE band=? AND uid=?',band,uid);
  const rotate=band=>run('UPDATE bands SET invite=? WHERE id=?',key().slice(0,16),band);
  function purge(now){
    const due=all('SELECT band FROM archived WHERE until<=?',now);
    if(!due.length)return;
    transaction(()=>{
      for(const {band} of due){
        const owners=all('SELECT DISTINCT added FROM scores WHERE band=?',band);
        for(const table of ['notes','configs','scores','stems','practice','duties','band_info','archived'])
          run('DELETE FROM '+table+' WHERE band=?',band);
        run('DELETE FROM extra_links WHERE scope=?','band:'+band);
        run('DELETE FROM bands WHERE id=?',band);
        for(const o of owners)cleanup(o.added);
      }
    });
    media.collect();
  }
  function progress(uid,band,songs){
    const stats=new Map(all(`SELECT song,max(CASE WHEN uid=? THEN level ELSE 0 END) level,
      SUM(level=2) mastered FROM practice WHERE band=? GROUP BY song`,uid,band).map(s=>[s.song,s]));
    for(const s of songs){
      const p=stats.get(s.id);
      s.progress=p?.level??0;s.mastered=p?.mastered??0;
    }
  }
  function details(me,bands){
    const uid=me?.id;
    if(!uid)return {archive:[],applications:[]};
    Object.assign(me,one('SELECT avatar,instrument,city,bio FROM musicians WHERE uid=?',uid));
    me.bytes=one('SELECT COALESCE(SUM(size),0) n FROM score_bytes WHERE sha IN (SELECT sha FROM score_assets WHERE owner=?)',uid).n;
    for(const b of bands){
      Object.assign(b,one('SELECT avatar,bio,notice FROM band_info WHERE band=?',b.id));
      b.roster=all(`SELECT u.ref AS id,u.name,m.avatar,m.instrument,d.role,b.owner=u.id AS captain
        FROM members t JOIN public_users u ON u.id=t.uid JOIN bands b ON b.id=t.band
        LEFT JOIN musicians m ON m.uid=u.id LEFT JOIN duties d ON d.band=t.band AND d.uid=t.uid
        WHERE t.band=? ORDER BY captain DESC,t.rowid`,b.id);
      if(b.songs){
        b.setlist=all('SELECT song FROM setlist WHERE band=? ORDER BY pos',b.id).map(r=>r.song);
        progress(uid,b.id,b.songs);
      }
      if(!b.mine)continue;
      b.post=one(`SELECT o.*,coalesce(r.state,'pending') state FROM openings o
        LEFT JOIN reviews r ON r.kind='post' AND r.target=o.id WHERE o.band=?`,b.id);
      b.requests=b.post?all(`SELECT u.ref AS uid,u.name,r.body,m.instrument,m.avatar FROM requests r JOIN public_users u ON u.id=r.uid
        LEFT JOIN musicians m ON m.uid=u.id WHERE post=? AND status='pending' ORDER BY created`,b.post.id):[];
    }
    return {
      archive:all('SELECT b.id,b.name,a.until FROM archived a JOIN bands b ON a.band=b.id WHERE b.owner=?',uid),
      applications:all(`SELECT r.post,CASE WHEN p.id IS NULL THEN '招募暂未公开' ELSE b.name END name,coalesce(p.part,'') part,r.status
        FROM requests r JOIN openings o ON r.post=o.id LEFT JOIN public_posts p ON p.id=o.id
        JOIN bands b ON o.band=b.id WHERE r.uid=? ORDER BY r.created DESC`,uid)
    };
  }
  function board(uid,data){
    const q=optional(data.q,40),mode=optional(data.mode,8);
    const offset=Number.isSafeInteger(data.offset)&&data.offset>=0?Math.min(data.offset,100000):0;
    const items=all(`SELECT o.id,o.part,o.city,o.mode,o.body,o.updated,b.name,i.avatar,
        (SELECT count(*) FROM members WHERE band=b.id) AS total,
        EXISTS(SELECT 1 FROM members WHERE band=b.id AND uid=?) AS joined,
        (SELECT status FROM requests WHERE post=o.id AND uid=?) AS status
      FROM public_posts o JOIN bands b ON b.id=o.band LEFT JOIN band_info i ON i.band=b.id
      WHERE (?='' OR o.mode=?) AND instr(lower(b.name||' '||o.part||' '||o.city||' '||o.body),lower(?))>0
      ORDER BY o.updated DESC,o.id LIMIT 25 OFFSET ?`,uid,uid,mode,mode,q,offset);
    return {items:items.slice(0,24),more:items.length>24};
  }
  function act(action,uid,data,now){
    const {band,post}=data;
    const target=['review-request','kick','transfer','role'].includes(action)&&typeof data.target==='string'
      ?one('SELECT uid FROM handles WHERE ref=?',data.target)?.uid:null;
    const pending="status='pending'";
    if(action==='profile'){
      const name=access.nickname(data.nickname??data.name);
      transaction(()=>{
        access.setNickname(uid,name);
        run('INSERT OR REPLACE INTO musicians VALUES(?,?,?,?,?)',uid,avatar(data.avatar),optional(data.instrument,32),optional(data.city,32),optional(data.bio,180));
      });
      return {ok:true};
    }
    if(action==='apply'||action==='withdraw'){
      const o=one(action==='withdraw'?'SELECT band FROM openings WHERE id=?':'SELECT band FROM public_posts WHERE id=?',label(post,48));
      if(!o)fail(404,'招募已结束');
      if(action==='withdraw'){
        check(run('DELETE FROM requests WHERE uid=? AND post=? AND '+pending,uid,post).changes,'申请已处理');
      }else{
        if(member(o.band,uid))fail(409,'你已在该乐队');
        if(one('SELECT 1 FROM requests WHERE uid=? AND post=?',uid,post))fail(409,'该招募已申请过');
        check(one('SELECT count(*) n FROM requests WHERE uid=? AND '+pending,uid).n<20,'最多同时申请 20 支乐队');
        check(one('SELECT count(*) n FROM requests WHERE post=? AND '+pending,post).n<100,'这条招募暂不接收更多申请');
        run('INSERT INTO requests VALUES(?,?,?,?,?)',post,uid,label(data.body,240),'pending',now);
      }
      return {ok:true};
    }
    if(!['band-edit','role','rotate','transfer','kick','leave','archive','restore','post','close-post','review-request','practice','setlist'].includes(action))return null;
    const team=one('SELECT * FROM bands WHERE id=?',label(band,48));
    const captain=team?.owner===uid;
    if(action==='restore'){
      if(!captain)fail(403,'仅原队长可恢复');
      const record=one('SELECT roster FROM archived WHERE band=? AND until>?',band,now);
      if(!record)fail(404,'乐队未解散或已过恢复期');
      transaction(()=>{
        for(const id of JSON.parse(record.roster))run('INSERT INTO members VALUES(?,?)',band,id);
        rotate(band);
        run('DELETE FROM archived WHERE band=?',band);
      });
      return {ok:true};
    }
    if(!team||!member(band,uid))fail(403,'仅乐队成员可访问');
    if(!captain&&!['leave','role','practice'].includes(action))fail(403,'仅队长可操作');
    if(['transfer','role','kick'].includes(action)&&(!target||!member(band,label(target,48))))fail(404,'该成员已不在乐队');
    if(action==='band-edit'){
      transaction(()=>{
        run('UPDATE bands SET name=? WHERE id=?',label(data.name),band);
        run(`INSERT INTO band_info VALUES(?,?,?,?) ON CONFLICT(band) DO UPDATE SET
          avatar=excluded.avatar,bio=excluded.bio,notice=excluded.notice`,band,avatar(data.avatar),optional(data.bio,180),optional(data.notice,280));
      });
    }else if(action==='setlist'){
      const {songs,previous}=data;
      check(Array.isArray(songs)&&songs.length<=120&&new Set(songs).size===songs.length,'排练单最多收录 120 首不同的曲谱');
      transaction(()=>{
        const current=all('SELECT song FROM setlist WHERE band=? ORDER BY pos',band).map(r=>r.song);
        if(JSON.stringify(current)!==JSON.stringify(previous))fail(409,'排练单已变化，请刷新后重试');
        run('DELETE FROM setlist WHERE band=?',band);
        songs.forEach((song,i)=>{
          check(typeof song==='string'&&one('SELECT 1 FROM scores WHERE band=? AND song=?',band,song),'曲谱已不在乐队');
          run('INSERT INTO setlist VALUES(?,?,?)',band,song,i);
        });
      });
    }else if(action==='practice'){
      check([0,1,2].includes(data.level)&&one('SELECT 1 FROM scores WHERE band=? AND song=?',band,data.id));
      run('INSERT OR REPLACE INTO practice VALUES(?,?,?,?)',band,data.id,uid,data.level);
    }else if(action==='role'){
      if(!captain&&target!==uid)fail(403,'只能修改自己的分工');
      run('INSERT OR REPLACE INTO duties VALUES(?,?,?)',band,target,optional(data.role,32));
    }else if(action==='rotate')rotate(band);
    else if(action==='transfer'){
      check(target!==uid);
      transaction(()=>{
        run('UPDATE bands SET owner=? WHERE id=?',target,band);
        rotate(band);
      });
    }else if(action==='kick'||action==='leave'){
      const leaving=action==='leave'?uid:target;
      check(leaving!==team.owner,'请先转让队长或解散乐队');
      transaction(()=>{
        for(const table of ['members','duties','practice','configs'])run('DELETE FROM '+table+' WHERE band=? AND uid=?',band,leaving);
        run('DELETE FROM requests WHERE post IN (SELECT id FROM openings WHERE band=?) AND uid=?',band,leaving);
        if(action==='kick')rotate(band);
      });
    }else if(action==='archive'){
      check(data.name===team.name,'请输入完整的乐队名称');
      transaction(()=>{
        const roster=all('SELECT uid FROM members WHERE band=?',band).map(x=>x.uid);
        run('INSERT INTO archived VALUES(?,?,?)',band,now+30*86400000,JSON.stringify(roster));
        run('DELETE FROM members WHERE band=?',band);
        run('DELETE FROM openings WHERE band=?',band);
        run('UPDATE bands SET invite=NULL WHERE id=?',band);
      });
    }else if(action==='post'){
      check(!one("SELECT 1 FROM openings JOIN reviews ON target=id AND kind='post' WHERE band=? AND state='hidden'",band),'招募已下架，请联系管理员');
      const existing=one('SELECT id FROM openings WHERE band=?',band);
      check((existing?.id??'')===(post??''),'招募已变化，请刷新页面');
      check(['线上','线下','均可'].includes(data.mode),'请选择排练方式');
      const city=optional(data.city,32);
      check(data.mode==='线上'||city,'线下排练请填写城市');
      check(existing||one('SELECT COUNT(*) n FROM openings JOIN bands ON bands.id=openings.band WHERE owner=?',uid).n<5,'每位队长最多同时发布 5 条招募');
      run(`INSERT INTO openings VALUES(?,?,?,?,?,?,?) ON CONFLICT(band) DO UPDATE SET
        part=excluded.part,city=excluded.city,mode=excluded.mode,body=excluded.body,updated=excluded.updated`,
        existing?.id??key(),band,label(data.part,40),city,data.mode,label(data.body,360),now);
    }else if(action==='close-post'){
      check(run('DELETE FROM openings WHERE band=? AND id=?',band,post).changes,'招募已关闭');
    }else if(action==='review-request'){
      check(target&&['accepted','declined'].includes(data.status)&&one('SELECT 1 FROM openings WHERE band=? AND id=?',band,post));
      transaction(()=>{
        if(data.status==='accepted'&&!one('SELECT 1 FROM public_posts WHERE id=?',post))fail(409,'招募审核通过后才能同意入队');
        check(run('UPDATE requests SET status=? WHERE post=? AND uid=? AND '+pending,data.status,post,target).changes,'已处理或已撤回');
        if(data.status==='accepted')run('INSERT OR IGNORE INTO members VALUES(?,?)',band,target);
      });
    }
    return {ok:true};
  }
  return {act,board,details,progress,purge};
}
