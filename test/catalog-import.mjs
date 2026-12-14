import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {importLibrary,planImports} from '../web/import-library.js';

const item=i=>{
  const bytes=Buffer.from('GP-'+i);
  return {title:'版本'+i,sha:createHash('sha256').update(bytes).digest('hex'),file:bytes.toString('base64')};
};
const file=items=>new File([JSON.stringify({format:'riffroom-library',items})],'batch.riffpack');
const many=Array.from({length:205},(_,i)=>item(i));
const files=[file(many),file([item(7)]),new File(['GP-205'],'test.gp')];
const plan=await planImports(files);
assert.equal(plan.duplicates,1);
assert.deepEqual(await Promise.all(plan.batches.map(async b=>JSON.parse(await b.pack.text()).items.length)),[100,100,6]);
const a=new File([new Uint8Array(7*1024*1024)],'large.pdf');
const b=new File([new Uint8Array(6*1024*1024)],'smaller.pdf');
assert.equal((await planImports([a,b])).batches.length,2);
await assert.rejects(planImports([file([{...item(1),sha:item(2).sha}])]),/校验/);
await assert.rejects(planImports([file([...many.map((v,i)=>({...v,id:'x'+i})),{...item(300),id:'x0'}])]),/编号冲突/);
const view=new Map();
const element=()=>({append(){},querySelector(){return element()},closest(){return element()},addEventListener(){},replaceChildren(){},close(){this.open=false}});
const get=id=>{if(!view.has(id))view.set(id,element());return view.get(id);};
const original=globalThis.document;
globalThis.document={createElement:element,getElementById:get};
try{
  const input=get('import-files'),submit=get('import-submit'),summary=get('import-summary'),pause=get('import-pause');
  let calls=[],refreshes=0,mode='pause',verified=[];
  const request=async(action,body,opts)=>{
    if(action==='catalog-admin'){
      assert.deepEqual(body.ids,verified.map(x=>x.id));
      if(mode==='denied')throw Object.assign(Error('登录过期'),{rejected:true});
      return {items:verified};
    }
    const {items}=JSON.parse(await body.text());
    calls.push([opts.preview,items.length]);
    assert.equal(opts.publish,false);
    const r={tagSchema:2,preview:opts.preview,items:items.map(v=>({...v,review:true,skip:false})),added:items.length,skipped:0,published:0,refreshed:0};
    if(opts.preview)return r;
    if(mode==='pause')pause.onclick();
    if(mode==='lost'||mode==='denied'){
      verified=items.map(x=>({id:'import-'+x.sha,sha:x.sha,state:'draft',difficulty:3}));
      throw Error('请求超时');
    }
    return r;
  };
  const clear=importLibrary({open:id=>get(id).open=true,account:()=>1,refresh:async()=>{refreshes++},request});
  get('catalog-import').onclick();input.files=files;await input.onchange();
  assert.deepEqual(calls,[[true,100],[true,100],[true,6]]);
  await Promise.all([submit.onclick(),submit.onclick()]);
  assert.match(summary.textContent,/已暂停/);
  assert.equal(refreshes,1);
  mode='denied';await submit.onclick();
  assert.equal(submit.textContent,'再次核对');
  mode='ok';await submit.onclick();
  assert.deepEqual(calls.slice(3),[[false,100],[false,100],[false,6]]);
  assert.match(summary.textContent,/导入完成/);
  assert.match(summary.textContent,/草稿 206 份/);
  assert(submit.disabled);
  clear();
}finally{
  if(original===undefined)delete globalThis.document;
  else globalThis.document=original;
}
console.log('Multi-pack preflight, split, duplicate, pause and dropped receipt recovery passed.');
