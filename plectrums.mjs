import {validHash} from './sidecar.mjs';

// All rewards follow committed state changes, including bulk operations and the
// two different ways of saving a score. No client supplies amounts or payees.
export function createPlectrums({db,one,all,run,check,fail,transaction,library,access,label}){
  db.exec(`CREATE TABLE IF NOT EXISTS pick_events(
    seq INTEGER PRIMARY KEY,uid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,delta INTEGER NOT NULL,title TEXT NOT NULL,event TEXT,
    at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec')*1000 AS INTEGER)),UNIQUE(uid,event));
    CREATE TABLE IF NOT EXISTS pick_grants(
      issuer TEXT NOT NULL,target TEXT NOT NULL,amount INTEGER NOT NULL,reason TEXT NOT NULL,
      receipt TEXT NOT NULL,at INTEGER NOT NULL,PRIMARY KEY(issuer,receipt));
    CREATE INDEX IF NOT EXISTS pick_history ON pick_events(uid,seq DESC);
    CREATE TRIGGER IF NOT EXISTS pick_signup AFTER INSERT ON users BEGIN
      INSERT INTO pick_events(uid,kind,delta,title,event) VALUES(new.id,'welcome',100,'','welcome');
    END;
    INSERT OR IGNORE INTO pick_events(uid,kind,delta,title,event) SELECT id,'welcome',100,'','welcome' FROM users;
    CREATE TRIGGER IF NOT EXISTS pick_approval AFTER UPDATE OF state ON submissions
    WHEN old.state='pending' AND new.state='approved' BEGIN
      INSERT INTO pick_events(uid,kind,delta,title,event) VALUES(new.uid,'approved',30,new.title,'approved:'||new.id);
    END;
    CREATE TRIGGER IF NOT EXISTS pick_listing AFTER UPDATE OF active ON catalog
    WHEN old.active<>new.active BEGIN
      INSERT INTO pick_events(uid,kind,delta,title,event)
      SELECT s.uid,CASE WHEN new.active=1 THEN 'relisted' ELSE 'unlisted' END,
        CASE WHEN new.active=1 THEN 30 ELSE -30 END,new.title,'listing:'||s.id||':'||new.revision
      FROM submissions s WHERE s.score=new.id AND s.state='approved' AND
        (new.active=0 OR EXISTS(SELECT 1 FROM pick_events WHERE uid=s.uid AND event GLOB 'listing:'||s.id||':*'));
    END;
    CREATE TRIGGER IF NOT EXISTS pick_favorite AFTER INSERT ON cloud_scores BEGIN
      INSERT INTO pick_events(uid,kind,delta,title,event)
        SELECT s.uid,'favorite',5,c.title,'favorite:'||s.sha||':'||new.uid FROM submissions s
        JOIN catalog c ON c.id=s.score WHERE s.score=new.song AND s.state='approved'
        AND c.active=1 AND s.uid<>new.uid ON CONFLICT(uid,event) DO NOTHING;
    END;
    CREATE TRIGGER IF NOT EXISTS pick_publication AFTER INSERT ON edition_posts BEGIN
      INSERT INTO pick_events(uid,kind,delta,title,event)
        VALUES(new.uid,'published',30,coalesce((SELECT title FROM personal_reviews WHERE scope='user:'||new.uid AND song=new.sha),''),'publication:'||new.id);
    END;
    CREATE TRIGGER IF NOT EXISTS pick_withdraw AFTER DELETE ON edition_posts
    WHEN NOT EXISTS(SELECT 1 FROM edition_holds WHERE post=old.id) BEGIN
      INSERT INTO pick_events(uid,kind,delta,title,event) VALUES(old.uid,'withdrawn',-30,
        coalesce((SELECT title FROM catalog WHERE sha=old.sha),substr(old.sha,1,8)),'withdraw:'||old.id);
    END;
    CREATE TRIGGER IF NOT EXISTS pick_suspend AFTER INSERT ON edition_holds BEGIN
      INSERT INTO pick_events(uid,kind,delta,title) VALUES(new.uid,'removed',-30,new.title||' · '||new.reason);
    END;
    CREATE TRIGGER IF NOT EXISTS pick_restore AFTER DELETE ON edition_holds
    WHEN EXISTS(SELECT 1 FROM edition_posts WHERE id=old.post) BEGIN
      INSERT INTO pick_events(uid,kind,delta,title) VALUES(old.uid,'restored',30,old.title);
    END;`);
  // One reward per listener and original file, even after withdrawal and republication.
  for(const op of ['INSERT','UPDATE'])db.exec(`CREATE TRIGGER IF NOT EXISTS pick_vote_${op}
    AFTER ${op} ON edition_votes WHEN new.vote='like' BEGIN
      INSERT INTO pick_events(uid,kind,delta,title,event)
      SELECT p.uid,'like',5,coalesce(r.title,''),'like:'||p.sha||':'||new.uid
        FROM edition_posts p LEFT JOIN personal_reviews r ON r.scope='user:'||p.uid AND r.song=p.sha
        WHERE p.id=new.post AND p.uid<>new.uid ON CONFLICT(uid,event) DO NOTHING;
    END;`);

  const balance=uid=>one('SELECT coalesce(sum(delta),0) n FROM pick_events WHERE uid=?',uid).n;
  function handle(action,uid,data){
    if(data.account!==uid)fail(409,'账号已切换，请重新登录');
    if(action==='pick-grant'){
      if(access.policy(uid).role!=='super')fail(403,'仅超级管理员可发放拨片');
      const {amount,receipt}=data,target=label(data.target,48),reason=label(data.reason,200);
      check(Number.isSafeInteger(amount)&&amount>=1&&amount<=1000000,'单次发放数量应为 1 至 1000000 的整数');
      check(typeof receipt==='string'&&/^[a-f0-9]{32}$/.test(receipt),'请重新打开发放窗口');
      transaction(()=>{
        const previous=one('SELECT * FROM pick_grants WHERE issuer=? AND receipt=?',uid,receipt);
        if(previous){
          if(previous.target!==target||previous.amount!==amount||previous.reason!==reason)fail(409,'该发放请求已处理，请刷新后复核');
          return;
        }
        const user=one('SELECT name FROM public_users WHERE id=?',target);
        if(!user)fail(404,'收款用户不存在');
        if(data.name!==user.name)fail(409,'用户昵称已变化，请刷新后核对收款人');
        const now=Date.now();
        run('INSERT INTO pick_grants VALUES(?,?,?,?,?,?)',uid,target,amount,reason,receipt,now);
        run('INSERT INTO pick_events(uid,kind,delta,title,event,at) VALUES(?,?,?,?,?,?)',
          target,'grant',amount,reason,'grant:'+uid+':'+receipt,now);
        run('INSERT INTO decisions VALUES(?,?,?,?,?,?)',uid,'user',target,'success',
          '发放 '+amount+' 拨片给 '+user.name+' · '+reason,now);
      });
      return {balance:balance(target)};
    }
    if(action==='pick-history'){
      const before=data.before??Number.MAX_SAFE_INTEGER;
      check(Number.isSafeInteger(before)&&before>0);
      const entries=all('SELECT seq,kind,delta,title,at FROM pick_events WHERE uid=? AND seq<? ORDER BY seq DESC LIMIT 26',uid,before);
      return {balance:balance(uid),items:entries.slice(0,25),more:entries.length>25};
    }
    const {id,sha,receipt,format}=data;
    check(typeof id==='string'&&id.length<=120&&validHash(sha)&&typeof receipt==='string'&&
      /^[a-f0-9]{32}$/.test(receipt)&&['original','arrangement'].includes(format),'下载信息无效');
    transaction(()=>{
      const song=library.get(id);
      if(!song||!library.canOpen(uid,id)||song.sha!==sha)fail(409,'曲谱已变更或不可下载，请刷新');
      const event='download:'+sha+':'+format+':'+receipt;
      if(one('SELECT 1 FROM pick_events WHERE uid=? AND event=?',uid,event))return;
      if(balance(uid)<10)fail(409,'拨片不足，下载需 10 个拨片');
      run('INSERT INTO pick_events(uid,kind,delta,title,event) VALUES(?,?,-10,?,?)',uid,format,song.title,event);
    });
    return {balance:balance(uid)};
  }
  return {handle,balance};
}
