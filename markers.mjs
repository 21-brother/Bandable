import {validHash} from './sidecar.mjs';

const maxMarks=10_000;

// Personal positions are independent of the media store. A bookmark must
// never grant permission to read a score or keep a deleted file alive.
export function createMarkers({db,one,all,run,check,fail,label,key,library}){
  db.exec(`CREATE TABLE IF NOT EXISTS playback_marks(
    id TEXT PRIMARY KEY,uid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    sha TEXT NOT NULL,title TEXT NOT NULL,ext TEXT NOT NULL,tick INTEGER NOT NULL,
    bar INTEGER NOT NULL,ms INTEGER NOT NULL,name TEXT NOT NULL,color TEXT NOT NULL,
    updated INTEGER NOT NULL,revision INTEGER NOT NULL DEFAULT 1,
    loop TEXT NOT NULL DEFAULT '',UNIQUE(uid,sha,tick,loop));
    CREATE INDEX IF NOT EXISTS playback_marks_by_user ON playback_marks(uid,updated DESC);`);
  const columns='id,sha,title,ext,tick,bar,ms,name,color,updated,revision,loop';
  const decode=row=>row&&{...row,loop:row.loop?JSON.parse(row.loop):null};
  function range(value){
    if(value==null)return '';
    const {from,to,startTick,endTick,exact}=value;
    check([from,to,startTick,endTick].every(Number.isSafeInteger)&&from>=1&&to>=from&&
      startTick>=0&&endTick>startTick&&typeof exact==='boolean','循环范围无效');
    return JSON.stringify({from,to,startTick,endTick,exact});
  }
  const get=(uid,id)=>decode(one('SELECT '+columns+' FROM playback_marks WHERE uid=? AND id=?',uid,id));
  function source(me,sha){
    const score=one('SELECT id FROM catalog WHERE sha=?',sha);
    if(score&&library.canOpen(me.id,score.id))return library.meta(library.get(score.id));
    const asset=one(`SELECT a.id,a.title,a.ext,a.sha FROM score_assets a
      WHERE a.sha=? AND (a.owner=? OR EXISTS(
        SELECT 1 FROM scores s JOIN members m ON s.band=m.band WHERE s.song=a.id AND m.uid=?))
      ORDER BY a.owner=? DESC LIMIT 1`,sha,me.id,me.id,me.id);
    if(asset)return {...asset,asset:asset.id,filename:asset.title+'.'+asset.ext};
    if(score&&me.admin){
      const item=library.meta(library.get(score.id));
      if(!item.unavailable)return item;
    }
    return null;
  }
  return (action,me,data,now)=>{
    const uid=me.id;
    if(data.account!==uid)fail(409,'账号已切换，请刷新标签');
    if(action==='marker-list')return {limit:maxMarks,items:all('SELECT '+columns+' FROM playback_marks WHERE uid=? ORDER BY updated DESC,id',uid).map(decode)};
    const old=data.id===undefined?null:get(uid,label(data.id,48));
    if(!old&&(action!=='marker-save'||data.id!==undefined))fail(404,'标签不存在或已删除');
    if(action==='marker-open')return {song:source(me,old.sha)};
    if(old&&old.revision!==data.revision)fail(409,'标签已在其他设备更新，请刷新后重试');
    if(action==='marker-delete'){
      run('DELETE FROM playback_marks WHERE uid=? AND id=?',uid,old.id);
      return {ok:true};
    }
    const name=label(data.name,48),color=data.color;
    check(typeof color==='string'&&/^#[a-fA-F0-9]{6}$/.test(color),'请选择有效的颜色');
    if(old){
      run('UPDATE playback_marks SET name=?,color=?,updated=?,revision=revision+1 WHERE uid=? AND id=?',name,color,now,uid,old.id);
      return {mark:get(uid,old.id)};
    }
    const {sha,ext,tick,bar,ms}=data;
    check(validHash(sha)&&['gp','gtp','gp3','gp4','gp5','gpx','mxl','xml','musicxml'].includes(ext),'请选择有效的可播放曲谱');
    check(Number.isSafeInteger(tick)&&tick>=0&&Number.isSafeInteger(bar)&&bar>0&&Number.isSafeInteger(ms)&&ms>=0,'播放位置无效');
    const loop=range(data.loop);
    if(one('SELECT 1 FROM playback_marks WHERE uid=? AND sha=? AND tick=? AND loop=?',uid,sha,tick,loop))fail(409,'这个位置已有标签，请刷新后编辑');
    const id=key();
    const inserted=run(`INSERT INTO playback_marks(id,uid,sha,title,ext,tick,bar,ms,name,color,updated,loop)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE NOT EXISTS (
        SELECT 1 FROM playback_marks WHERE uid=? LIMIT 1 OFFSET ?
      )`,id,uid,sha,label(data.title,200),ext,tick,bar,ms,name,color.toLowerCase(),now,loop,uid,maxMarks-1);
    if(!inserted.changes)fail(422,'每个账号最多保存 '+maxMarks+' 个播放标签，请先删除部分标签');
    return {mark:get(uid,id)};
  };
}
