// Release notes are claimed once per account and web version. They are never inbox items.
export function createBulletins({db,one,all,run,transaction,access,check,fail,label}){
  db.exec(`CREATE TABLE IF NOT EXISTS release_notes(
      version TEXT PRIMARY KEY,title TEXT NOT NULL,body TEXT NOT NULL,at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS startup_note(
      id INTEGER PRIMARY KEY CHECK(id=1),title TEXT NOT NULL,body TEXT NOT NULL,at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS login_versions(
      uid TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,version TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS system_messages(
      id INTEGER PRIMARY KEY AUTOINCREMENT,uid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,body TEXT NOT NULL,at INTEGER NOT NULL,seen INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS system_owner ON system_messages(uid,id DESC);
    CREATE TRIGGER IF NOT EXISTS system_limit AFTER INSERT ON system_messages BEGIN
      DELETE FROM system_messages WHERE uid=new.uid AND id<=(
        SELECT id FROM system_messages WHERE uid=new.uid ORDER BY id DESC LIMIT 1 OFFSET 100);
    END;
    CREATE TRIGGER IF NOT EXISTS system_picks AFTER INSERT ON pick_events
    WHEN new.kind IN ('grant','approved','unlisted','relisted','removed','restored') BEGIN
      INSERT INTO system_messages(uid,title,body,at) VALUES(new.uid,
        CASE new.kind WHEN 'grant' THEN '收到拨片' WHEN 'approved' THEN '投稿审核通过'
          WHEN 'unlisted' THEN '投稿曲谱已下架' WHEN 'relisted' THEN '投稿曲谱已重新上架'
          WHEN 'removed' THEN '精校已下架' WHEN 'restored' THEN '精校已恢复' END,
        new.title||' · 拨片 '||printf('%+d',new.delta),new.at);
    END;
    CREATE TRIGGER IF NOT EXISTS system_submission AFTER UPDATE OF state ON submissions
    WHEN old.state='pending' AND new.state='rejected' BEGIN
      INSERT INTO system_messages(uid,title,body,at) VALUES(new.uid,'投稿未通过审核',
        new.title||' · '||coalesce(new.reason,''),new.updated);
    END;
    CREATE TRIGGER IF NOT EXISTS system_feedback AFTER UPDATE OF status ON tickets
    WHEN old.status='pending' AND new.status IN ('resolved','dismissed') BEGIN
      INSERT INTO system_messages(uid,title,body,at) VALUES(new.uid,
        CASE new.status WHEN 'resolved' THEN '反馈已处理' ELSE '反馈已驳回' END,
        substr(new.body,1,60)||char(10)||'处理结果：'||coalesce(new.reply,''),CAST(unixepoch('subsec')*1000 AS INTEGER));
    END;`);

  const startup=()=>one('SELECT title,body,at FROM startup_note WHERE id=1')??null;
  const notes=()=>({items:all('SELECT version,title,body,at FROM release_notes ORDER BY at DESC LIMIT 30')});
  function handle(action,uid,d,now){
    if(d.account!==uid)fail(409,'账号已变化，请刷新');
    if(action!=='release-check'&&access.policy(uid).role!=='super')fail(403,'仅超级管理员可操作');
    if(action==='release-list')return notes();
    if(action==='startup-get')return {note:startup()};
    if(action==='startup-publish'||action==='startup-withdraw'){
      transaction(()=>{
        const current=startup();
        if((current?.at??null)!==d.previous)fail(409,'启动公告已变化，请重新打开后再操作');
        if(action==='startup-withdraw'){
          check(current);
          run('DELETE FROM startup_note WHERE id=1');
        }else{
          run(`INSERT INTO startup_note VALUES(1,?,?,?) ON CONFLICT(id) DO UPDATE SET
              title=excluded.title,body=excluded.body,at=excluded.at`,
            label(d.title,64),label(d.body,1500),Math.max(now,(current?.at??0)+1));
        }
        run('INSERT INTO decisions VALUES(?,?,?,?,?,?)',uid,'startup','1','success',
          action==='startup-withdraw'?'撤回启动公告':'发布启动公告 · '+d.title.trim(),now);
      });
      return {note:startup()};
    }
    if(action==='system-send'){
      const target=label(d.target,48),title=label(d.title,64),body=label(d.body,1500);
      transaction(()=>{
        if(one('SELECT name FROM public_users WHERE id=?',target)?.name!==label(d.name,100))fail(409,'收件人已变化，请刷新');
        run('INSERT INTO system_messages(uid,title,body,at) VALUES(?,?,?,?)',target,title,body,now);
        run('INSERT INTO decisions VALUES(?,?,?,?,?,?)',uid,'user',target,'success','发送系统消息 · '+title,now);
      });
      return {ok:true};
    }
    const version=label(d.version,32).replace(/^v/,'');
    check(/^(0|[1-9][0-9]{0,8})([.](0|[1-9][0-9]{0,8})){2}$/.test(version),'请填写正式版本号，例如 1.2.3');
    if(action==='release-check'){
      let note=null;
      transaction(()=>{
        const previous=one('SELECT version FROM login_versions WHERE uid=?',uid)?.version;
        if(previous){
          const parts=previous.split('.').map(Number);
          const diff=version.split('.').map((n,i)=>Number(n)-parts[i]).find(n=>n!==0);
          if(!diff||diff<0)return;
        }
        run('INSERT INTO login_versions VALUES(?,?) ON CONFLICT(uid) DO UPDATE SET version=excluded.version',uid,version);
        note=one('SELECT * FROM release_notes WHERE version=?',version)??null;
      });
      return {note};
    }
    transaction(()=>{
      const current=one('SELECT * FROM release_notes WHERE version=?',version);
      if((current?.at??null)!==d.previous)fail(409,'公告已变化，请刷新后重试');
      if(action==='release-withdraw'){
        check(current);
        run('DELETE FROM release_notes WHERE version=?',version);
      }else{
        const title=label(d.title,64),body=label(d.body,1500);
        run(`INSERT INTO release_notes VALUES(?,?,?,?) ON CONFLICT(version)
          DO UPDATE SET title=excluded.title,body=excluded.body,at=excluded.at`,version,title,body,Math.max(now,(current?.at??0)+1));
      }
      run('INSERT INTO decisions VALUES(?,?,?,?,?,?)',uid,'release',version,'success',
        (action==='release-withdraw'?'撤回':'发布')+'更新公告 · v'+version,now);
    });
    return notes();
  }
  return {handle,startup};
}
