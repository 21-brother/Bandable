import {validateExtra,validateSections} from './sidecar.mjs';
import initial from './official-sections.json' with {type:'json'};

// Keep an independent snapshot. Editing or withdrawing a public post never changes it.
export function createOfficial({db,one,run,library,check,fail,media,rater}){
  db.exec(`CREATE TABLE IF NOT EXISTS official_editions(
    song TEXT PRIMARY KEY REFERENCES catalog(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL, body TEXT, editor TEXT, updated INTEGER NOT NULL)`);
  // A null body records an explicit withdrawal, including across restarts.
  run(`INSERT OR IGNORE INTO official_editions(song,revision,body,updated)
       SELECT id,1,?,? FROM catalog WHERE sha=?`,JSON.stringify(initial),Date.now(),initial.sha256);
  function access(me,data,write){
    if(write&&(!me?.admin||data.account!==me.id))fail(403,'仅管理员可以设置官方精校');
    check(typeof data.id==='string'&&data.id.length<=120);
    const item=library.get(data.id);
    if(!item||item.sha!==data.sha256||item.ext==='pdf'||
      !(me?.admin?!library.meta(item).unavailable:library.canOpen(me?.id??'',item.id)))fail(404,'曲谱不可用');
    return item;
  }
  function get(me,data){
    const item=access(me,data,false);
    const row=one('SELECT body,revision FROM official_editions WHERE song=?',item.id);
    return {revision:row?.revision??0,edition:row?.body?JSON.parse(row.body):null};
  }
  async function save(me,data,guard){
    const {sha,ext,id}=access(me,data,true);
    const {mode,revision}=data;
    check(['sections','full','remove'].includes(mode)&&Number.isSafeInteger(revision)&&revision>=0,'请重新打开曲谱');
    let body=null;
    if(mode!=='remove'){
      const bytes=media.read('scores',one('SELECT * FROM score_bytes WHERE sha=?',sha));
      const lengths=await rater.durations(bytes,sha);
      if(!lengths)fail(422,'原谱解析失败，未修改官方精校');
      try{
        const count=lengths.length;
        if(data.count!==count)throw Error();
        if(mode==='sections'){
          body={mode,sha256:sha,count,sections:validateSections(data.sections,count)};
        }else{
          const bars=lengths.map(duration=>({calculateDuration:()=>duration}));
          const extra=validateExtra(data.extra,sha,bars);
          if(extra.ext!==ext)throw Error();
          body={mode,extra};
        }
      }catch{fail(400,'请核对原谱版本、小节和精校内容');}
    }
    guard();
    access(me,data,true);
    const prior=one('SELECT revision FROM official_editions WHERE song=?',id);
    if((prior?.revision??0)!==revision)fail(409,'官方精校已更新，请重新打开曲谱后再操作');
    run(`INSERT INTO official_editions(song,revision,body,editor,updated) VALUES(?,?,?,?,?)
         ON CONFLICT(song) DO UPDATE SET revision=excluded.revision,body=excluded.body,
         editor=excluded.editor,updated=excluded.updated`,id,revision+1,body?JSON.stringify(body):null,me.id,Date.now());
    return {edition:body,revision:revision+1};
  }
  return {get,save};
}
