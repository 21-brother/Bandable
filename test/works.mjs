import {parseLink,scoreLink,resolveScore} from '../web/score-links.js';
import {signalAfter,catalogFailure} from '../web/network.js';
import {titleParts,titleKey,versionLabel,indexTitle} from '../work-title.mjs';
import {localScoreFilter} from '../search-text.mjs';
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
  {
    const fetchPublic=(action,opts)=>call('anon',action,opts);
    for(const row of [a,b,other]){
      const published=await resolveScore(fetchPublic,row.id);
      assert.equal(published.id,row.id);
      const href=new URL(scoreLink({...published,personalReview:{note:'private'}}));
      assert.equal(href.origin,'https://bandable.example.com');
      assert.equal(href.search,'');
      assert.equal(parseLink(href.hash),row.id);
      assert(!href.href.includes('private'));
    }
    assert.equal(await resolveScore(fetchPublic,draft.id),undefined);
    assert.equal(await resolveScore(fetchPublic,'removed-version'),undefined);
    assert.equal(await resolveScore(async()=>({items:[a]}),b.id),undefined);
    for(const row of [draft,{...a,state:'trash'},{...a,band:'team'},{...a,unavailable:true},
      {id:'local:sample'},{id:'asset:123',cloud:true}])assert.equal(scoreLink(row),undefined);
    assert.equal(parseLink('#room=ABCDEFGH'),undefined);
    assert.equal(parseLink('#score=sample-01.gp'), 'sample-01.gp');
    for(const hash of ['#score=','#score=bad%20id','#score=%e0','#score=../foo','#score=abc&auth=bad','#score=local:x'])assert.equal(parseLink(hash),null);
    assert.match(catalogFailure({status:403}),/403/);
    assert.match(catalogFailure(new SyntaxError()),/JSON/);
    const native=AbortSignal.timeout;
    try{
      AbortSignal.timeout=undefined;
      const signal=signalAfter(2);
      await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
      assert.equal(signal.reason.name,'TimeoutError');
    }finally{AbortSignal.timeout=native;}
  }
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
  {
    const ranked=offset=>call('anon','catalog',{workId:id,chart:'favorites',limit:1,offset});
    const second=(await ranked(1)).items[0];
    await call('B','cloud-save',{account:uid,id:second.id});
    const first=(await ranked(0)).items[0];
    assert.equal(first.id,second.id);
    assert.equal(first.favorites,1);
    assert.equal((await ranked(1)).items[0].favorites,0);
    await call('B','cloud-remove',{account:uid,id:second.id});
  }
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
  for(const q of ['打ち上げ花火下から見るか横から見るか','未聞花名','未闻花名','weiwenhuaming','wwhm','打ち上げ花火、下から見るか？横から見るか？','花名未闻','你給我的所有','ANNO hana']){
    assert.equal((await find(q)).total,2,q);
  }
  for(const q of ['未聞花名 指彈','未闻花名 电吉他','未闻花名 木吉他','未闻花名 mu ji ta','未闻花名 djt','未闻花名 #吉他','#木吉他 #电吉他','花の塔 bass']){
    assert.equal((await find(q)).total,0,q);
  }
  for(const q of ['未聞花名 #指彈','未闻花名 ＃電吉他','#电吉他','#木吉他 #指弹']){
    assert.equal((await find(q)).total,1,q);
  }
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
  const siblings=(await call('A','catalog-admin',{q:'动画片尾'})).items;
  const editTags=(row,searchTags)=>update('edit',row,{title:row.work.title,artist:row.work.artist,searchTags});
  await call('A','catalog-work',editTags(siblings[0],'新别名，动画片尾，新别名'));
  assert.equal((await find('新别名')).total,2);
  await call('A','catalog-work',editTags(siblings[1],'覆盖'),409);
  const version=await get(siblings[1]);
  await call('A','catalog-edit',{...version,active:true,searchTags:'覆盖'},400);
  await call('A','catalog-edit',{...version,active:true,workId:'other'},409);
  await call('A','catalog-edit',{...version,active:true,workId:version.work.id,arranger:'改编者乙'});
  assert.equal((await get(siblings[0])).arranger,'');
  assert.equal((await get(siblings[1])).arranger,'改编者乙');
  const focused=await call('A','catalog-admin',{workId:version.work.id,focusId:version.id,limit:1});
  assert.equal(focused.items[0].id,version.id);
  assert.deepEqual((await get(siblings[1])).work.searchTags,['新别名','动画片尾']);
  const bulk=async(patch,status)=>call('A','catalog-batch',{account:admin,items:await Promise.all(siblings.map(get)),patch},status);
  await bulk({addSearchTags:'ED',removeSearchTags:'ed'},400);
  await bulk({addSearchTags:'ED,原作名',removeSearchTags:'动画片尾'});
  assert.equal((await find('原作名 #电吉他')).total,1);
  assert.equal((await find('动画片尾')).total,0);
  assert.deepEqual((await get(siblings[0])).work.searchTags,['新别名','ED','原作名']);
  assert(!JSON.stringify(await publicWorks({q:'原作名'})).includes('原作名'));
  await call('A','catalog-work',editTags(await get(siblings[0]),''));
  assert.equal((await find('新别名')).total,0);
  assert.equal((await find('#电吉他')).total,1);
  const extra=await call('A','catalog-create',{title:'secret base',author:'测试组合',source:'测试来源',
    instrument:'木吉他',ext:'musicxml',active:true,confirmed:true,difficulty:2,tags:'#Hard Rock, #合奏',searchTags:'新增别名'},
    200,Buffer.from('<score-partwise version="4.0"><part-list/><!--extra--></score-partwise>'));
  assert.equal((await find('新增别名')).total,3);
  assert.equal((await find('新增别名 #"Hard Rock" #合奏')).items[0].id,extra.id);
  assert.equal((await find('新增别名 Hard Rock')).total,0);
  const independent=await get(await create('独立测试曲','测试歌手'));
  await call('A','catalog-edit',{...independent,active:true,workId:independent.work.id,title:'版本谱名',author:'版本艺人'});
  const revisedScore=await get(independent);
  assert.equal(revisedScore.title,'版本谱名');
  assert.deepEqual(revisedScore.work,independent.work);
  const punctuation=await create('Don’t Stop（Live!）','G.E.M. / AC-DC');
  for(const q of ["Don't Stop",'dontstop','《Ｄｏｎｔ　Ｓｔｏｐ》','Dont-Stop.Live','gem acdc','G·E·M — AC/DC']){
    const hits=await publicWorks({q});
    assert.equal(hits.items[0]?.title,'Don’t Stop（Live!）',q);
    assert(localScoreFilter(q)(punctuation),q);
  }
  for(const q of ['…？！','＃','livegem']){
    assert.equal((await find(q)).total,0,q);
    assert(!localScoreFilter(q)(punctuation),q);
  }
  assert.equal((await find('《新增·别名》 #合奏')).total,1);
  assert.equal((await find('新增别名 #合·奏')).total,0);
  assert.equal((await call('A','catalog-admin',{q:'dontstop'})).items[0].id,punctuation.id);
  assert(localScoreFilter('secret-base #"Hard Rock"')(extra));
  assert(!localScoreFilter('secret-base #HardRock')(extra));
  const han=await create('海·阔——天空','示例');
  for(const q of ['海阔天空','《海闊天空》','hktk','hai-kuo-tian-kong']){
    assert.equal((await find(q)).items[0]?.id,han.id,q);
  }
  // Alias rules cover historical works and imports without changing the files or credits.
  const jack=await create('再见杰克','痛苦的信仰');
  const oldName='痛苦的信仰（痛仰）';
  const oldJack=await create('再见杰克（乐队版）',oldName),otherJack=await create('再见杰克','另一乐队');
  const historical=await create('公路之歌',oldName,false);
  const held=await create('独立版本',oldName);
  await call('A','catalog-work',update('split',await get(held),{artist:oldName,title:'再见杰克'}));
  for(const [score,tag] of [[jack,'原版标签'],[oldJack,'另一标签']]){
    await call('A','catalog-batch',{account:admin,items:[await get(score)],patch:{addSearchTags:tag}});
  }
  const initial=await get(jack),otherWork=(await get(otherJack)).work.id;
  const alias=(op,data={},status=200)=>call('A','catalog-aliases',{account:admin,op,...data},status);
  const rule={artistId:initial.work.artistId,previous:[],aliases:[oldName,'痛仰','Miserable Faith']};
  await call('B','catalog-aliases',{account:uid,op:'list'},403);
  await alias('list',{account:uid},409);
  assert((await alias('list',{q:'痛苦的信仰'})).items.some(a=>a.id===rule.artistId));
  await alias('preview',{...rule,aliases:['待补充']},400);
  await alias('preview',{...rule,aliases:['痛苦的信仰']},400);
  await alias('preview',{...rule,aliases:['test','ＴＥＳＴ']},400);
  await alias('apply',rule,409);
  const firstPlan=await alias('preview',rule);
  assert.deepEqual([firstPlan.merged,firstPlan.moved,firstPlan.skipped,firstPlan.affected],[1,2,0,3]);
  assert.notEqual((await get(oldJack)).work.id,initial.work.id);
  const alt=await create('再见杰克（指弹）','痛仰');
  await alias('apply',{...rule,token:firstPlan.token},409);
  const plan=await alias('preview',rule);
  assert.equal(plan.merged,2);
  await alias('apply',{...rule,token:plan.token});
  const unified=await get(oldJack);
  assert.equal(unified.work.id,initial.work.id);
  assert.equal(unified.sha,oldJack.sha);
  assert.deepEqual(unified.work.searchTags,['原版标签','另一标签']);
  assert.equal(unified.author,oldName);
  assert.equal(unified.work.versions,3);
  assert.equal((await get(alt)).work.id,initial.work.id);
  assert.equal((await get(otherJack)).work.id,otherWork);
  assert.notEqual((await get(held)).work.id,initial.work.id);
  assert.equal((await get(historical)).active,0);
  assert.equal((await get(historical)).work.artist,initial.work.artist);
  assert.equal((await publicWorks({q:'miserable faith'})).total,2);
  const later=await create('再见杰克','痛仰');
  assert.equal((await get(later)).work.id,initial.work.id);
  await alias('apply',{...rule,token:plan.token},409);
  await alias('preview',{artistId:(await get(otherJack)).work.artistId,aliases:['痛仰'],previous:[]},409);
  const registered=(await alias('list',{q:'Miserable Faith'})).items[0];
  assert.equal(registered.id,rule.artistId);
  const again={...rule,previous:registered.aliases};
  assert.equal((await alias('preview',again)).affected,0);
  {
    // Whole-library suggestions require explicit selection and a fresh atomic preview.
    const s1=await create('光年','星 光乐团'),s2=await create('光年','星光樂團');
    const s3=await create('蓝天','夜之声'),s4=await create('蓝天','夜之声（夜声）');
    const s5=await create('合作曲','星光樂團 feat. 夜之声');
    const s6=await create('未选','星光樂團 feat. 夜之声');
    const [p1,p2,p3,p4,p5,p6]=await Promise.all([s1,s2,s3,s4,s5,s6].map(get));
    const scan=await alias('scan');
    const groupFor=row=>scan.groups.find(g=>g.members.some(m=>m.id===row.work.artistId));
    assert(groupFor(p1).members.some(m=>m.id===p2.work.artistId));
    assert(groupFor(p3).members.some(m=>m.id===p4.work.artistId));
    assert(!groupFor(p5));
    assert.equal(scan.mixed.find(m=>m.id===p5.work.artistId).songs,2);
    await call('B','catalog-aliases',{account:uid,op:'scan'},403);
    const group=(x,y)=>({artistId:x.work.artistId,sources:[y.work.artistId]});
    const picks={groups:[group(p1,p2),group(p3,p4)]};
    await alias('batchPreview',{groups:[group(p1,p5)]},409);
    await alias('batchPreview',{groups:[group(p1,p2),group(p3,p2)]},400);
    const batchPlan=await alias('batchPreview',picks);
    assert.equal(batchPlan.merged,2);
    await alias('batchApply',{...picks,token:'bad'},409);
    await create('新歌','夜之声');
    await alias('batchApply',{...picks,token:batchPlan.token},409);
    assert.equal((await get(s2)).work.id,p2.work.id);
    await alias('batchApply',{...picks,token:(await alias('batchPreview',picks)).token});
    assert.equal((await get(s2)).work.id,p1.work.id);
    assert.equal((await get(s4)).work.id,p3.work.id);
    const split={artistId:p5.work.artistId,names:['星光樂團','夜之声','第三位'],works:[p5.work.id]};
    assert.equal((await alias('mixedWorks',split)).items.length,2);
    await alias('splitPreview',{...split,names:['夜之声','夜之声（夜声）']},400);
    const splitPlan=await alias('splitPreview',split);
    assert.deepEqual(splitPlan.names,['星 光乐团','夜之声','第三位']);
    await alias('splitApply',{...split,works:[p6.work.id],token:splitPlan.token},409);
    await alias('splitApply',{...split,token:splitPlan.token});
    const collab=await get(s5);
    assert.equal(collab.work.id,p5.work.id);
    assert.equal((await alias('scan')).mixed.find(m=>m.id===p5.work.artistId).songs,1);
    assert.equal(collab.author,p5.author);
    assert.deepEqual(collab.work.artists.map(a=>a.name),splitPlan.names);
    assert.deepEqual((await get(s6)).work,p6.work);
    for(const a of collab.work.artists){
      assert.equal((await publicWorks({q:'合作曲',artistId:a.id})).total,1);
    }
    assert.equal((await publicWorks({q:'合作曲 夜声'})).total,1);
    const solo=await create('合作曲','星 光乐团');
    assert.notEqual((await get(solo)).work.id,collab.work.id);
    const music={title:collab.work.title,artist:collab.work.artist,guests:['第三位','夜之声']};
    await call('A','catalog-work',update('edit',collab,{...music,guests:['星光樂團']}),400);
    await call('A','catalog-work',update('edit',collab,music));
    assert.deepEqual((await get(s5)).work.artists.map(a=>a.name),['星 光乐团','第三位','夜之声']);
    const addName={artistId:p3.work.artistId,previous:['夜之声（夜声）'],aliases:['夜之声（夜声）','夜色之音']};
    await alias('apply',{...addName,token:(await alias('preview',addName)).token});
    assert.equal((await publicWorks({q:'合作曲 夜色之音'})).total,1);
    const after=await get(s5);
    const head=await get(await create('主唱测试','星光樂團组合'));
    const guest=await get(await create('合作测试','第三 位'));
    const changes={groups:[
      {artistId:head.work.artistId,sources:[after.work.artistId]},
      {artistId:guest.work.artistId,sources:[after.work.artists[1].id]}
    ]};
    // A registered canonical artist must not be folded into a new alias.
    await alias('batchPreview',changes,409);
    changes.groups.shift();
    const preview=await alias('batchPreview',changes);
    assert.equal(preview.affected,1);
    await alias('batchApply',{...changes,token:preview.token});
    assert.deepEqual((await get(s5)).work.artists.map(a=>a.name),['星 光乐团','第三 位','夜之声']);
    assert.equal((await publicWorks({q:'合作曲',artistId:guest.work.artistId})).total,1);
  }
  {
    // A previously curated title can keep its work ID and credits, while its
    // artist page, search documents and admin counts follow the alias.
    const artist='痛仰乐队',old='旧团名（演示）',nickname='摇滚团名别称';
    const first=await create('公路之歌',artist);
    await create('公路之歌（吉他版）',artist);
    for(const title of ['生命中最美丽的一天','不','西湖'])await create(title,artist);
    const song=await create('再见杰克',old),second=await create('再见杰克（吉他版）',old);
    const profile={artist:old,title:'再见杰克',album:'不要停止我的音乐',year:'2008'};
    await call('A','catalog-work',update('edit',await get(song),profile));
    const prior=await get(song),id=(await get(first)).work.artistId,original=prior.work.artistId;
    // Recreate an old alias approval that skipped this curated song.
    hub.close();
    const db=new DatabaseSync(file);
    for(const name of [old,nickname])db.prepare('INSERT INTO artist_aliases VALUES(?,?,?)').run(name.normalize('NFKC'),name,id);
    db.exec('UPDATE catalog_public_index SET version=3; DELETE FROM catalog_dirty');
    // v3 already indexed the aliases for the four primary works.
    db.prepare('INSERT INTO catalog_dirty SELECT score FROM editions e JOIN works w ON e.work=w.id WHERE w.artist=?').run(id);
    db.close();
    hub=createHub(file,'',{RIFFROOM_ADMIN_IDS:admin});
    const saved=await get(song);
    assert.equal(saved.work.artist,artist);
    assert.equal(saved.work.artistId,id);
    assert.equal(saved.work.artists[0].id,id);
    assert.equal(saved.work.id,prior.work.id);
    assert.equal(saved.work.album,profile.album);
    assert.equal(saved.work.versions,2);
    assert.equal(saved.author,old);
    assert.equal(saved.sha,prior.sha);
    for(const artistId of [id,original]){
      const page=await publicWorks({artistId});
      assert.equal(page.total,5);
      assert.equal(page.items.reduce((sum,r)=>sum+r.work.versions,0),7);
      assert.equal((await publicWorks({artistId,limit:2,offset:4})).items.length,1);
    }
    assert.equal((await alias('list',{q:nickname})).items[0].songs,5);
    for(const q of [artist,old,nickname])assert.equal((await publicWorks({q,artistId:id})).total,5);
    await call('A','catalog-work',update('edit',saved,{...profile,artist,genre:'摇滚'}));
    const hidden=await create('未公开作品',artist,false);
    assert.equal((await alias('list',{q:artist})).items[0].songs,6);
    assert.equal((await publicWorks({artistId:id})).total,5);
    assert.equal((await get(hidden)).active,0);
    // Simulate a v3 search index predating canonical artist display.
    hub.close();
    const legacyDb=new DatabaseSync(file);
    legacyDb.exec('UPDATE catalog_public_index SET version=3; DELETE FROM catalog_dirty');
    const drop=legacyDb.prepare("UPDATE catalog_fts SET tokens='vthree',doc='vthree' WHERE rowid=(SELECT n FROM catalog_docs WHERE song=?)");
    for(const r of [song,second])drop.run(r.id);
    legacyDb.close();
    hub=createHub(file,'',{RIFFROOM_ADMIN_IDS:admin});
    assert.equal((await publicWorks({q:nickname})).total,5);
    const previous=(await alias('list',{q:artist})).items[0].aliases;
    const rule={artistId:id,previous,aliases:previous};
    const preview=await alias('preview',rule);
    assert.deepEqual([preview.moved,preview.merged,preview.skipped,preview.affected],[1,0,0,2]);
    await alias('apply',{...rule,token:preview.token});
    const inspect=new DatabaseSync(file,{readOnly:true});
    const stored=inspect.prepare('SELECT artist,info FROM works WHERE id=?').get(prior.work.id);
    inspect.close();
    assert.equal(stored.artist,id);
    assert.deepEqual(JSON.parse(stored.info),{album:profile.album,year:profile.year,genre:'摇滚'});
    assert.equal((await alias('preview',rule)).affected,0);
    const remove={artistId:id,previous,aliases:[]};
    await alias('apply',{...remove,token:(await alias('preview',remove)).token});
    assert.equal((await get(song)).work.artistId,id);
    assert.equal((await publicWorks({artistId:id})).total,5);
    assert.equal((await publicWorks({q:nickname})).total,0);
    assert.equal((await publicWorks({q:artist,artistId:original})).total,0);
  }
  {
    // Two independently edited releases must not collide on (artist,matchKey).
    const title='专辑冲突测试',artist='专辑主艺人',old='专辑旧署名';
    const a=await get(await create(title,artist)),b=await get(await create(title,old));
    await call('A','catalog-work',update('edit',a,{title,artist,album:'甲'}));
    await call('A','catalog-work',update('edit',b,{title,artist:old,album:'乙'}));
    const batch={groups:[{artistId:a.work.artistId,sources:[b.work.artistId]}]};
    const p=await alias('batchPreview',batch);
    assert.deepEqual([p.moved,p.merged,p.skipped],[1,0,0]);
    await alias('batchApply',{...batch,token:p.token});
    const page=await publicWorks({artistId:a.work.artistId});
    assert.equal(page.total,2);
    assert.deepEqual(page.items.map(r=>r.work.album).sort(),['甲','乙'].sort());
    assert.equal((await get(b)).work.id,b.work.id);
    assert.equal((await get(await create(title,artist))).work.id,a.work.id);
  }
  {
    // Overlapping guest aliases count only once. Saving an unrelated field
    // leaves the original collaboration intact if the alias is later removed.
    const artist='联名测试乐队',guest='联名测试旧称',title='同一艺人合作署名';
    const r=await get(await create(title,artist));
    await call('A','catalog-work',update('edit',r,{title,artist,guests:[guest]}));
    const rule={artistId:r.work.artistId,previous:[],aliases:[guest]};
    await alias('apply',{...rule,token:(await alias('preview',rule)).token});
    const one=await get(r);
    assert.equal(one.work.artists.length,1);
    assert.equal((await alias('list',{q:guest})).items[0].songs,1);
    assert.equal((await publicWorks({artistId:rule.artistId})).total,1);
    await call('A','catalog-work',update('edit',one,{title,artist,guests:[],year:'2008'}));
    const remove={artistId:rule.artistId,previous:[guest],aliases:[]};
    await alias('apply',{...remove,token:(await alias('preview',remove)).token});
    assert.deepEqual((await get(r)).work.artists.map(a=>a.name),[artist,guest]);
  }
  // An unknown artist must not permanently disable grouping when the credit is completed.
  {
    const fill=async(score,artist,composer=artist)=>{
      const s=await get(score);
      return call('A','catalog-credits',{account:admin,id:s.id,revision:s.revision,sha:s.sha,
        workId:s.work.id,workRevision:s.work.revision,confirmed:true,patch:{artist,composer}});
    };
    const song='测试·献给爱丽丝',artist='Ludwig van Beethoven';
    const pending=[];
    for(let n=0;n<6;n++)pending.push(await create(song,'待补充',false));
    assert.equal(new Set((await Promise.all(pending.map(get))).map(s=>s.work.id)).size,6);
    const ids=[];
    for(const row of pending)ids.push((await fill(row,artist)).work.id);
    assert.equal(new Set(ids).size,1);
    const first=await get(pending[0]);
    assert.equal(first.work.versions,6);
    assert.equal(first.active,0);
    assert.equal(first.work.composer,artist);
    assert.equal((await get(await create(song,artist,false))).work.id,first.work.id);
    const conflict=await fill(await create(song,'未知',false),artist,'另一个作曲者');
    assert.notEqual(conflict.work.id,first.work.id);
    assert.equal(conflict.work.composer,'另一个作曲者');
    const edit=await get(await create(song,'待补充',false));
    const edited=await call('A','catalog-work',update('edit',edit,{title:song,artist}));
    assert.equal(edited.grouping,'merged');
    assert.equal(edited.id,first.work.id);
    assert.equal((await get(edit)).author,artist);
    const manual=await get(await create(song,'待补充',false));
    await call('A','catalog-work',update('split',manual,{title:song,artist:'待补充'}));
    assert.notEqual((await fill(manual,artist)).work.id,first.work.id);
    const version=await get(await create(song,'未知',false));
    await call('A','catalog-edit',{...version,active:false,author:artist,workId:version.work.id});
    assert.equal((await get(version)).work.id,first.work.id);
    const batchScore=await create(song,'待补充',false);
    await call('A','catalog-batch',{account:admin,items:[await get(batchScore)],patch:{addSearchTags:'钢琴小品',author:artist}});
    const merged=await get(batchScore);
    assert.equal(merged.work.id,first.work.id);
    assert.deepEqual(merged.work.searchTags,['钢琴小品']);
    assert.equal((await get(pending[0])).work.versions,10);
    assert.equal((await get(pending[0])).sha,pending[0].sha);
    // Simulate a 0.20.0 credit update followed by a manual move of a sibling.
    const legacyTitle='往期补作者 · 保留原分组';
    const root=await fill(await create(legacyTitle,'待补充',false),artist);
    const sibling=await get(await create(legacyTitle,'待补充',false));
    await call('A','catalog-work',{...update('move',sibling),workId:root.work.id,revision:root.work.revision});
    hub.close();
    const prior=new DatabaseSync(file);
    prior.prepare('UPDATE works SET matchKey=NULL WHERE id=?').run(root.work.id);
    prior.close();
    hub=createHub(file,'',{RIFFROOM_ADMIN_IDS:admin});
    const later=await fill(await create(legacyTitle,'待补充',false),artist);
    assert.equal(later.work.id,root.work.id);
    assert.equal(later.work.versions,3);
    const multi=await get(await create(song,'待补充',false));
    await call('A','catalog-work',update('edit',multi,{title:song,artist,guests:['另一个艺人']}));
    assert.notEqual((await get(multi)).work.id,first.work.id);
    const aliasProfile={artistId:first.work.artistId,aliases:['测试贝多芬'],previous:[]};
    const p=await call('A','catalog-aliases',{op:'preview',account:admin,...aliasProfile});
    await call('A','catalog-aliases',{op:'apply',account:admin,...aliasProfile,token:p.token});
    const byAlias=await fill(await create(song,'未知',false),'测试贝多芬',artist);
    assert.equal(byAlias.work.id,first.work.id);
  }
  {
    const title='致爱丽丝',artist='Ludwig Van Beethoven';
    const edit=async (r,changes)=>call('A','catalog-work',update('edit',await get(r),{artist,...changes}));
    const root=await create(title,artist,false);
    await create(title+'（钢琴版）',artist,false);
    await edit(root,{title,searchTags:['Für Elise']});
    const src=await create(title+'1',artist,false);
    const extra=await create(title+'1（吉他版）',artist,false);
    await edit(src,{title:title+'1',searchTags:['献给爱丽丝'],composer:'Beethoven'});
    const before=await get(src),dest=await get(root);
    assert.notEqual(before.work.id,dest.work.id);
    // Both 0.20.0 credit edits lack match keys. Opening the DB must not merge them.
    hub.close();
    const oldDb=new DatabaseSync(file);
    oldDb.prepare('UPDATE works SET matchKey=NULL WHERE id IN (?,?)').run(before.work.id,dest.work.id);
    oldDb.close();
    hub=createHub(file,'',{RIFFROOM_ADMIN_IDS:admin});
    assert.equal((await get(src)).work.id,before.work.id);
    const saved=await edit(src,{title});
    assert.deepEqual(saved,{id:dest.work.id,grouping:'merged',affected:2});
    for(const r of [root,src,extra]){
      const current=await get(r);
      assert.equal(current.work.id,dest.work.id);
      assert.equal(current.work.versions,4);
      assert.equal(current.work.composer,'Beethoven');
      assert.deepEqual(current.work.searchTags,['Für Elise','献给爱丽丝']);
      assert.equal(current.title,r.title);
      assert.equal(current.sha,r.sha);
      assert.equal(current.active,0);
    }
    await call('A','catalog-work',update('edit',dest,{title,artist}),409);
    await call('A','catalog-work',update('edit',before,{title,artist}),409);
    assert.equal((await get(await create(title,artist,false))).work.id,dest.work.id);
    const alt=await create('其他版本',artist,false);
    await edit(alt,{title:'其他版本',composer:'另一位作曲家'});
    assert.equal((await edit(alt,{title})).grouping,'conflict');
    assert.equal((await get(alt)).work.composer,'另一位作曲家');
    assert.equal((await get(alt)).work.title,title);
    const unclear=await create('候选不唯一',artist,false);
    assert.equal((await edit(unclear,{title})).grouping,'conflict');
    assert.equal((await get(root)).work.versions,5);
    const solo=await create('独立曲名',artist,false);
    const separate=await create('另一个曲名',artist,false);
    await call('A','catalog-work',update('split',await get(separate),{title:'手动拆分',artist}));
    assert.equal((await edit(separate,{title:'独立曲名'})).grouping,'conflict');
    assert.equal((await get(solo)).work.versions,1);
    const other=await create('不同艺人','另一位歌手',false);
    await edit(other,{title:'独立曲名',artist:'另一位歌手'});
    assert.notEqual((await get(other)).work.id,(await get(solo)).work.id);
    const duet=await create('共同署名',artist,false);
    await edit(duet,{title:'独立曲名',guests:['另一位歌手']});
    assert.notEqual((await get(duet)).work.id,(await get(solo)).work.id);
    const original=await create('同改署名和标题',artist,false);
    const unknown=await create('缺署名和标题','待补充',false);
    assert.equal((await edit(unknown,{title:'同改署名和标题'})).id,(await get(original)).work.id);
    assert.equal((await get(unknown)).author,artist);
  }
  {
    const artist='桜高軽音部',title="Don't say lazy";
    const base=await get(await create(title,artist));
    const titles=['Don’t say lazy', "Don't say \"lazy\"", "don't say lazy[完整版]全乐器版2",
      "Don't say lazy全乐器主鼓版","Don’t say lazy(5人ver.)","Don't say \"lazy\" [5 person ver.]"];
    for(const raw of titles){
      const row=await get(await create(raw,artist));
      assert.equal(row.work.id,base.work.id);
      assert.equal(row.title,raw);
      assert.equal(row.version,versionLabel(raw));
    }
    assert.equal(versionLabel(titles[2],'乐队总谱'),'乐队总谱 · 完整版 · 全乐器版2');
    assert.equal(versionLabel(titles[2],'完整版 · 全乐器版2'),'完整版 · 全乐器版2');
    assert.equal(versionLabel(titles[2],'长'.repeat(100)),'长'.repeat(100));
    assert.equal((await publicWorks({q:title})).total,1);
    assert.notEqual((await get(await create(titles[1],'另一组艺人'))).work.id,base.work.id);
    const fresh=await get(await create('Last Light (Acoustic Version)',artist));
    assert.equal(fresh.work.title,'Last Light');
    assert.equal(fresh.version,'Acoustic Version');
    const edited=await get(await create('暂定曲名',artist));
    assert.equal((await call('A','catalog-work',update('edit',edited,{title:'Last Light! (Live)',artist}))).id,fresh.work.id);
    const pending=await get(await create('Last Light...','待补充',false));
    assert.equal((await call('A','catalog-work',update('edit',pending,{title:pending.work.title,artist}))).id,fresh.work.id);
    const root=await get(await create('雾，散了','演示乐团'));
    const variant=await create('雾散了（完美版）','演示旧名');
    const req={artistId:root.work.artistId,previous:[],aliases:['演示旧名']};
    const plan=await alias('preview',req);
    assert.equal(plan.merged,1);
    await alias('apply',{...req,token:plan.token});
    assert.equal((await get(variant)).work.id,root.work.id);
    for(const raw of ['组曲（独奏版）','曲子 (Part II)','钢琴版','Solo','The Live','Song 2','Suite (Reprise)','时间（冬）']){
      assert.equal(titleParts(raw).name,raw);
    }
    for(const [a,b] of [['Track 1','Track 2'],['1.2','12'],['A/B','AB'],['C#','C'],['A+B','AB'],['We Are','Weare']]){
      assert.notEqual(titleKey(a),titleKey(b));
    }
    const index=new Map();
    indexTitle(index,{title,id:1});indexTitle(index,{title:titles[0],id:2});
    assert.equal(index.get(titleKey(title)),null);
    // Existing work keys retain their original spelling, including pre-upgrade
    // version suffixes. The normalized fallback still works after restart.
    hub.close();
    const pre=new DatabaseSync(file);
    pre.prepare('UPDATE works SET title=?,matchKey=? WHERE id=?').run('Last Light[完整版]','last light[完整版]',fresh.work.id);
    pre.close();
    hub=createHub(file,'',{RIFFROOM_ADMIN_IDS:admin});
    assert.equal((await get(await create('Last Light (Unplugged)',artist))).work.id,fresh.work.id);
  }
  // Simulate a version 2 index with a stale document and no pending writes.
  hub.close();
  const legacy=new DatabaseSync(file);
  legacy.exec("UPDATE catalog_public_index SET version=2; DELETE FROM catalog_dirty");
  legacy.prepare("UPDATE catalog_fts SET tokens='oldtag',doc='oldtag' WHERE rowid=(SELECT n FROM catalog_docs WHERE song=?)").run(extra.id);
  legacy.close();
  hub=createHub(file,'',{RIFFROOM_ADMIN_IDS:admin});
  assert.equal((await find('oldtag')).total,0);
  assert.equal((await find('dontstop')).items[0].id,punctuation.id);
  assert.equal((await find('新增别名 #合奏')).total,1);
  assert.equal((await publicWorks({q:'miserable faith'})).total,2);
  assert.equal((await get(await create('再见杰克','Miserable Faith'))).work.id,initial.work.id);
  const remove={...again,aliases:[]};
  await alias('apply',{...remove,token:(await alias('preview',remove)).token});
  assert.equal((await get(oldJack)).work.id,initial.work.id);
  assert.notEqual((await get(await create('再见杰克','痛仰'))).work.id,initial.work.id);
  assert.equal((await publicWorks({q:'miserable faith'})).items[0].author,'Miserable Faith');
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
  console.log('PASS work grouping, cross-page search, hidden scores, profiles, concurrent moves, split, shared tags, hashtag search, index upgrade, MusicBrainz contracts');
}finally{hub.close();rmSync(dir,{recursive:true,force:true});}
