import {validHash} from './sidecar.mjs';

// Only the validated annotation snapshot is public. This never creates a
// grant on an asset, a band, or the owner's working copy.
export function createEditions({db,one,all,run,transaction,check,fail,key,cleanExtras}){
  db.exec(`CREATE TABLE IF NOT EXISTS edition_posts(
    id TEXT PRIMARY KEY,uid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    sha TEXT NOT NULL,digest TEXT NOT NULL REFERENCES extra_data(digest),
    note TEXT NOT NULL,updated INTEGER NOT NULL,revision INTEGER NOT NULL,UNIQUE(uid,sha));
    CREATE INDEX IF NOT EXISTS edition_score ON edition_posts(sha,updated DESC);
    CREATE INDEX IF NOT EXISTS edition_digest ON edition_posts(digest);
    CREATE TABLE IF NOT EXISTS edition_holds(
      post TEXT PRIMARY KEY,uid TEXT NOT NULL,sha TEXT NOT NULL,title TEXT NOT NULL,reason TEXT NOT NULL,
      updated INTEGER NOT NULL,UNIQUE(uid,sha));
    CREATE VIEW IF NOT EXISTS live_editions AS SELECT p.* FROM edition_posts p
      WHERE NOT EXISTS(SELECT 1 FROM edition_holds h WHERE h.post=p.id)
        AND NOT EXISTS(SELECT 1 FROM bans b WHERE b.uid=p.uid);
    CREATE TABLE IF NOT EXISTS edition_votes(
      post TEXT NOT NULL REFERENCES edition_posts(id) ON DELETE CASCADE,
      uid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      vote TEXT NOT NULL CHECK(vote IN ('like','inaccurate')), PRIMARY KEY(post,uid));`);
  const mine=(uid,sha)=>one('SELECT * FROM edition_posts WHERE uid=? AND sha=?',uid,sha);
  const authorized=(uid,data)=>{
    if(!uid)fail(401,'请先登录');
    if(data.account!==uid)fail(409,'账号已切换，请重新打开');
  };
  function publish(uid,sha,digest,publication,now){
    const {note,revision,id}=publication;
    check(typeof note==='string'&&note.length<=500,'备注最多 500 个字符');
    if(one('SELECT 1 FROM edition_holds WHERE uid=? AND sha=?',uid,sha))fail(403,'该精校已被管理员下架，暂不能再次发布');
    const prior=mine(uid,sha);
    if((prior?.revision??0)!==revision||(prior?.id??null)!==id)fail(409,'发布状态已变化，请重新打开');
    if(prior){
      if(prior.digest!==digest)run('DELETE FROM edition_votes WHERE post=?',prior.id);
      run('UPDATE edition_posts SET digest=?,note=?,updated=?,revision=revision+1 WHERE id=?',digest,note.trim(),now,prior.id);
    }else run('INSERT INTO edition_posts VALUES(?,?,?,?,?,?,1)',key(),uid,sha,digest,note.trim(),now);
    const total=one('SELECT sum(size) bytes FROM edition_posts JOIN extra_data USING(digest) WHERE uid=?',uid);
    check(total.bytes<=64*1024*1024,'已发布精校总量超过 64 MB，请先撤回部分精校');
  }
  function remove(uid,sha){
    run('DELETE FROM edition_posts WHERE uid=? AND sha=?',uid,sha);
  }
  function handle(action,uid,data,now){
    const {sha256:sha,id,revision}=data;
    check(validHash(sha),'原谱标识无效');
    if(action==='edition-list'){
      const offset=data.offset??0;
      check(Number.isSafeInteger(offset)&&offset>=0);
      const rows=all(`SELECT p.id,p.note,p.updated,p.revision,h.name AS author,p.uid=? AS mine,
        count(CASE WHEN v.vote='like' THEN 1 END) AS likes,
        count(CASE WHEN v.vote='inaccurate' THEN 1 END) AS inaccurate,
        max(CASE WHEN v.uid=? THEN v.vote END) AS vote
        FROM live_editions p JOIN public_users h ON h.id=p.uid LEFT JOIN edition_votes v ON v.post=p.id
        WHERE p.sha=?
        GROUP BY p.id ORDER BY mine DESC,likes DESC,inaccurate,p.updated DESC,p.id LIMIT 7 OFFSET ?`,uid,uid,sha,offset);
      const held=uid&&one('SELECT reason FROM edition_holds WHERE uid=? AND sha=?',uid,sha);
      return {items:rows.slice(0,6),more:rows.length>6,held:held?.reason};
    }
    if(action==='edition-publish'){
      authorized(uid,data);
      const current=one('SELECT digest FROM extra_links WHERE scope=? AND song=?','user:'+uid,sha);
      if(!current||current.digest!==data.digest)fail(409,'个人精校已变化，请刷新后再发布');
      transaction(()=>{publish(uid,sha,current.digest,data,now);cleanExtras();});
      return {ok:true};
    }
    if(typeof id!=='string'||!Number.isInteger(revision))fail(400,'请选择精校');
    const post=one('SELECT * FROM live_editions WHERE id=? AND sha=?',id,sha);
    if(!post)fail(404,'精校已撤回或不可用');
    if(post.revision!==revision)fail(409,'精校已更新，请刷新后再操作');
    if(action==='edition-read'){
      return {extra:JSON.parse(one('SELECT body FROM extra_data WHERE digest=?',post.digest).body)};
    }
    authorized(uid,data);
    if(action==='edition-withdraw'){
      if(post.uid!==uid)fail(403,'只能撤回自己的精校');
      transaction(()=>{remove(uid,sha);cleanExtras();});
    }else{
      check(action==='edition-vote'&&[null,'like','inaccurate'].includes(data.vote));
      if(post.uid===uid)fail(403,'不能评价自己的精校');
      if(!data.vote)run('DELETE FROM edition_votes WHERE post=? AND uid=?',id,uid);
      else run('INSERT INTO edition_votes VALUES(?,?,?) ON CONFLICT(post,uid) DO UPDATE SET vote=excluded.vote',id,uid,data.vote);
    }
    return {ok:true};
  }
  return {handle,publish,remove};
}
