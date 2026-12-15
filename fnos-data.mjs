import {DatabaseSync,backup} from 'node:sqlite';
import {closeSync,copyFileSync,constants,fsyncSync,lstatSync,mkdirSync,mkdtempSync,openSync,
  readdirSync,readFileSync,realpathSync,renameSync,rmdirSync,rmSync,writeFileSync} from 'node:fs';
import {basename,dirname,isAbsolute,join,relative,sep} from 'node:path';
import {randomUUID} from 'node:crypto';
import {mediaRoot} from './media.mjs';
import {createHub} from './hub.mjs';
import {verifyStorage} from './tools/check-storage.mjs';

// Called only by the fnOS entry point while cmd/main holds the lifecycle lock.
// The original files remain a rollback copy. Only the private pointer selects a new store.
const stat=p=>lstatSync(p,{throwIfNoEntry:false});
const dbName='riffroom.sqlite';
function requireDir(p){
  if(!stat(p)?.isDirectory())throw Error('目录不存在或不是普通目录：'+p);
}
function requireFile(p){
  if(!stat(p)?.isFile())throw Error('文件缺失或不是普通文件：'+p);
}
function sync(path,dir=false){
  if(dir&&process.platform==='win32')return;
  const fd=openSync(path,process.platform==='win32'?'r+':'r');
  try{fsyncSync(fd);}finally{closeSync(fd);}
}
function copyFile(from,to){
  requireFile(from);
  copyFileSync(from,to,constants.COPYFILE_EXCL);
  sync(to);
}
function copyTree(from,to){
  requireDir(from);
  mkdirSync(to,{mode:0o700});
  for(const name of readdirSync(from)){
    const source=join(from,name),dest=join(to,name);
    if(lstatSync(source).isDirectory())copyTree(source,dest);
    else copyFile(source,dest);
  }
  sync(to,true);
}
function inside(parent,child){
  const part=relative(parent,child);
  return !isAbsolute(part)&&part!=='..'&&!part.startsWith('..'+sep);
}
function request(state,env){
  const path=join(state,'data-request');
  let mode=env.wizard_data_mode||'keep',folder=env.wizard_data_parent||'';
  if(stat(path)){
    requireFile(path);
    const lines=readFileSync(path,'utf8').split('\n');
    if(lines.length!==3||lines[2]!=='')throw Error('数据目录请求格式错误');
    [mode,folder]=lines;
  }
  if(!['keep','private','custom'].includes(mode))throw Error('未知统一存储选项');
  if(mode==='custom'&&(!isAbsolute(folder)||/[\r\n\0]/.test(folder)))throw Error('请填写已授权的本地绝对父目录');
  return {mode,folder:mode==='custom'?folder:''};
}
function destination(state,choice,env){
  if(choice.mode==='private')return join(state,'Riffroom');
  if(choice.mode!=='custom'||!isAbsolute(choice.folder))throw Error('统一存储配置损坏');
  // Revalidate the real parent against fnOS permissions on every start.
  return mediaRoot('',{...env,RIFFROOM_STORAGE:'',RIFFROOM_LOCATION:'custom',RIFFROOM_FOLDER:choice.folder});
}
function paths(root){
  return {root,file:join(root,'database',dbName),media:join(root,'storage'),backups:join(root,'backups')};
}
function legacy(state,env){
  const file=join(state,dbName),locationFile=join(state,'media-location');
  let location=env.wizard_location||'private',folder=env.wizard_folder||'';
  if(stat(locationFile)){
    requireFile(locationFile);
    [location,folder]=readFileSync(locationFile,'utf8').split('\n');
  }
  if(location==='keep')location='private';
  const media=mediaRoot(file,{...env,RIFFROOM_STORAGE:'',RIFFROOM_LOCATION:location,RIFFROOM_FOLDER:folder});
  if(!stat(file)){
    if(stat(file+'-wal')||stat(file+'-shm')||stat(file+'-journal')||stat(join(media,'.riffroom-store'))||
       stat(join(media,'scores'))||stat(join(media,'recordings')))throw Error('检测到旧数据但数据库缺失，已拒绝新建空库');
    return null;
  }
  requireFile(file);
  return {file,media};
}
function assertDatabase(file){
  requireFile(file);
  if(!lstatSync(file).size)throw Error('数据库为空，拒绝初始化');
  for(const suffix of ['-wal','-shm','-journal'])if(stat(file+suffix))requireFile(file+suffix);
}
function identity(p){
  requireDir(p.media);
  const marker=join(p.media,'.riffroom-store');
  requireFile(marker);
  return readFileSync(marker,'utf8');
}
function activeStore(state,config,env){
  if(!config)return legacy(state,env);
  const root=destination(state,config,env);
  if(root!==config.root&&config.mode!=='private')throw Error('授权目录发生变化，拒绝切换数据');
  const p=paths(root);
  requireDir(root);requireDir(dirname(p.file));requireDir(p.backups);
  assertDatabase(p.file);
  if(!config.identity||identity(p)!==config.identity)throw Error('当前数据目录标识不匹配');
  return p;
}
function bind(env,p){
  return {...env,RIFFROOM_DB:p.file,RIFFROOM_STORAGE:p.media};
}
async function migrate(source,out,env){
  mkdirSync(dirname(out.file),{mode:0o700});
  if(source){
    assertDatabase(source.file);
    const db=new DatabaseSync(source.file,{readOnly:true});
    try{
      if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='users'").get())
        throw Error('源文件不是乐队有谱数据库');
      const hasMedia=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='media_store'").get();
      const id=hasMedia&&db.prepare('SELECT identity FROM media_store WHERE singleton=1').get()?.identity;
      if(id&&identity(source)!==id)throw Error('旧数据库与媒体标识不匹配');
      if(!id&&!db.prepare("SELECT 1 FROM pragma_table_info('score_bytes') WHERE name='data'").get())
        throw Error('旧媒体库标识缺失，无法安全迁移');
      console.info('生成 SQLite 一致快照，包含已提交的 WAL 数据');
      await backup(db,out.file,{rate:1024});
      if(id)copyTree(source.media,out.media);
    }finally{db.close();}
    if(source.backups)copyTree(source.backups,out.backups);
    else{
      mkdirSync(out.backups,{mode:0o700});
      for(const name of readdirSync(dirname(source.file))){
        if(name.startsWith(dbName+'.')&&name.endsWith('.bak'))
          copyFile(join(dirname(source.file),name),join(out.backups,name));
      }
    }
  }else mkdirSync(out.backups,{mode:0o700});
  // Run schema upgrades only against the candidate. This also initializes fresh installs.
  createHub(out.file,'',bind(env,out)).close();
  const checked=verifyStorage(out.file,out.media);
  console.info('数据库、原谱、录音和精校校验完成',checked);
  sync(out.file);sync(dirname(out.file),true);sync(out.backups,true);sync(out.root,true);
}

