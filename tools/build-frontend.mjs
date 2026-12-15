// Produce an isolated Workers project. No account data, API source or secrets.
import {cpSync,mkdirSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {releaseTag} from './release-tag.mjs';
const root=fileURLToPath(new URL('..',import.meta.url));
const ci=process.argv.includes('--ci');
const tag=ci&&process.env.CNB_EVENT==='tag_push'?releaseTag(process.env):null;
const version=tag?tag.slice(1):JSON.parse(readFileSync(resolve(root,'package.json'))).version;
const dir=resolve(root,'dist',ci?'deploy':'frontend-'+randomUUID());
if(ci){
  mkdirSync(resolve(root,'dist'),{recursive:true});
  // Fail on a stale output directory rather than uploading leftover files.
  mkdirSync(dir);
}
const out=resolve(dir,'worker/public');
const copy=(file,target)=>{
  mkdirSync(dirname(target),{recursive:true});
  cpSync(resolve(root,file),target,{recursive:true});
};
copy('search-text.mjs',resolve(out,'search-text.mjs'));
copy('sidecar.mjs',resolve(out,'sidecar.mjs'));
copy('gtp.mjs',resolve(out,'gtp.mjs'));
copy('grade.mjs',resolve(out,'grade.mjs'));

for(const entry of readdirSync(resolve(root,'web'),{withFileTypes:true})){
  if(entry.isFile()&&(/\.(js|html|css)$/.test(entry.name)||['augnet-key.bin','AugmentedNet-LICENSE.txt'].includes(entry.name)))
    copy('web/'+entry.name,resolve(out,entry.name));
}
// Stamp both entry points with the code actually loaded, even if a newer release goes live mid-session.
const html=readFileSync(resolve(out,'index.html'),'utf8').replace('__WEB_VERSION__',version);
for(const name of ['index.html','lan.html'])writeFileSync(resolve(out,name),html);
for(const [module,folder,files] of [
  ['@coderline/alphatab','alpha',['LICENSE','dist/alphaTab.js','dist/alphaTab.min.js','dist/font','dist/soundfont/LICENSE','dist/soundfont/sonivox.sf2']],
  ['lucide','icons',['LICENSE','dist/umd/lucide.min.js']]
]){
  for(const file of files)copy('node_modules/'+module+'/'+file,resolve(out,folder,file));
}
for(const file of ['worker/index.mjs','worker/wrangler.json','frontend.mjs','worker/setup.mjs','worker/README.md'])copy(file,resolve(dir,file));
writeFileSync(resolve(dir,'package.json'),JSON.stringify({name:'bandable-frontend',private:true,version,type:'module',
  scripts:{start:'node frontend.mjs',configure:'node worker/setup.mjs',verify:'wrangler deploy --dry-run --config worker/wrangler.json',deploy:'wrangler deploy --config worker/wrangler.json'},
  devDependencies:{wrangler:'4.173.1'}},null,2));
writeFileSync(resolve(out,'_headers'),"/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: same-origin\n  Permissions-Policy: microphone=(self), camera=()\n  X-Frame-Options: DENY\n  Cache-Control: no-cache\n");
if(ci){
  // CI updates the existing Worker only. Zone routes are managed separately.
  const path=resolve(dir,'worker/wrangler.json');
  const config=JSON.parse(readFileSync(path));
  delete config.routes;
  if(tag)writeFileSync(resolve(out,'release.json'),JSON.stringify({tag}));
  writeFileSync(path,JSON.stringify(config,null,2)+'\n');
  console.log('Prepared',dir);
  process.exit(0);
}
const zip=resolve(root,'dist','Bandable-Frontend-'+version+'.zip');
const proc=process.platform==='win32'?spawnSync('tar.exe',['-a','-cf',zip,'worker','package.json','frontend.mjs'],{cwd:dir,stdio:'inherit'}):
  spawnSync('zip',['-qr',zip,'worker','package.json','frontend.mjs'],{cwd:dir,stdio:'inherit'});
if(proc.status!==0)throw proc.error||Error('ZIP 打包失败');
console.log(dir,zip);
