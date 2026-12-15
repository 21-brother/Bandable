import {randomBytes,randomInt} from 'node:crypto';
const MiB=1024*1024;
const ids=value=>new Set((value||'').split(',').map(x=>x.trim()).filter(x=>/^[0-9a-f]{36}$/.test(x)));
export function accounts({db,one,all,run,transaction,check,fail,label,env,hash}){
  const roots=ids(env.RIFFROOM_SUPER_ADMIN_IDS),pinned=ids(env.RIFFROOM_ADMIN_IDS);
  db.exec(`CREATE TABLE IF NOT EXISTS signup_policy(id INTEGER PRIMARY KEY,mode TEXT NOT NULL,message TEXT NOT NULL,version INTEGER NOT NULL);
    INSERT OR IGNORE INTO signup_policy VALUES(1,'open','',1);
    CREATE TABLE IF NOT EXISTS signup_codes(id INTEGER PRIMARY KEY,digest TEXT NOT NULL UNIQUE,suffix TEXT NOT NULL,batch TEXT NOT NULL,
      created INTEGER NOT NULL,used_by TEXT REFERENCES users(id),used_at INTEGER,revoked INTEGER);
    CREATE INDEX IF NOT EXISTS signup_batch ON signup_codes(batch);
    CREATE TABLE IF NOT EXISTS signup_referrals(
      invitee TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      inviter TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created INTEGER NOT NULL,CHECK(invitee<>inviter));
    CREATE INDEX IF NOT EXISTS signup_referrals_by_inviter ON signup_referrals(inviter,created);
    CREATE TABLE IF NOT EXISTS account_policy(
      uid TEXT PRIMARY KEY REFERENCES users(id),manager INTEGER NOT NULL DEFAULT 0,
      custom INTEGER,version INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS quota_defaults(id INTEGER PRIMARY KEY,member INTEGER,admin INTEGER,version INTEGER);
    INSERT OR IGNORE INTO quota_defaults VALUES(1,20,100,1);
    CREATE TABLE IF NOT EXISTS organizers(uid TEXT PRIMARY KEY REFERENCES users(id),revision INTEGER NOT NULL,body TEXT NOT NULL);`);
  // users.name is private. Only this view is joined into social data.
  db.exec(`CREATE TABLE IF NOT EXISTS handles(
    uid TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    nick TEXT NOT NULL,folded TEXT NOT NULL,tag TEXT NOT NULL CHECK(length(tag)=6),
    ref TEXT NOT NULL UNIQUE, UNIQUE(folded,tag));
    CREATE VIEW IF NOT EXISTS public_users AS
      SELECT uid AS id,ref,nick,tag,nick||'#'||tag AS name FROM handles;`);
  function nickname(value){
    const nick=label(value,24).normalize('NFKC').trim();
    check(nick.length<=24&&/[^\s\p{Cf}]/u.test(nick)&&!/[#\p{Cc}\u061c\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/u.test(nick),
      '昵称请使用 1 到 24 个字符，无需填写 # 和编号');
    return nick;
  }
  function setNickname(uid,nick){
    const old=one('SELECT tag,ref FROM handles WHERE uid=?',uid);
    const folded=nick.toLowerCase();
    let tag=old?.tag;
    for(let i=0;i<64;i++){
      tag??=String(randomInt(1000000)).padStart(6,'0');
      if(!one('SELECT 1 FROM handles WHERE folded=? AND tag=? AND uid<>?',folded,tag,uid)){
        run(`INSERT INTO handles VALUES(?,?,?,?,?) ON CONFLICT(uid) DO UPDATE SET
          nick=excluded.nick,folded=excluded.folded,tag=excluded.tag`,
          uid,nick,folded,tag,old?.ref??randomBytes(16).toString('hex'));
        return;
      }
      tag=null;
    }
    fail(409,'该昵称暂时没有可用编号，请重试');
  }
  // Backfill without touching passwords, sessions, admin IDs or cloud ownership.
  transaction(()=>{
    for(const u of db.prepare('SELECT id FROM users WHERE NOT EXISTS(SELECT 1 FROM handles WHERE uid=users.id)').all()){
      setNickname(u.id,'乐手');
    }
  });
  const registration=()=>({...one('SELECT mode,message,version FROM signup_policy WHERE id=1'),referrals:true});
  const codeHash=value=>hash(String(value??'').trim().replace(/[\s-]/g,'').toUpperCase());
  function checkSignup(code,uid){
    const {mode,message}=registration();
    if(mode==='closed')fail(403,message||'暂时关闭注册，请稍后再试。');
    if(mode!=='invite')return;
    if(typeof code!=='string'||code.length>48)fail(403,'请填写有效的注册邀请码');
    const digest=codeHash(code);
    const valid=uid?run('UPDATE signup_codes SET used_by=?,used_at=? WHERE digest=? AND used_by IS NULL AND revoked IS NULL',uid,Date.now(),digest).changes:
      one('SELECT 1 FROM signup_codes WHERE digest=? AND used_by IS NULL AND revoked IS NULL',digest);
    if(!valid)fail(403,'注册邀请码无效、已使用或已废弃');
  }
  function signupAdmin(action,uid,d,now){
    if(!roots.has(uid))fail(403,'仅超级管理员可管理注册');
    if(uid!==d.account)fail(409,'登录账号已变化');
    const codes=[];
    if(action!=='signup-admin')transaction(()=>{
      if(action==='signup-policy'){
        check(['open','invite','closed'].includes(d.mode)&&typeof d.message==='string'&&d.message.length<=200,'请选择注册方式，提示最多 200 字');
        if(!run('UPDATE signup_policy SET mode=?,message=?,version=version+1 WHERE id=1 AND version=?',d.mode,d.message.trim(),d.version??-1).changes)
          fail(409,'注册设置已更改，请重新打开');
      }else if(action==='signup-generate'){
        check(Number.isInteger(d.count)&&d.count>=1&&d.count<=100,'每批可生成 1 到 100 个邀请码');
        const batch=randomBytes(8).toString('hex');
        for(let i=0;i<d.count;i++){
          const code=randomBytes(12).toString('hex').toUpperCase().match(/.{6}/g).join('-');
          run('INSERT INTO signup_codes(digest,suffix,batch,created) VALUES(?,?,?,?)',codeHash(code),code.slice(-6),batch,now);
          codes.push(code);
        }
      }else{
        const group=d.batch!==undefined;
        check(group?typeof d.batch==='string'&&/^[a-f0-9]{16}$/.test(d.batch)&&d.id===undefined:Number.isSafeInteger(d.id));
        const result=run('UPDATE signup_codes SET revoked=? WHERE used_by IS NULL AND revoked IS NULL AND '+(group?'batch':'id')+'=?',now,group?d.batch:d.id);
        if(!result.changes)fail(409,'没有可废弃的邀请码，请刷新');
      }
      const detail=action==='signup-policy'?({open:'开放注册',invite:'仅凭邀请码注册',closed:'暂停注册'})[d.mode]:
        action==='signup-generate'?'生成 '+codes.length+' 个注册邀请码':d.batch?'废弃整批未用邀请码':'废弃单个注册邀请码';
      run('INSERT INTO decisions VALUES(?,?,?,?,?,?)',uid,'user',uid,'success',detail,now);
    });
    const offset=Number.isSafeInteger(d.offset)&&d.offset>=0?d.offset:0;
    const state="CASE WHEN used_by IS NOT NULL THEN 'used' WHEN revoked IS NOT NULL THEN 'revoked' ELSE 'ready' END";
    const filter=['used','revoked','ready'].includes(d.filter)?d.filter:'';
    const items=all(`SELECT c.id,suffix,batch,created,revoked,used_at,u.name AS recipient,${state} AS state
      FROM signup_codes c LEFT JOIN public_users u ON c.used_by=u.id
      WHERE ?='' OR (${state})=? ORDER BY c.id DESC LIMIT 21 OFFSET ?`,filter,filter,offset);
    const totals=one('SELECT count(*) total,count(used_by) used,count(revoked) revoked FROM signup_codes');
    return {policy:registration(),codes,totals,items:items.slice(0,20),more:items.length>20};
  }
  function register(uid,login,input,salt,digest,code,inviterUsername=''){
    check(typeof inviterUsername==='string'&&inviterUsername.length<=24,'请填写有效的邀请人用户名或留空');
    const inviter=inviterUsername.trim();
    const nick=nickname(input??'乐手');
    transaction(()=>{
      if(!run('INSERT OR IGNORE INTO users VALUES(?,?,?,?)',uid,login,salt,digest).changes)fail(409,'该用户名已被注册，请换一个用户名');
      // Recheck after async verification and consume in the account transaction.
      checkSignup(code,uid);
      // Match with the login column's collation. Keep private usernames out of
      // the referral record, public profiles and the reward ledger.
      if(inviter){
        const result=run(`INSERT INTO signup_referrals(invitee,inviter,created)
          SELECT ?,id,? FROM users WHERE name=? AND id<>?`,uid,Date.now(),inviter,uid);
        check(result.changes===1,'请核对邀请人提供的登录用户名，或留空后注册');
      }
      setNickname(uid,nick);
    });
  }
  const defaults=()=>one('SELECT member,admin,version FROM quota_defaults WHERE id=1');
  function policy(uid){
    const p=one('SELECT * FROM account_policy WHERE uid=?',uid);
    const root=roots.has(uid);
    const role=root?'super':pinned.has(uid)||(roots.size&&p?.manager)?'admin':'member';
    const custom=p?.custom??null;
    const mb=custom??defaults()[role==='member'?'member':'admin'];
    return {role,admin:role!=='member',locked:root||pinned.has(uid),custom,version:p?.version??0,quota:mb*MiB};
  }
  function usage(uid){
    const {scoreBytes,reviewBytes}=one(`SELECT
      (SELECT coalesce(sum(size),0) FROM score_bytes
        WHERE sha IN (SELECT sha FROM score_assets WHERE owner=?)) AS scoreBytes,
      (SELECT coalesce(sum(size),0) FROM extra_links JOIN extra_data USING(digest)
        WHERE scope=?) AS reviewBytes`,uid,'user:'+uid);
    return {scoreBytes,reviewBytes,bytes:scoreBytes+reviewBytes};
  }
  const profile=uid=>({...policy(uid),...usage(uid)});
  const amount=n=>check(Number.isSafeInteger(n)&&n>=0&&n<=1048576,'请输入 0 到 1048576 之间的整数，单位 MB');
  function manage(action,uid,d,now){
    if(!roots.has(uid))fail(403,'仅超级管理员可管理权限和容量');
    if(uid!==d.account)fail(409,'登录账号已变化');
    if(action==='quota-defaults')return defaults();
    transaction(()=>{
      let target=uid,detail;
      if(action==='quota-update'){
        const old=defaults();
        if(old.version!==d.version)fail(409,'默认额度已更新，请重新打开');
        amount(d.member);amount(d.admin);
        run('UPDATE quota_defaults SET member=?,admin=?,version=version+1 WHERE id=1',d.member,d.admin);
        detail=`默认容量调整 · 普通用户 `+old.member+' → '+d.member+' MB，管理员 '+old.admin+' → '+d.admin+' MB';
      }else{
        target=label(d.target,36);
        if(!one('SELECT 1 FROM users WHERE id=?',target))fail(404,'用户不存在');
        const old=policy(target);
        if(old.version!==d.version||old.role!==d.previous)fail(409,'账号权限已变化，请刷新');
        if(old.locked&&old.role!==d.role)fail(403,'飞牛配置的角色只能在服务端更改');
        if(!old.locked)check(['admin','member'].includes(d.role),'角色无效');
        if(d.role!==old.role&&one('SELECT 1 FROM bans WHERE uid=?',target))fail(409,'请先解除封禁');
        if(d.custom!==null)amount(d.custom);
        run(`INSERT INTO account_policy VALUES(?,?,?,?) ON CONFLICT(uid) DO UPDATE SET
          manager=excluded.manager,custom=excluded.custom,version=excluded.version`,
          target,+(!old.locked&&d.role==='admin'),d.custom,old.version+1);
        if(old.role!==d.role)run('DELETE FROM sessions WHERE uid=?',target);
        const names={member:'普通用户',admin:'管理员',super:'超级管理员'};
        const cap=n=>n===null?'跟随默认':n+' MB';
        detail=names[old.role]+' → '+names[d.role]+'，容量 '+cap(old.custom)+' → '+cap(d.custom);
      }
      run('INSERT INTO decisions VALUES(?,?,?,?,?,?)',uid,'user',target,'success',detail,now);
    });
    return {ok:true};
  }
  const favoriteId='__riff_favorites__';
  function organizer(uid){
    const row=one('SELECT * FROM organizers WHERE uid=?',uid);
    const groups=row?JSON.parse(row.body).groups:[];
    if(!groups.some(g=>g.id===favoriteId)){
      const ids=db.prepare('SELECT s.song FROM cloud_scores s JOIN catalog c ON c.id=s.song WHERE s.uid=? ORDER BY s.created DESC').all(uid).map(x=>x.song);
      let name='收藏夹';
      for(let n=1;groups.some(g=>g.name===name);n++)name='默认收藏夹'+n;
      groups.unshift({id:favoriteId,name,ids});
    }
    return {revision:row?.revision??0,groups,tags:{},favoriteId};
  }
  function save(uid,state){
    const previous=one('SELECT body FROM organizers WHERE uid=?',uid);
    const tags=previous?JSON.parse(previous.body).tags||{}:{};
    run(`INSERT INTO organizers VALUES(?,?,?) ON CONFLICT(uid) DO UPDATE SET
      revision=excluded.revision,body=excluded.body`,uid,state.revision+1,JSON.stringify({groups:state.groups,tags}));
  }
  // Private references are scoped to this account. Existing unavailable catalog
  // entries may be retained when editing other items after a takedown.
  function organize(uid,d){
    if(d.account!==uid)fail(409,'账号已变化，请重新登录');
    transaction(()=>{
      const old=organizer(uid);
      if(d.revision!==old.revision)fail(409,'其他设备已更新歌单，请刷新后重新编辑');
      check(!d.tags||!Object.keys(d.tags).length,'个人标签已停用，请刷新');
      check(Array.isArray(d.groups)&&d.groups.length<=101&&d.groups[0]?.id===favoriteId&&d.groups[0].name===old.groups[0].name,'请保留默认收藏夹，最多创建 100 张歌单');
      const oldRefs=new Set(old.groups.flatMap(g=>g.ids));
      const seen=new Set(),names=new Set(),refs=new Set(),tags=Object.create(null);
      const groups=d.groups.map(g=>{
        check(g&&typeof g.id==='string'&&/^[\w-]{1,100}$/.test(g.id)&&!seen.has(g.id),'歌单标识重复或无效');
        const name=label(g.name,40);
        check(!names.has(name.toLowerCase()),'已有同名歌单');
        names.add(name.toLowerCase());seen.add(g.id);
        check(Array.isArray(g.ids)&&g.ids.length<=(g.id===favoriteId?2000:100)&&new Set(g.ids).size===g.ids.length,'每张歌单最多 100 首且不能重复');
        for(const id of g.ids)refs.add(id);
        return {id:g.id,name,ids:g.ids};
      });
      check(refs.size<=2000,'歌单最多关联 2000 首曲谱');
      const allowed=db.prepare(`SELECT 1 FROM catalog WHERE id=? AND active=1 UNION ALL
        SELECT 1 FROM cloud_scores s JOIN score_assets a ON s.song=a.id AND s.uid=a.owner WHERE s.uid=? AND s.song=?`);
      for(const id of refs){
        check(typeof id==='string'&&id.length<=120);
        if(!oldRefs.has(id)&&!allowed.get(id,uid,id))fail(403,'仅支持已上架曲谱或本人云谱');
      }
      const now=Date.now();
      for(const id of oldRefs)if(!refs.has(id))run('DELETE FROM cloud_scores WHERE uid=? AND song=? AND EXISTS(SELECT 1 FROM catalog WHERE id=?)',uid,id,id);
      for(const id of refs)if(!oldRefs.has(id))run('INSERT OR IGNORE INTO cloud_scores SELECT ?,id,? FROM catalog WHERE id=?',uid,now,id);
      save(uid,{revision:old.revision,groups});
    });
    return organizer(uid);
  }
  function forget(uid,id){
    const s=organizer(uid);
    if(!s.groups.some(g=>g.ids.includes(id))&&!Object.hasOwn(s.tags,id))return;
    for(const g of s.groups)g.ids=g.ids.filter(x=>x!==id);
    delete s.tags[id];save(uid,s);
  }
  function favorite(uid,id){
    const s=organizer(uid);
    if(!s.groups.some(g=>g.ids.includes(id))){
      check(new Set(s.groups.flatMap(g=>g.ids)).size<2000,'收藏已满');
      s.groups[0].ids.unshift(id);save(uid,s);
    }
  }
  return {policy,usage,profile,manage,organizer,organize,forget,favorite,nickname,setNickname,register,registration,signupAdmin,checkSignup};
}
