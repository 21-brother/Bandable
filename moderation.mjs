export function moderation({db,one,all,run,transaction,check,fail,label,key,access}){
  const admin=uid=>access.policy(uid).admin;
  db.exec(`
    CREATE TABLE IF NOT EXISTS bans(uid TEXT PRIMARY KEY,reason TEXT,at INTEGER);
    CREATE TABLE IF NOT EXISTS messages(seq INTEGER PRIMARY KEY AUTOINCREMENT,band TEXT REFERENCES bands(id) ON DELETE CASCADE,uid TEXT,body TEXT,at INTEGER);
    CREATE INDEX IF NOT EXISTS recent_messages ON messages(band,seq);
    -- Keep references to messages, never a second copy of chat text.
    CREATE TABLE IF NOT EXISTS alerts(
      id INTEGER PRIMARY KEY AUTOINCREMENT,uid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      band TEXT NOT NULL REFERENCES bands(id) ON DELETE CASCADE,kind TEXT NOT NULL,
      sender TEXT,chat INTEGER REFERENCES messages(seq) ON DELETE CASCADE,at INTEGER NOT NULL,seen INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS alerts_owner ON alerts(uid,id DESC);
    CREATE INDEX IF NOT EXISTS alerts_chat ON alerts(chat);
    CREATE INDEX IF NOT EXISTS alerts_band ON alerts(band,kind,sender);
    CREATE TRIGGER IF NOT EXISTS alerts_limit AFTER INSERT ON alerts BEGIN
      DELETE FROM alerts WHERE uid=new.uid AND id<=(SELECT id FROM alerts WHERE uid=new.uid ORDER BY id DESC LIMIT 1 OFFSET 100);
    END;
    CREATE TRIGGER IF NOT EXISTS alerts_chat_new AFTER INSERT ON messages BEGIN
      INSERT INTO alerts(uid,band,kind,sender,chat,at)
        SELECT uid,new.band,'chat',new.uid,new.seq,new.at FROM members WHERE band=new.band AND uid<>new.uid;
    END;
    CREATE TRIGGER IF NOT EXISTS alerts_left AFTER DELETE ON members BEGIN
      DELETE FROM alerts WHERE band=old.band AND uid=old.uid AND kind IN ('chat','notice','request');
    END;
    CREATE TRIGGER IF NOT EXISTS alerts_request AFTER INSERT ON requests WHEN new.status='pending' BEGIN
      INSERT INTO alerts(uid,band,kind,sender,at)
        SELECT b.owner,b.id,'request',new.uid,new.created FROM openings o JOIN bands b ON b.id=o.band WHERE o.id=new.post;
    END;
    CREATE TRIGGER IF NOT EXISTS alerts_withdraw AFTER DELETE ON requests WHEN old.status='pending' BEGIN
      DELETE FROM alerts WHERE kind='request' AND sender=old.uid AND band=(SELECT band FROM openings WHERE id=old.post);
    END;
    CREATE TRIGGER IF NOT EXISTS alerts_closed AFTER DELETE ON openings BEGIN
      DELETE FROM alerts WHERE band=old.band AND kind='request';
    END;
    CREATE TRIGGER IF NOT EXISTS alerts_captain AFTER UPDATE OF owner ON bands WHEN new.owner<>old.owner BEGIN
      DELETE FROM alerts WHERE band=old.id AND kind='request';
      INSERT INTO alerts(uid,band,kind,sender,at)
        SELECT new.owner,new.id,'request',r.uid,r.created FROM openings o JOIN requests r ON r.post=o.id
        WHERE o.band=new.id AND r.status='pending';
    END;
    CREATE TRIGGER IF NOT EXISTS alerts_result AFTER UPDATE OF status ON requests
      WHEN old.status='pending' AND new.status IN ('accepted','declined') BEGIN
      DELETE FROM alerts WHERE kind='request' AND sender=new.uid AND band=(SELECT band FROM openings WHERE id=new.post);
      INSERT INTO alerts(uid,band,kind,at) SELECT new.uid,band,new.status,CAST(unixepoch('subsec')*1000 AS INTEGER)
        FROM openings WHERE id=new.post;
    END;
    CREATE TRIGGER IF NOT EXISTS alerts_notice_new AFTER INSERT ON band_info WHEN new.notice<>'' BEGIN
      INSERT INTO alerts(uid,band,kind,at)
        SELECT m.uid,m.band,'notice',CAST(unixepoch('subsec')*1000 AS INTEGER)
        FROM members m JOIN bands b ON b.id=m.band WHERE m.band=new.band AND m.uid<>b.owner;
    END;
    CREATE TRIGGER IF NOT EXISTS alerts_notice_edit AFTER UPDATE OF notice ON band_info WHEN new.notice IS NOT old.notice BEGIN
      DELETE FROM alerts WHERE kind='notice' AND band=new.band;
      INSERT INTO alerts(uid,band,kind,at)
        SELECT m.uid,m.band,'notice',CAST(unixepoch('subsec')*1000 AS INTEGER)
        FROM members m JOIN bands b ON b.id=m.band WHERE m.band=new.band AND m.uid<>b.owner AND new.notice<>'';
    END;
    CREATE TABLE IF NOT EXISTS tickets(id TEXT PRIMARY KEY,uid TEXT,kind TEXT,target TEXT,body TEXT,at INTEGER,status TEXT,reply TEXT);
    CREATE INDEX IF NOT EXISTS ticket_author ON tickets(uid,at);
    CREATE TABLE IF NOT EXISTS reviews(kind TEXT,target TEXT,state TEXT,PRIMARY KEY(kind,target));
    CREATE TABLE IF NOT EXISTS decisions(actor TEXT,kind TEXT,target TEXT,decision TEXT,reason TEXT,at INTEGER);
    CREATE VIEW IF NOT EXISTS public_lists AS SELECT * FROM lists l WHERE NOT EXISTS
      (SELECT 1 FROM reviews WHERE kind='list' AND target=l.id AND state='hidden') AND NOT EXISTS(SELECT 1 FROM bans WHERE uid=l.owner);
    -- Replace the pre-moderation view on existing installations as well.
    DROP VIEW IF EXISTS public_posts;
    CREATE VIEW public_posts AS SELECT o.* FROM openings o JOIN bands b ON b.id=o.band WHERE EXISTS
      (SELECT 1 FROM reviews WHERE kind='post' AND target=o.id AND state='approved') AND NOT EXISTS(SELECT 1 FROM bans WHERE uid=b.owner);
    CREATE TABLE IF NOT EXISTS list_pins(seq INTEGER PRIMARY KEY AUTOINCREMENT,list TEXT UNIQUE NOT NULL REFERENCES lists(id) ON DELETE CASCADE);
    CREATE TRIGGER IF NOT EXISTS edited_unpin AFTER UPDATE ON lists BEGIN DELETE FROM list_pins WHERE list=new.id; END;
    CREATE TRIGGER IF NOT EXISTS hidden_unpin AFTER INSERT ON reviews WHEN new.kind='list' AND new.state='hidden'
      BEGIN DELETE FROM list_pins WHERE list=new.target; END;
    CREATE TRIGGER IF NOT EXISTS banned_unpin AFTER INSERT ON bans
      BEGIN DELETE FROM list_pins WHERE list IN (SELECT id FROM lists WHERE owner=new.uid); END;
    CREATE TRIGGER IF NOT EXISTS edit_list AFTER UPDATE ON lists BEGIN
      DELETE FROM reviews WHERE kind='list' AND target=new.id AND state='approved'; END;
    CREATE TRIGGER IF NOT EXISTS edit_post AFTER UPDATE ON openings BEGIN
      DELETE FROM reviews WHERE kind='post' AND target=new.id AND state='approved'; END;
    CREATE TRIGGER IF NOT EXISTS rename_band AFTER UPDATE OF name,owner ON bands BEGIN
      DELETE FROM reviews WHERE kind='post' AND target IN (SELECT id FROM openings WHERE band=new.id) AND state='approved'; END;
  `);
  const banned=id=>one('SELECT reason FROM bans WHERE uid=?',id);
  const queries={
    edition:`SELECT p.id,p.uid,p.sha,p.revision,p.updated,u.name author,
      coalesce(c.title,nullif(r.title,''),'精校 · '||substr(p.sha,1,8)) name,
      CASE WHEN h.post IS NULL THEN 'approved' ELSE 'hidden' END state,
      p.note detail,h.reason reply,
      (SELECT count(*) FROM edition_votes WHERE post=p.id AND vote='inaccurate') inaccurate,
      (SELECT count(*) FROM edition_votes WHERE post=p.id AND vote='like') likes,
      (SELECT count(*) FROM tickets WHERE target=p.id AND kind='edition' AND status='pending') reports
      FROM edition_posts p JOIN public_users u ON u.id=p.uid
      LEFT JOIN personal_reviews r ON r.scope='user:'||p.uid AND r.song=p.sha
      LEFT JOIN catalog c ON c.sha=p.sha LEFT JOIN edition_holds h ON h.post=p.id
      UNION ALL SELECT h.post,h.uid,h.sha,0,h.updated,u.name,h.title,'hidden','作者已删除精校',h.reason,0,0,0
        FROM edition_holds h JOIN public_users u ON u.id=h.uid
        WHERE NOT EXISTS(SELECT 1 FROM edition_posts WHERE id=h.post)`,
    submission:`SELECT s.id,s.uid,s.title name,s.author,x.version,x.arranger,x.transcriber,s.sha,s.ext,s.source,s.rights,s.evidence,s.instrument,s.tags,s.difficulty,s.score,s.created,s.updated,s.state,s.reason reply,u.name submitter,
      EXISTS(SELECT 1 FROM catalog c WHERE lower(c.title)=lower(s.title) AND lower(c.author)=lower(s.author) AND c.sha<>s.sha) similar,
      s.source||' '||s.evidence||' '||s.author||' '||u.name||' '||coalesce(s.score,'') detail FROM submissions s JOIN public_users u ON u.id=s.uid LEFT JOIN submission_credits x ON x.id=s.id`,
    event:`SELECT e.seq id,coalesce(u.name,'访客') name,e.action||' · HTTP '||e.status||' '||e.target detail,e.at updated,
      CASE WHEN e.status<400 THEN 'success' ELSE 'failed' END state FROM events e LEFT JOIN public_users u ON e.actor=u.id`,
    score:`SELECT c.id,c.title name,c.author,c.revision,c.source||' · '||c.instrument||' · '||c.tags detail,
      CASE WHEN v.trashed=1 THEN 'trash' WHEN c.active=1 THEN 'approved' WHEN v.ever_live=1 THEN 'hidden' ELSE 'draft' END state,
      (SELECT max(at) FROM catalog_log WHERE song=c.id) updated FROM catalog c JOIN catalog_detail v ON v.song=c.id`,
    history:`SELECT h.rowid id,u.name,h.song target,'score' kind,h.operation||' · '||h.detail detail,h.at updated,'success' state
      FROM catalog_log h JOIN public_users u ON u.id=h.actor`,
    user:"SELECT u.id,u.name,coalesce(b.reason,'') detail,CASE WHEN b.uid IS NULL THEN 'active' ELSE 'banned' END state FROM public_users u LEFT JOIN bans b ON b.uid=u.id",
    list:`SELECT l.id,l.name,u.name author,l.owner uid,coalesce(r.state,'pending') state,l.updated,
      (SELECT seq FROM list_pins WHERE list=l.id) pin,
      (SELECT count(*) FROM likes WHERE list=l.id) stars,(SELECT count(*) FROM entries WHERE list=l.id) tracks,
      EXISTS(SELECT 1 FROM bans WHERE uid=l.owner) banned,
      (SELECT group_concat(coalesce(c.title,a.title,e.song),' · ' ORDER BY e.pos) FROM entries e LEFT JOIN score_assets a ON a.id=e.song LEFT JOIN catalog c ON c.id=e.song WHERE e.list=l.id) detail
      FROM lists l JOIN public_users u ON u.id=l.owner LEFT JOIN reviews r ON r.kind='list' AND r.target=l.id`,
    post:`SELECT o.id,b.name,u.name author,b.owner uid,coalesce(r.state,'pending') state,o.updated,
      o.part||' · '||o.mode||' '||o.city||' · '||o.body detail FROM openings o JOIN bands b ON b.id=o.band JOIN public_users u ON u.id=b.owner
      LEFT JOIN reviews r ON r.kind='post' AND r.target=o.id`,
    ticket:`SELECT t.id,u.name,t.kind,t.target,t.body detail,t.at updated,t.status state,t.reply FROM tickets t JOIN public_users u ON u.id=t.uid`,
    log:`SELECT d.rowid id,u.name,d.kind,d.target,d.reason detail,d.at updated,d.decision state FROM decisions d JOIN public_users u ON u.id=d.actor`
  };
  function act(action,uid,d,now){
    const {band,kind,target}=d;
    if(action==='notifications'||action==='notifications-read'){
      if(d.account!==uid)fail(409,'账号已变化，请刷新');
      if(action==='notifications-read'){
        const {id,through,systemThrough}=d;
        if(d.extended===true&&typeof id==='string'){
          check(through===undefined&&/^s[1-9][0-9]*$/.test(id)&&Number.isSafeInteger(Number(id.slice(1))));
          run('UPDATE system_messages SET seen=1 WHERE uid=? AND id=?',uid,Number(id.slice(1)));
        }else if(d.extended===true&&id===undefined){
          check([through,systemThrough].every(n=>Number.isSafeInteger(n)&&n>=0));
          transaction(()=>{
            run('UPDATE alerts SET seen=1 WHERE uid=? AND id<=?',uid,through);
            run('UPDATE system_messages SET seen=1 WHERE uid=? AND id<=?',uid,systemThrough);
          });
        }else{
          check((id===undefined)!==(through===undefined)&&Number.isSafeInteger(id??through)&&(id??through)>0);
          run('UPDATE alerts SET seen=1 WHERE uid=? AND id'+(id?'=':'<=')+'?',uid,id??through);
        }
      }
      const data=one('SELECT count(*) unread FROM alerts WHERE uid=? AND seen=0',uid);
      if(d.summary!==true)data.items=all(`SELECT a.id,a.kind,a.band,b.name,a.at,a.seen,u.name sender,
        CASE a.kind WHEN 'chat' THEN m.body WHEN 'notice' THEN i.notice WHEN 'request' THEN o.part END body
        FROM alerts a JOIN bands b ON a.band=b.id LEFT JOIN public_users u ON u.id=a.sender
        LEFT JOIN messages m ON m.seq=a.chat LEFT JOIN band_info i ON i.band=a.band
        LEFT JOIN openings o ON o.band=a.band
        WHERE a.uid=? ORDER BY a.id DESC LIMIT 100`,uid);
      // Older clients only understand band alerts. Each stream has its own read watermark.
      if(d.extended===true){
        data.unread+=one('SELECT count(*) n FROM system_messages WHERE uid=? AND seen=0',uid).n;
        if(data.items){
          const system=all("SELECT id,'system' kind,title,body,at,seen FROM system_messages WHERE uid=? ORDER BY id DESC LIMIT 100",uid);
          data.through=data.items[0]?.id??0;
          data.systemThrough=system[0]?.id??0;
          for(const row of system)row.id='s'+row.id;
          data.items.push(...system);
          data.items.sort((a,b)=>b.at-a.at);
        }
      }
      return data;
    }
    if(action==='chat'||action==='chat-send'||action==='notice'){
      const team=one('SELECT owner FROM bands JOIN members ON id=band WHERE band=? AND uid=?',label(band,48),uid);
      if(!team)fail(403,'仅乐队成员可访问');
      if(action==='notice'){
        if(team.owner!==uid)fail(403,'仅队长可发布公告');
        run("INSERT INTO band_info VALUES(?,'','',?) ON CONFLICT(band) DO UPDATE SET notice=excluded.notice",band,d.body===''?'':label(d.body,280));
      }
      if(action==='chat-send')transaction(()=>{
        if(one('SELECT COUNT(*) n FROM messages WHERE band=? AND uid=? AND at>?',band,uid,now-10000).n>=8)fail(429,'发送太频繁，请稍后重试');
        run('INSERT INTO messages(band,uid,body,at) VALUES(?,?,?,?)',band,uid,label(d.body,300),now);
        run('DELETE FROM messages WHERE band=? AND seq NOT IN (SELECT seq FROM messages WHERE band=? ORDER BY seq DESC LIMIT 30)',band,band);
      });
      return {notice:one('SELECT notice FROM band_info WHERE band=?',band)?.notice||'',
        items:all('SELECT seq,uid=? mine,u.name,body,at FROM messages JOIN public_users u ON u.id=uid WHERE band=? ORDER BY seq',uid,band)};
    }
    if(action==='my-feedback')return all('SELECT kind,body,at,status,reply FROM tickets WHERE uid=? ORDER BY at DESC LIMIT 30',uid);
    if(action==='feedback'){
      check(['feedback','post','list','user','score','edition','score-error','other','violation'].includes(kind));
      let id=kind==='feedback'||(!target&&['other','score-error','violation'].includes(kind))?'':label(target,120);
      if(id&&['score','score-error','other','violation'].includes(kind)){
        check(one('SELECT 1 FROM catalog WHERE id=? AND active=1',id),'曲谱已下架');
        if(one("SELECT 1 FROM tickets WHERE uid=? AND target=? AND kind=? AND status='pending'",uid,id,kind))fail(409,'已举报，等待管理员处理');
      }else if(id){
        if(kind==='user'){
          id=one('SELECT uid FROM handles WHERE ref=?',id)?.uid;
          check(id,'举报对象已不存在');
        }
        if(kind==='edition'&&one("SELECT 1 FROM tickets WHERE uid=? AND target=? AND kind='edition' AND status='pending'",uid,id))
          fail(409,'已举报，等待管理员处理');
        const table={edition:'live_editions',post:'public_posts',list:'public_lists',user:'users'}[kind];
        check(one('SELECT 1 FROM '+table+' WHERE id=?',id),'举报对象已不存在');
      }
      if(one('SELECT COUNT(*) n FROM tickets WHERE uid=? AND at>?',uid,now-3600000).n>=10)fail(429,'每小时最多提交 10 次');
      const text=label(d.body,800);
      const prefix=d.category==='other'?'[其他] ':d.category==='violation'?'[违规] ':'';
      run("INSERT INTO tickets VALUES(?,?,?,?,?,?,'pending','')",key(),uid,kind,id,prefix+text,now);
      return {ok:true};
    }
    if(action==='list-pin'){
      if(access.policy(uid).role!=='super')fail(403,'仅超级管理员可管理歌单置顶');
      if(d.account!==uid)fail(409,'账号已变化，请刷新');
      check(typeof d.pin==='boolean');
      transaction(()=>{
        const row=one('SELECT * FROM ('+queries.list+') WHERE id=?',label(target,100));
        if(!row||row.updated!==d.updated||row.pin!==d.previous)fail(409,'歌单已变化，请刷新');
        if(d.pin){
          if(row.state!=='approved'||row.banned||row.pin)fail(409,'请先通过审核并确认歌单可见');
          if(one('SELECT count(*) n FROM list_pins').n>=9)fail(409,'最多置顶 9 个歌单，请先取消一项');
          run('INSERT INTO list_pins(list) VALUES(?)',target);
        }else if(!run('DELETE FROM list_pins WHERE list=?',target).changes)fail(409,'歌单未置顶');
        run('INSERT INTO decisions VALUES(?,?,?,?,?,?)',uid,'list',target,'success',(d.pin?'置顶歌单 · ':'取消置顶 · ')+row.name,now);
      });
      return {ok:true};
    }
    if(!['admin','moderate'].includes(action))return null;
    if(!admin(uid))fail(403,'仅管理员可操作');
    check(Object.hasOwn(queries,kind));
    if(action==='admin'){
      const q=d.q?label(d.q,80):'',offset=Number.isSafeInteger(d.offset)&&d.offset>0?d.offset:0;
      const order=kind==='edition'?"state='hidden',reports DESC,inaccurate DESC,updated DESC,id":kind==='user'?'name,id':['log','event','history'].includes(kind)?'id DESC':"state='pending' DESC,updated DESC,id";
      const filter=kind==='list'?({pending:"state='pending'",approved:"state='approved'",hidden:"state='hidden'",pinned:'pin IS NOT NULL'})[d.filter]:null;
      const fields=['list','edition'].includes(kind)?"name||' '||author":"name";
      const condition=typeof filter==='string'?' AND '+filter:'';
      const items=all("SELECT * FROM ("+queries[kind]+") WHERE instr(lower("+fields+"||' '||id||' '||coalesce(detail,'')),lower(?))>0"+condition+" ORDER BY "+(kind==='list'?'pin DESC,':'')+order+" LIMIT 26 OFFSET ?",q,offset);
      return {items:items.slice(0,25).map(x=>kind==='user'?{...x,...access.profile(x.id),protected:admin(x.id)}:x),more:items.length>25};
    }
    const {decision}=d,reason=label(d.reason,300);
    check(['list','post','ticket','user','score','edition'].includes(kind));
    transaction(()=>{
      const entry=one('SELECT * FROM ('+queries[kind]+') WHERE id=?',label(target,120));
      if(!entry||entry.state!==d.previous)fail(409,'状态已变化，请刷新后再处理');
      if(kind==='edition'){
        if(entry.revision!==d.revision||entry.updated!==d.updated)fail(409,'精校已更新，请重新核对');
        check(decision===(entry.state==='hidden'?'approved':'hidden'));
        if(decision==='hidden'){
          run('INSERT INTO edition_holds(post,uid,sha,title,reason,updated) VALUES(?,?,?,?,?,?)',
            target,entry.uid,entry.sha,entry.name,reason,now);
        }else run('DELETE FROM edition_holds WHERE post=?',target);
      }else if(kind==='score'){
        check(decision==='hidden'&&entry.state==='approved','仅可将已上架曲谱移入回收站，恢复请在曲库管理中操作');
        if(entry.revision!==d.revision)fail(409,'原谱信息发生变化，请重新核对');
        run('UPDATE catalog SET active=0,revision=revision+1 WHERE id=?',target);
        run('UPDATE catalog_detail SET trashed=1 WHERE song=?',target);
        run('INSERT INTO catalog_log VALUES(?,?,?,?,?)',uid,target,'hide',now,JSON.stringify({reason,title:entry.name}));
      }else if(kind==='user'){
        if(admin(target))fail(403,'不能封禁管理员');
        check(decision===(entry.state==='active'?'banned':'active'));
        if(decision==='banned'){
          run('INSERT INTO bans VALUES(?,?,?)',target,reason,now);
          run('DELETE FROM sessions WHERE uid=?',target);
        }else run('DELETE FROM bans WHERE uid=?',target);
      }else if(kind==='ticket'){
        check(entry.state==='pending'&&['resolved','dismissed'].includes(decision));
        run('UPDATE tickets SET status=?,reply=? WHERE id=?',decision,reason,target);
      }else{
        check(['approved','hidden'].includes(decision)&&entry.updated===d.updated&&entry.name===d.name&&entry.detail===d.detail,'内容已更新，请刷新后再审核');
        run('INSERT OR REPLACE INTO reviews VALUES(?,?,?)',kind,target,decision);
      }
      run('INSERT INTO decisions VALUES(?,?,?,?,?,?)',uid,kind,target,decision,reason,now);
    });
    return {ok:true};
  }
  return {act,banned,admin};
}
