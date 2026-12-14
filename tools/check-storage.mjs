import {DatabaseSync} from 'node:sqlite';
import {join,resolve} from 'node:path';
import {lstatSync,readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';

// Run against an offline backup or a stopped service. Never run migrations here.
export function verifyStorage(database,folder){
  const root=resolve(folder);
  const db=new DatabaseSync(database,{readOnly:true});
  try{
    db.exec('PRAGMA query_only=ON; BEGIN');
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok','数据库完整性检查失败');
    assert(!db.prepare('PRAGMA foreign_key_check').get(),'数据库中存在损坏的外键');
    const marker=join(root,'.riffroom-store');
    assert(lstatSync(root).isDirectory()&&lstatSync(marker).isFile(),'缺少媒体目录标识');
    assert(readFileSync(marker,'utf8')===db.prepare('SELECT identity FROM media_store').get()?.identity,'数据库和媒体目录不匹配');
    for(const table of ['entries','scores','cloud_scores']){
      const missing=db.prepare('SELECT 1 FROM '+table+' r LEFT JOIN catalog c ON r.song=c.id LEFT JOIN score_assets a ON r.song=a.id '+
        (table==='cloud_scores'?'AND r.uid=a.owner ':'')+'WHERE a.id IS NULL AND c.id IS NULL LIMIT 1').get();
      assert(!missing,table+' 存在无效的原谱引用');
    }
    const sum=b=>createHash('sha256').update(b).digest('hex');
    let files=0,bytes=0,extras=0;
    for(const [kind,table] of [['scores','score_bytes'],['recordings','stems']]){
      for(const row of db.prepare('SELECT DISTINCT sha,extension,size FROM '+table).iterate()){
        const {sha,extension,size}=row;
        assert(/^[a-f0-9]{64}$/.test(sha)&&/^[a-z0-9]{1,10}$/.test(extension),'文件索引损坏');
        const dir=join(root,kind,sha.slice(0,2));
        assert(lstatSync(join(root,kind)).isDirectory()&&lstatSync(dir).isDirectory(),'无效媒体子目录');
        const path=join(dir,sha+'.'+extension),stat=lstatSync(path);
        assert(stat.isFile()&&stat.size===size&&size<=16*1024*1024,'媒体大小异常 '+sha);
        assert(sum(readFileSync(path))===sha,'媒体摘要不匹配 '+sha);
        files++;bytes+=size;
      }
    }
    for(const entry of db.prepare('SELECT * FROM extra_data').iterate()){
      assert(sum(entry.body)===entry.digest&&Buffer.byteLength(entry.body)===entry.size,'精校数据校验失败');
      extras++;
    }
    return {files,bytes,extras};
  }finally{db.close();}
}
if(import.meta.main){
  const [file,folder]=process.argv.slice(2);
  if(!file||!folder)throw Error('用法 node tools/check-storage.mjs 数据库文件 媒体根目录');
  console.log('离线数据校验通过',verifyStorage(file,folder));
}
