import {createHash,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,mkdtempSync,realpathSync,lstatSync,readFileSync,writeFileSync,unlinkSync,
  openSync,closeSync,fsyncSync,renameSync,rmSync,constants} from 'node:fs';
import {join,dirname,resolve,isAbsolute,relative,sep,delimiter} from 'node:path';
import {tmpdir} from 'node:os';

const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const extPattern=/^(mid|midi|gtp|gp[345x]?|mxl|musicxml|xml|pdf|webm|ogg|m4a|bin)$/;
const scores='(sha TEXT PRIMARY KEY,size INTEGER NOT NULL,extension TEXT NOT NULL)';
const recordings='(band TEXT,song TEXT,track INTEGER,owner TEXT,id TEXT UNIQUE,at REAL,speed REAL,shift INTEGER,sha TEXT NOT NULL,size INTEGER NOT NULL,extension TEXT NOT NULL,PRIMARY KEY(band,song,track))';
const mediaError=()=>Object.assign(Error('媒体文件不可用，请检查存储目录、权限或磁盘空间'),{status:503});
export function recordingExt(bytes){
  const b=Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  if(b.toString('ascii',4,8)==='ftyp')return 'm4a';
  if(b.toString('ascii',0,4)==='OggS')return 'ogg';
  return b.toString('hex',0,4)==='1a45dfa3'?'webm':'bin';
}

export function mediaRoot(file,env){
  if(env.RIFFROOM_STORAGE)return resolve(env.RIFFROOM_STORAGE);
  if(env.RIFFROOM_LOCATION==='share'){
    const folder=env.TRIM_DATA_SHARE_PATHS?.split(delimiter)[0];
    if(!folder||!isAbsolute(folder))throw Error('飞牛未提供应用共享目录');
    return join(realpathSync(folder),'Riffroom');
  }
  if(env.RIFFROOM_LOCATION==='custom'){
    const folder=env.RIFFROOM_FOLDER;
    if(!folder||!isAbsolute(folder))throw Error('请填写已授权的绝对目录路径');
    const real=realpathSync(folder);
    const allowed=(env.TRIM_DATA_ACCESSIBLE_PATHS||'').split(delimiter).filter(isAbsolute).some(path=>{
      try{
        const rel=relative(realpathSync(path),real);
        return !isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+sep);
      }catch{return false;}
    });
    if(!allowed)throw Error('请在飞牛应用设置中为乐队有谱授权所选目录的读写权限');
    return join(real,'Riffroom');
  }
  if(env.RIFFROOM_LOCATION&&env.RIFFROOM_LOCATION!=='private')throw Error('未知存储位置');
  return file===':memory:'?null:join(dirname(file),'storage');
}

