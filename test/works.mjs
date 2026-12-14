import {musicBrainz} from '../musicbrainz.mjs';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {createHub} from '../hub.mjs';
import {createCaptcha} from '../captcha.mjs';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const dir=mkdtempSync(join(tmpdir(),'rr-catalog-'));
const file=join(dir,'test.db');
let hub=createHub(file,'',{},createCaptcha({},{generate:()=> '01734'}));
const origin='http://127.0.0.1:18376';
const cookies={};
async function call(who,path,data={},status=200,blob){
  const raw=blob??Buffer.from(JSON.stringify(data));
  const headers={host:'127.0.0.1:18376',origin,'x-riffroom':'1',cookie:cookies[who]??'',
    'x-score':encodeURIComponent(JSON.stringify(data)),authorization:'Bearer '+who};
  const req=Object.assign(Readable.from([raw]),{headers,method:'POST',socket:{remoteAddress:'127.0.0.1'}});
  let result;
  const res={setHeader(k,v){if(k==='Set-Cookie')cookies[who]=v.split(';')[0];},writeHead(s){this.status=s;},end(x){result=x;}};
  await hub(req,res,'/hub/'+path);
  assert.equal(res.status,status,path+' '+String(result).slice(0,120));
  return typeof result==='string'?JSON.parse(result):Buffer.from(result);
}
const password='example-'+Date.now();
async function signup(name,status){
  const {id:captchaId}=await call(name,'captcha');
  return call(name,'register',{name,password,captchaId,captchaCode:'01734'},status);
}
for(const name of ['A','B','C'])await signup(name,200);