function emptyTarget(root){
  if(!stat(root))return true;
  requireDir(root);
  return readdirSync(root).length===0;
}

function validateExisting(p){
  console.info('检测到已有 Riffroom，正在校验数据，不复制旧库',p.root);
  try{
    requireDir(dirname(p.file));
    requireDir(p.backups);
    assertDatabase(p.file);
    if(!identity(p))throw Error('缺少媒体标识');
    console.info('已有数据校验完成',verifyStorage(p.file,p.media));
  }catch(error){
    throw Error('目标数据不完整或不可读，未覆盖或切换目录：'+p.root+' · '+error.message,{cause:error});
  }
}

async function migrateToEmpty(source,root,env){
  const parent=dirname(root);
  const temp=mkdtempSync(join(parent,'.riffroom-migration-'));
  const p=paths(root);
  console.info('准备统一数据目录',root);
  try{
    await migrate(source,paths(temp),env);
    if(stat(root)){
      if(!emptyTarget(root))throw Error('目标在迁移中被占用，拒绝覆盖');
      // POSIX renames over an empty directory atomically. Windows only accepts an absent path.
      if(process.platform==='win32')rmdirSync(root);
    }
    renameSync(temp,root);
    sync(parent,true);
  }catch(e){
    // Only remove our own incomplete staging directory. Never remove a source or final root.
    if(dirname(temp)===parent&&basename(temp).startsWith('.riffroom-migration-')&&stat(temp)?.isDirectory())
      rmSync(temp,{recursive:true,force:true});
    throw e;
  }
}

// A selected complete store is authoritative. It can be a manual copy after
// the original volume has already been disconnected or its grant revoked.
export async function prepareData(env){
  const state=realpathSync(env.RIFFROOM_FNOS_STATE);
  const pointer=join(state,'data-root.json');
  let config=null;
  if(stat(pointer)){
    requireFile(pointer);
    config=JSON.parse(readFileSync(pointer,'utf8'));
    if(!config?.root||!isAbsolute(config.root)||!config.identity)throw Error('统一存储配置损坏');
  }
  const choice=request(state,env);
  const current=()=>activeStore(state,config,env);
  const reuse=p=>{
    assertDatabase(p.file);
    return {env:bind(env,p),commit(){}};
  };
  if(choice.mode==='keep'){
    const active=current();
    if(active)return reuse(active);
    choice.mode='private';
  }
  const root=destination(state,choice,env);
  const previous=config?.mode==='private'?join(state,'Riffroom'):config?.root;
  if(root===previous)return reuse(current());
  const parent=dirname(root);
  requireDir(parent);
  const overlaps=dir=>inside(root,dir)||inside(dir,root);
  if(inside(root,state)||previous&&overlaps(previous))
    throw Error('目标不能与现有数据库或媒体目录重叠');
  if(choice.mode==='custom'&&stat(join(parent,'database',dbName)))
    throw Error('请填写 Riffroom 的上一级父目录');
  const p=paths(root);
  if(emptyTarget(root)){
    const source=current();
    if(source&&[source.media,dirname(source.file)===state?null:dirname(source.file)].filter(Boolean).some(overlaps))
      throw Error('目标不能与现有数据库或媒体目录重叠');
    await migrateToEmpty(source,root,env);
  }else{
    validateExisting(p);
  }
  return {env:bind(env,p),commit(){
    const config={...choice,root,identity:identity(p)};
    const next=pointer+'.'+randomUUID()+'.tmp';
    writeFileSync(next,JSON.stringify(config)+'\n',{mode:0o600,flag:'wx',flush:true});
    renameSync(next,pointer);
    sync(state,true);
    console.info('统一数据目录已启用',root);
  }};
}