function directory(dir,create){
  if(create)try{mkdirSync(dir,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}
  if(!lstatSync(dir).isDirectory())throw Error('存储路径不是普通目录');
}
function syncDir(dir){
  if(process.platform==='win32')return;
  const fd=openSync(dir,'r');
  try{fsyncSync(fd);}finally{closeSync(fd);}
}
function writeAtomic(path,data){
  const tmp=path+'.'+randomUUID()+'.tmp';
  const fd=openSync(tmp,'wx',0o600);
  try{
    try{writeFileSync(fd,data);fsyncSync(fd);}finally{closeSync(fd);}
    renameSync(tmp,path);
    syncDir(dirname(path));
  }finally{rmSync(tmp,{force:true});}
}

export function initMedia(db,file,env={}){
  const requested=mediaRoot(file,env);
  const root=requested||mkdtempSync(join(tmpdir(),'riffroom-'));
  if(!requested)process.once('exit',()=>rmSync(root,{recursive:true,force:true}));
  const legacy=db.prepare("SELECT name FROM pragma_table_info('score_bytes') WHERE name='data'").get();
  db.exec('CREATE TABLE IF NOT EXISTS media_store(singleton INTEGER PRIMARY KEY CHECK(singleton=1),identity TEXT NOT NULL)');
  const previous=db.prepare('SELECT identity FROM media_store').get();
  if(!previous)mkdirSync(root,{recursive:true,mode:0o700});
  directory(root,false);
  const marker=join(root,'.riffroom-store');
  const checkRoot=()=>{
    directory(root,false);
    if(!lstatSync(marker).isFile()||readFileSync(marker,'utf8')!==identity)
      throw Error('数据库与媒体目录不匹配，请恢复原来的存储路径');
  };
  let identity=previous?.identity;
  if(!identity){
    if(legacy&&file!==':memory:'){
      const backup=file+'.before-0.6-'+Date.now()+'.bak';
      db.prepare('VACUUM INTO ?').run(backup);
      const copy=new DatabaseSync(backup,{readOnly:true});
      try{
        if(copy.prepare('PRAGMA quick_check').get().quick_check!=='ok')throw Error('迁移前数据库备份校验失败');
      }finally{copy.close();}
      console.info('迁移前数据库已备份至',backup);
    }
    // Reserve this directory before migrating. Keep this ID on failure so retries are safe.
    identity=randomUUID();
    writeFileSync(marker,identity,{flag:'wx',mode:0o600,flush:true});
    syncDir(root);
    try{db.prepare('INSERT INTO media_store VALUES(1,?)').run(identity);}
    catch(e){unlinkSync(marker);throw e;}
  }
  checkRoot();
  const testFile=join(root,'.probe-'+randomUUID());
  writeFileSync(testFile,'',{flag:'wx',mode:0o600});
  unlinkSync(testFile);
  const locate=(kind,{sha,extension},create=false)=>{
    if(!['scores','recordings'].includes(kind)||!/^[a-f0-9]{64}$/.test(sha)||!extPattern.test(extension))throw mediaError();
    checkRoot();
    const base=join(root,kind),dir=join(base,sha.slice(0,2));
    directory(base,create);directory(dir,create);
    return join(dir,sha+'.'+extension);
  };
  function read(kind,entry){
    try{
      const path=locate(kind,entry);
      const stat=lstatSync(path);
      if(!stat.isFile()||stat.size!==entry.size||stat.size>16*1024*1024)throw mediaError();
      const fd=openSync(path,constants.O_RDONLY|(constants.O_NOFOLLOW||0));
      try{
        const data=readFileSync(fd);
        if(digest(data)!==entry.sha)throw mediaError();
        return data;
      }finally{closeSync(fd);}
    }catch{throw mediaError();}
  }
  function put(kind,bytes,extension,expected){
    const entry={sha:digest(bytes),size:bytes.byteLength,extension};
    if(expected&&entry.sha!==expected)throw Error('迁移终止，原谱校验失败');
    try{
      const path=locate(kind,entry,true);
      if(!lstatSync(path,{throwIfNoEntry:false})){
        writeAtomic(path,bytes);
        syncDir(dirname(dirname(path)));syncDir(root);
      }
      read(kind,entry);
      return entry;
    }catch{throw mediaError();}
  }
  if(legacy){
    // Each BLOB is copied and verified individually; the schema switches only after all files succeed.
    db.exec('PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE');
    try{
      db.exec('CREATE TABLE new_scores'+scores+'; CREATE TABLE new_stems'+recordings);
      const addScore=db.prepare('INSERT INTO new_scores VALUES(?,?,?)');
      for(const row of db.prepare('SELECT sha,data,(SELECT ext FROM score_assets a WHERE a.sha=b.sha LIMIT 1) ext FROM score_bytes b').iterate()){
        const meta=put('scores',row.data,row.ext||'bin',row.sha);
        addScore.run(meta.sha,meta.size,meta.extension);
      }
      const addStem=db.prepare('INSERT INTO new_stems VALUES(?,?,?,?,?,?,?,?,?,?,?)');
      for(const row of db.prepare('SELECT * FROM stems').iterate()){
        const meta=put('recordings',row.bytes,recordingExt(row.bytes));
        addStem.run(row.band,row.song,row.track,row.owner,row.id,row.at,row.speed,row.shift,meta.sha,meta.size,meta.extension);
      }
      db.exec('DROP TABLE score_bytes; DROP TABLE stems; ALTER TABLE new_scores RENAME TO score_bytes; ALTER TABLE new_stems RENAME TO stems');
      if(db.prepare('PRAGMA foreign_key_check').get())throw Error('迁移终止，数据库引用异常');
      db.exec('COMMIT');
    }catch(e){db.exec('ROLLBACK');throw e;}
    finally{db.exec('PRAGMA foreign_keys=ON');}
    try{db.exec('VACUUM; PRAGMA wal_checkpoint(TRUNCATE)');}catch{console.warn('迁移成功，可稍后执行 VACUUM 回收数据库空间');}
  }
  db.exec('CREATE TABLE IF NOT EXISTS score_bytes'+scores+'; CREATE TABLE IF NOT EXISTS stems'+recordings);
  if(previous&&!legacy){
    for(const [table,kind] of [['score_bytes','scores'],['stems','recordings']]){
      for(const entry of db.prepare('SELECT sha,size,extension FROM '+table).iterate()){
        const stat=lstatSync(locate(kind,entry));
        if(!stat.isFile()||stat.size!==entry.size)throw Error('媒体目录不完整，请检查原谱及录音备份');
      }
    }
  }
  db.exec("CREATE INDEX IF NOT EXISTS stem_hash ON stems(sha);"+
    "CREATE TABLE IF NOT EXISTS media_gc(kind TEXT,sha TEXT,extension TEXT,PRIMARY KEY(kind,sha,extension));"+
    "CREATE TRIGGER IF NOT EXISTS gc_scores AFTER DELETE ON score_bytes BEGIN INSERT OR IGNORE INTO media_gc VALUES('scores',OLD.sha,OLD.extension); END;"+
    "CREATE TRIGGER IF NOT EXISTS gc_stems AFTER DELETE ON stems BEGIN INSERT OR IGNORE INTO media_gc VALUES('recordings',OLD.sha,OLD.extension); END;");
  // Drain after commit only, rechecking ownership because a replacement can reuse the same file.
  function collect(){
    for(const entry of db.prepare('SELECT * FROM media_gc LIMIT 50').all()){
      const {kind,sha,extension}=entry;
      const table=kind==='scores'?'score_bytes':'stems';
      try{
        if(!db.prepare('SELECT 1 FROM '+table+' WHERE sha=? AND extension=?').get(sha,extension)){
          const path=locate(kind,entry);
          if(lstatSync(path,{throwIfNoEntry:false})?.isFile())unlinkSync(path);
        }
        db.prepare('DELETE FROM media_gc WHERE kind=? AND sha=? AND extension=?').run(kind,sha,extension);
      }catch{console.warn('媒体清理推迟，请检查存储目录');}
    }
  }
  collect();
  return {put,read,collect};
}
