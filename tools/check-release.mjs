import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {releaseTag} from './release-tag.mjs';
const config=JSON.parse(readFileSync(new URL('../worker/wrangler.json',import.meta.url)));
const {FRONTEND_ORIGIN:site,BACKEND_ORIGIN:publicApi,LAN_BACKEND_ORIGIN:lanApi}=config.vars;
assert.equal(config.name,'riffroom');
assert.equal(site,'https://bandable.example.com');
assert.equal(publicApi,'https://bandable-api.example.com:16666');
assert.equal(lanApi,'https://bandable-lan.example.com:16666');
assert(config.routes.some(route=>route.pattern===new URL(site).hostname+'/*'));
const endpoints=[['/',publicApi],['/lan',lanApi]];
const read=async path=>{
  const res=await fetch(site+path,{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000)});
  assert.equal(res.status,200,path+' returned '+res.status);
  return res;
};
async function verify(){
  const tag=releaseTag(process.env);
  const deployed=await (await read('/release.json?version='+tag)).json();
  assert.equal(deployed.tag,tag);
  await Promise.all(endpoints.map(async ([page,base])=>{
    const html=await read(page);
    assert.match(html.headers.get('content-type')||'',/text\/html/);
    const pageText=await html.text();
    assert.match(pageText,/id="entry-name"/);
    assert.match(pageText,/<title>乐队有谱 · Bandable<\/title>/);
    const cfg=await (await read('/api/config'+(page==='/'?'':'?backend=lan'))).json();
    assert.equal(cfg.apiBase,base+'/api/v1');
    assert.equal(cfg.mode,'direct');
    assert.equal(cfg.apiVersion,1);
    assert.equal(cfg.backend,page==='/'?undefined:'lan');
  }));
  const script=await (await read('/api.js')).text();
  assert.match(script,/backend=lan/);
}
const dest=new URL('../dist/deploy/worker/',import.meta.url);
const readBuild=file=>readFileSync(fileURLToPath(new URL(file,dest)));
const files=readdirSync(fileURLToPath(new URL('public/',dest)),{recursive:true});
for(const file of files)assert(!/(^|[\\/])(scores|seed|storage|work)([\\/]|$)|[.](riffpack|mid|midi|gtp|gp[345x]?|mxl|musicxml|pdf|sqlite|db|fpk|wav|ogg|webm)$/i.test(file),'Unexpected data in Worker assets: '+file);
for(const name of ['sections.js','section-cues.js','section-model.js','section-weights.js','section-priors.js','section-strip.js','harmony.js','harmony-features.js','harmony-refine.js','harmony-weights.js','harmony-bass.js','chords.js','annotations.js','catalog.js','catalog.css','artist-aliases.js','artist-scan.js','works.js','work-editor.js','works.css','personal.js','markers.js','markers.css','collections.js','submissions.js','support.js','room.js','workspace.js','app.js','hub.js']){
  assert(files.includes(name));
  assert(readBuild('public/'+name).equals(readFileSync(new URL('../web/'+name,import.meta.url))));
}
assert(readBuild('public/search-text.mjs').equals(readFileSync(new URL('../search-text.mjs',import.meta.url))));
for(const file of ['gtp.mjs','midi.mjs','midi-score.mjs'])assert(readBuild('public/'+file).equals(readFileSync(new URL('../'+file,import.meta.url))));
assert(readBuild('public/grade.mjs').equals(readFileSync(new URL('../grade.mjs',import.meta.url))));
const release=JSON.parse(readBuild('wrangler.json'));
const builtHtml=readBuild('public/index.html').toString();
assert.match(builtHtml,/<title>乐队有谱 · Bandable<\/title>/);
assert(!/RiffRoom/i.test(builtHtml));
assert(builtHtml.includes('name="bandable-version"'));
const bundles=[...builtHtml.matchAll(/(?:src|href)="\/(static\/[\w.-]+)"/g)].map(m=>m[1]);
assert(bundles.length>0&&bundles.length<=5);
assert.equal((builtHtml.match(/rel="stylesheet"/g)||[]).length,1);
assert(!builtHtml.includes('alphaTab.min.js')&&!builtHtml.includes('score-engine-'));
for(const name of bundles)assert(readBuild('public/'+name).length>0);
const main=bundles.find(name=>name.startsWith('static/app-'));
const engine=readBuild('public/'+main).toString().match(/import\("\.\/(score-engine-[\w-]+\.js)"\)/);
assert(engine&&readBuild('public/static/'+engine[1]).length>0);
assert.match(readBuild('public/_headers').toString(),/\/static\/\*\s+Cache-Control: public, max-age=31536000, immutable/);
if(process.env.CNB_EVENT==='tag_push'){
  assert.equal(JSON.parse(readBuild('public/release.json')).tag,releaseTag(process.env));
  assert(readBuild('public/index.html').includes('name="bandable-version" content="'+releaseTag(process.env).slice(1)+'"'));
}
assert.equal(release.name,config.name);
assert.deepEqual(release.vars,config.vars);
assert(!('routes' in release));
assert(readBuild('public/lan.html').equals(readBuild('public/index.html')));
assert(readBuild('public/api.js').equals(readFileSync(new URL('../web/api.js',import.meta.url))));
if(process.argv.includes('--live')){
  for(let attempt=1;attempt<=6;attempt++){
    try{await verify();break;}
    catch(error){if(attempt===6)throw error;await sleep(5000);}
  }
  console.log('Live public and LAN pages and discovery endpoints passed.');
}else console.log('Worker package and entry points verified.');
