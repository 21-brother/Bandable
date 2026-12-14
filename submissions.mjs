import {validateScore} from './safety.mjs';

export function createSubmissions({db,one,all,run,transaction,fail,check,label,key,hash,library,media,take}){
  db.exec(`CREATE TABLE IF NOT EXISTS submissions(
    id TEXT PRIMARY KEY,uid TEXT NOT NULL REFERENCES users(id),sha TEXT NOT NULL,ext TEXT NOT NULL,
    title TEXT NOT NULL,author TEXT NOT NULL,instrument TEXT NOT NULL,difficulty INTEGER NOT NULL,
    tags TEXT NOT NULL,source TEXT NOT NULL,rights TEXT NOT NULL,evidence TEXT NOT NULL,
    state TEXT NOT NULL,created INTEGER NOT NULL,updated INTEGER NOT NULL,
    reviewer TEXT,reason TEXT,score TEXT);
    CREATE UNIQUE INDEX IF NOT EXISTS one_pending ON submissions(sha) WHERE state='pending';
    CREATE INDEX IF NOT EXISTS author_history ON submissions(uid,created DESC);
    CREATE INDEX IF NOT EXISTS review_queue ON submissions(state,created);
    CREATE INDEX IF NOT EXISTS score_review ON submissions(score);
    CREATE TABLE IF NOT EXISTS submission_credits(id TEXT PRIMARY KEY REFERENCES submissions(id) ON DELETE CASCADE,version TEXT,arranger TEXT,transcriber TEXT);`);
  return async function submission(action,me,d,bytes,now,grading){
    if(!me)fail(401,'请先登录');
    const uid=me.id;
    if(d.account!==uid)fail(409,'账号已变化，请刷新后重试');
    if(action==='my-submissions'){
      const offset=d.offset??0;
      check(Number.isSafeInteger(offset)&&offset>=0);
      const items=all(`SELECT s.id,s.title,s.author,s.created,s.updated,s.state,s.reason,s.score,c.active
        FROM submissions s LEFT JOIN catalog c ON c.id=s.score WHERE s.uid=? ORDER BY s.created DESC,s.id LIMIT 21 OFFSET ?`,uid,offset);
      return {items:items.slice(0,20),more:items.length>20};
    }
    if(action==='submit-score'){
      take('submission:'+uid,8,2);
      const {title,author,instrument,difficulty,source,tags}=library.fields({...d,tags:'',difficulty:0});
      const credit=['version','arranger','transcriber'].map(k=>d[k]?label(d[k],100):'');
      check(['original','licensed','public-domain'].includes(d.rights)&&d.confirmed===true,'请说明来源并确认分享权限');
      const evidence=label(d.evidence,600);
      const ext=d.ext;
      validateScore(bytes,ext);
      const sha=hash(bytes),id=key();
      transaction(()=>{
        if(one('SELECT 1 FROM catalog WHERE sha=?',sha))fail(409,'曲库中已有相同原谱，请勿重复投稿');
        if(one("SELECT 1 FROM submissions WHERE sha=? AND state='pending'",sha))fail(409,'这份原谱正在审核');
        const quota=one(`SELECT COUNT(*) n,COALESCE(SUM(b.size),0) used FROM submissions s JOIN score_bytes b ON b.sha=s.sha WHERE s.uid=? AND s.state='pending'`,uid);
        check(quota.n<20&&quota.used+bytes.length<=64*1024*1024,'待审核投稿上限为 20 首、64 MiB');
        if(one('SELECT count(*) n FROM submissions WHERE uid=? AND created>?',uid,now-86400000).n>=40)fail(429,'24 小时内最多投稿 40 次');
        library.store(bytes,ext,sha);
        run(`INSERT INTO submissions(id,uid,sha,ext,title,author,instrument,difficulty,tags,source,rights,evidence,state,created,updated)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'pending',?,?)`,id,uid,sha,ext,title,author,instrument,difficulty,tags,source,d.rights,evidence,now,now);
        run('INSERT INTO submission_credits VALUES(?,?,?,?)',id,...credit);
      });
      return {id,state:'pending'};
    }
    const withdraw=action==='withdraw-score';
    if(!withdraw&&!me.admin)fail(403,'仅管理员可审核');
    const id=label(d.id,48);
    const row=one('SELECT * FROM submissions WHERE id=?',id);
    if(!row||withdraw&&row.uid!==uid)fail(404,'未找到投稿');
    if(row.state!=='pending')fail(409,'该投稿已经处理，请刷新');
    if(action==='review-file')return media.read('scores',one('SELECT * FROM score_bytes WHERE sha=?',row.sha));
    const state=withdraw?'withdrawn':d.decision,reason=withdraw?'投稿人撤回':label(d.reason,300);
    if(!withdraw){
      check(['approved','rejected'].includes(state)&&d.sha===row.sha,'请核对本次审核的原件');
      if(row.uid===uid)fail(403,'不能审核本人的投稿，请由另一名管理员处理');
    }
    let score=null,level=0;
    if(state==='approved'){
      check(d.confirmed===true,'请确认已核对来源及授权');
      const original=media.read('scores',one('SELECT * FROM score_bytes WHERE sha=?',row.sha));
      validateScore(original,row.ext);
      level=await grading.rate(original,row.ext,row.sha);
      grading.guard();
    }
    transaction(()=>{
      if(state==='approved'){
        if(!one("SELECT 1 FROM submissions WHERE id=? AND state='pending' AND sha=?",id,row.sha))
          fail(409,'该投稿已经处理，请刷新');
        if(one('SELECT 1 FROM bans WHERE uid=?',row.uid))fail(409,'该投稿人已被封禁');
        if(one('SELECT 1 FROM catalog WHERE sha=?',row.sha))fail(409,'原谱已经入库，请驳回重复投稿');
        score='score:'+key();
        run('INSERT INTO catalog VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,1)',score,row.sha,row.ext,row.title,row.author,row.instrument,row.source,level,null,null,row.tags,1,-now);
        library.initialRating(score,level,false);
        const credit=one('SELECT * FROM submission_credits WHERE id=?',id);
        if(credit)library.credits(score,credit);
        run('INSERT INTO catalog_log VALUES(?,?,?,?,?)',uid,score,'approve',now,JSON.stringify({submission:id,title:row.title,source:row.source}));
      }
      run('UPDATE submissions SET state=?,reviewer=?,reason=?,score=?,updated=? WHERE id=?',state,uid,reason,score,now,id);
      if(!withdraw)run('INSERT INTO decisions VALUES(?,?,?,?,?,?)',uid,'submission',id,state,reason,now);
      if(!score)run(`DELETE FROM score_bytes WHERE sha=? AND NOT EXISTS(SELECT 1 FROM score_assets WHERE sha=?)
        AND NOT EXISTS(SELECT 1 FROM catalog WHERE sha=?) AND NOT EXISTS(SELECT 1 FROM submissions WHERE sha=? AND state='pending')`,row.sha,row.sha,row.sha,row.sha);
    });
    return {id,state,score};
  };
}