const admin=(await call('A','home')).me.id;
const uid=(await call('B','home')).me.id;
hub.close();
hub=createHub(file,'',{RIFFROOM_ADMIN_IDS:admin});
try{
  assert((await call('A','home')).me.admin);


  const mbid='3e4fac01-1751-41e5-a5bd-e624d44a4f92';
  const record='bb47e44c-8f61-4f90-a78c-4f4bc4115671';
  let n=0;
  const create=(title,author,active=true,instrument='钢琴')=>call('A','catalog-create',
    {title,author,source:'私人来源',ext:'musicxml',instrument,active,difficulty:2,confirmed:true},
    200,Buffer.from('<score-partwise version="4.0"><part-list/><!--'+(++n)+'--></score-partwise>'));
  const a=await create('花の塔','さユり'),b=await create('花の塔（乐队版）','さユり',true,'乐队合奏');
  const draft=await create('花の塔（指弹）','さユり',false);
  const other=await create('花の塔','其他歌手');
  const publicWorks=opts=>call('anon','catalog',{groupWorks:true,...opts});
  const get=async r=>(await call('A','catalog-admin',{id:r.id})).items[0];
  const group=await publicWorks({q:'花の塔'});
  assert.equal(group.total,2);assert.equal(group.items.length,2);
  assert.equal((await publicWorks({limit:1,offset:1})).items.length,1);
  assert.equal((await call('anon','catalog')).total,3);
  const v1=await get(a);
  const id=v1.work.id;
  assert.equal(v1.work.versions,3);
  assert.equal((await get(b)).work.id,id);
  const visible=(await publicWorks({genre:'乐队'})).items[0];
  assert.equal(visible.id,b.id);assert.equal(visible.work.versions,2);
  assert(!JSON.stringify(group).includes('私人来源'));
  assert.equal((await call('anon','catalog',{workId:id})).total,2);
  assert.equal((await publicWorks({artistId:v1.work.artistId})).total,1);
  assert.equal((await publicWorks({q:'指弹'})).total,0);
  const update=(mode,row,profile)=>({account:admin,mode,items:[{id:row.id,revision:row.revision}],workId:row.work.id,revision:row.work.revision,profile});
  const profile={title:'花の塔',artist:'さユり',alias:'花之塔',album:'测试专辑',year:'2022',mbid,bpm:168,composer:'示例作曲'};
  const request=update('edit',v1,profile);
  await call('B','catalog-work',request,403);
  await call('A','catalog-work',{...request,account:uid},409);
  await call('A','catalog-work',update('edit',v1,{...profile,mbid:'bad'}),400);
  await call('B','music-match',{account:uid,mbid},403);
  await call('A','music-match',{account:admin,mbid},503);
  assert.equal((await call('A','catalog-work',request)).affected,3);
  await call('A','catalog-work',request,409);
  assert.equal((await publicWorks({q:'花之塔'})).items[0].work.mbid,mbid);
  assert.equal((await publicWorks({q:'示例作曲'})).total,1);
  assert.equal((await get(draft)).active,0);
  assert.equal((await get(a)).sha,a.sha);
  const target=await get(a),from=await get(other);
  const move={...update('move',from),workId:id,revision:target.work.revision};
  await call('A','catalog-work',update('edit',from,profile),409);
  await call('A','catalog-work',{...move,items:[...move.items,{id:b.id,revision:99}]},409);
  assert.equal((await publicWorks()).total,2);
  await call('A','catalog-work',move);
  assert.equal((await publicWorks()).total,1);
  await call('A','catalog-work',update('split',await get(other),{title:'花の塔',artist:'其他歌手'}));
  assert.equal((await publicWorks()).total,2);
  const c=await create('春风十里（简化版）','同名乐队');
  const d=await create('春风十里','同名乐队');
  assert.equal((await publicWorks({q:'春风十里'})).total,1);
  const stale=await get(d);
  await call('A','catalog-edit',{...c,title:'新曲目',active:true});
  assert.equal((await publicWorks({q:'新曲目'})).items[0].work.title,'新曲目');
  await call('A','catalog-work',update('edit',stale,profile),409);
  await create('未知歌曲','未知');await create('未知歌曲','未知');
  assert.equal((await publicWorks({q:'未知歌曲'})).total,2);
  hub.close();hub=createHub(file,'',{RIFFROOM_ADMIN_IDS:admin});
  assert.equal((await get(b)).work.id,id);
  assert.deepEqual((await get(b)).work.searchTags,['花之塔']);
  assert.equal((await get(d)).work.title,'春风十里');
  // Upgrade a 0.12 alias stored in SQLite. It must be searchable, but never sent in public work details.
  hub.close();
  const db=new DatabaseSync(file);
  db.exec("DROP TABLE catalog_search_tags_v1");
  db.prepare("UPDATE works SET info=json_set(json_remove(info,'$.searchTags'),'$.alias','花之塔') WHERE id=?").run(id);
  db.close();hub=createHub(file,'',{RIFFROOM_ADMIN_IDS:admin});
  const migrated=await publicWorks({q:'花之塔'});
  assert.equal(migrated.total,1);assert(!JSON.stringify(migrated).includes('花之塔'));
  assert.deepEqual((await get(b)).work.searchTags,['花之塔']);
  const score=(suffix,tags,searchTags)=>{
    const buf=Buffer.from('<score-partwise version="4.0"><part-list/><!--tag'+suffix+'--></score-partwise>');
    return {title:'secret base'+suffix,author:'测试组合',source:'私人来源',ext:'musicxml',instrument:'木吉他',
      file:buf.toString('base64'),sha:createHash('sha256').update(buf).digest('hex'),difficulty:2,tags,searchTags,review:false};
  };
  const first=score('','指弹，木吉他,指弹',['未闻花名','Anno Hana','ANNO HANA']);
  const second=score('（乐队版）','电吉他',['花名未闻','你给我的所有','打ち上げ花火、下から見るか？横から見るか？']);
  const pack=(...items)=>Buffer.from(JSON.stringify({format:'riffroom-library',items}));
  const put=(opts,blob,status=200)=>call('A','catalog-import',{preview:false,publish:false,...opts},status,blob);
  const blob=pack(first,second);
  await put({},pack(first,{...second,searchTags:[{}]}),400);
  const preview=await put({preview:true},blob);
  assert.equal(preview.added,2);
  assert.equal((await publicWorks({q:'未闻花名'})).total,0);
  await put({publish:true,confirmed:true},blob);
  const find=(q,tag)=>call('anon','catalog',{q,tag});
  for(const q of ['未聞花名','未闻花名','weiwenhuaming','wwhm','打ち上げ花火、下から見るか？横から見るか？','花名未闻','你給我的所有','ANNO hana']){
    assert.equal((await find(q)).total,2,q);
  }
  assert.equal((await find('未聞花名 指彈')).total,1);
  assert.equal((await find('未闻花名','電吉他')).total,1);
  assert.equal((await find('','未闻花名')).total,0);
  const facets=await publicWorks({q:'未闻花名',facets:true});
  assert.equal(facets.total,1);assert.equal(facets.items[0].work.versions,2);
  assert.equal(facets.items[0].tags,'指弹,木吉他');
  assert(!JSON.stringify(facets).includes('未闻花名'));
  const staff=await get(facets.items[0]);
  assert.deepEqual(staff.work.searchTags,['未闻花名','Anno Hana','花名未闻','你给我的所有','打ち上げ花火、下から見るか？横から見るか？']);
  const revised=pack({...first,tags:'吉他独奏',previousTags:'指弹,木吉他',searchTags:['关联测试']});
  const pre=await put({preview:true},revised);
  assert.equal(pre.canRefresh,1);
  assert.equal((await put({},revised)).refreshed,0);
  const confirm={account:admin,refreshTags:true,refreshKey:pre.refreshKey};
  await put({...confirm,refreshKey:'old'},revised,409);
  assert.equal((await put(confirm,revised)).refreshed,1);
  assert.equal((await find('关联测试')).total,2);
  assert.equal((await find('未闻花名','指弹')).total,0);
  await put(confirm,revised,409);
  const updated=await get(staff);
  await call('A','catalog-work',update('edit',updated,{title:'secret base',artist:'测试组合',searchTags:'动画片尾，动画片尾'}));
  assert.equal((await find('未闻花名')).total,0);
  assert.equal((await find('動畫片尾')).total,2);
  const api=musicBrainz({env:{RIFFROOM_MB_CONTACT:'test@example.org'},check:assert,label:s=>s,fail:assert.fail,
    send:async url=>{
      assert.equal(url.hostname,'musicbrainz.org');
      assert(!url.href.includes(admin));
      if(url.pathname.includes('/work/'))return Response.json({id:mbid,title:'花の塔',relations:[{type:'composer',artist:{name:'示例作曲'}}]});
      const rec={id:record,title:'花の塔','artist-credit':[{name:'さユり'}],relations:[{type:'performance',work:{id:mbid}}]};
      return Response.json(url.searchParams.has('query')?{recordings:[rec]}:rec);
    }});
  const lookup=data=>api.lookup({id:admin,admin:true},{account:admin,...data});
  assert.equal((await lookup({title:'花の塔'})).items[0].artist,'さユり');
  assert.equal((await lookup({recordingMbid:record})).candidate.mbid,mbid);
  assert.equal((await lookup({mbid})).candidate.composer,'示例作曲');
  console.log('PASS work grouping, cross-page search, hidden scores, profiles, concurrent moves, split, restart, MusicBrainz contracts');
}finally{hub.close();rmSync(dir,{recursive:true,force:true});}
