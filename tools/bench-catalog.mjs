import {createHub} from '../hub.mjs';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import assert from 'node:assert/strict';
// Synthetic metadata only. No external services or real user files.
const dir=mkdtempSync(join(tmpdir(),'riff-bench-'));
const path=join(dir,'bench.sqlite');
const hub=createHub(path);
const db=new DatabaseSync(path);
try{
  db.exec(`BEGIN;
    INSERT INTO users VALUES ('fixture','演示账号','',X'00');
    INSERT INTO handles VALUES ('fixture','演示乐手','演示乐手','123456','fixture-public');
    CREATE TEMP TABLE n AS WITH RECURSIVE seq(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM seq WHERE x<10000) SELECT x FROM seq;
    INSERT INTO score_bytes SELECT printf('%064x',x),1,'gp' FROM n;
    INSERT INTO catalog SELECT 't'||x,printf('%064x',x),'gp','示例曲目'||x,'甲','乐队合奏','内部测试',3,120,5,'',1,x+100,1 FROM n;
    INSERT INTO lists SELECT 'L'||x,'fixture','local'||x,'示例歌单'||x,x FROM n WHERE x<=60;
    INSERT INTO entries SELECT 'L'||a.x,'t'||(100*(a.x-1)+b.x),b.x FROM n a JOIN n b ON b.x<=100 WHERE a.x<=60;
    COMMIT;`);
  for(const [action,body] of [['catalog',{limit:24,offset:9000}],['catalog',{groupWorks:true,limit:24,offset:9000}],['catalog',{q:'示例曲目9999'}],['catalog',{q:'slqm9999'}],['catalog',{q:'shiliqumu9999'}],['home',{}],['home',{summary:true}]]){
    const times=[];
    let size;
    for(let i=0;i<12;i++){
      const headers={host:'127.0.0.1',origin:'http://127.0.0.1','x-riffroom':'1'};
      const req=Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),{headers,method:'POST',socket:{remoteAddress:'127.0.0.1'}});
      let output;
      const t=performance.now();
      await hub(req,{setHeader(){},writeHead(status){assert.equal(status,200);},end(x){output=x;}},'/hub/'+action);
      if(i>1)times.push(performance.now()-t);
      size=Buffer.byteLength(output);
      const result=JSON.parse(output);
      if(action==='home'){assert.equal(result.lists.length,60);if(body.summary)assert(size<20000&&!result.lists[0].songs);}
      else assert.equal(result.items.length,body.q?1:24);
    }
    console.log(action,body,'median ms',times.sort((a,b)=>a-b)[5].toFixed(2),'bytes',size);
  }
}finally{db.close();hub.close();rmSync(dir,{recursive:true,force:true});}
