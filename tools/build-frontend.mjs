// Produce an isolated Workers project. No account data, API source or secrets.
import {cpSync,mkdirSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {build,transform} from 'esbuild';
import {icons as library} from 'lucide';
import {spawnSync} from 'node:child_process';
import {releaseTag} from './release-tag.mjs';
const root=fileURLToPath(new URL('..',import.meta.url));
const ci=process.argv.includes('--ci');
const fnos=process.argv.includes('--fnos');
if(fnos&&ci)throw Error('Choose a single deployment target');
const tag=ci&&process.env.CNB_EVENT==='tag_push'?releaseTag(process.env):null;
const version=tag?tag.slice(1):JSON.parse(readFileSync(resolve(root,'package.json'))).version;
const dir=resolve(root,'dist',ci?'deploy':'frontend-'+randomUUID());
if(ci){
  mkdirSync(resolve(root,'dist'),{recursive:true});
  // Fail on a stale output directory rather than uploading leftover files.
  mkdirSync(dir);
}
// The fnOS packager builds in a fresh temporary working directory.
const out=fnos?resolve('public'):resolve(dir,'worker/public');
if(fnos)mkdirSync(out);
const copy=(file,target)=>{
  mkdirSync(dirname(target),{recursive:true});
  cpSync(resolve(root,file),target,{recursive:true});
};
copy('search-text.mjs',resolve(out,'search-text.mjs'));
copy('sidecar.mjs',resolve(out,'sidecar.mjs'));
for(const file of ['gtp.mjs','midi.mjs','midi-score.mjs'])copy(file,resolve(out,file));
copy('grade.mjs',resolve(out,'grade.mjs'));

for(const entry of readdirSync(resolve(root,'web'),{withFileTypes:true})){
  if(entry.isFile()&&(/\.(js|html|css)$/.test(entry.name)||['augnet-key.bin','AugmentedNet-LICENSE.txt'].includes(entry.name)))
    copy('web/'+entry.name,resolve(out,entry.name));
}
// Stamp both entry points with the code actually loaded, even if a newer release goes live mid-session.
let html=readFileSync(resolve(out,'index.html'),'utf8').replace('__WEB_VERSION__',version);
// Keep the development server unbundled. Production files carry their content
// hash so cached code is reusable without revalidating dozens of source files.
const assets=resolve(out,'static');
mkdirSync(assets,{recursive:true});
function asset(name,ext,bytes){
  const hash=createHash('sha256').update(bytes).digest('hex').slice(0,16);
  const file=name+'-'+hash+'.'+ext;
  writeFileSync(resolve(assets,file),bytes);
  return '/static/'+file;
}
const cssLinks=/<link rel="stylesheet" href="\/([\w-]+\.css)">/g;
const sheets=[...html.matchAll(cssLinks)].map(m=>readFileSync(resolve(out,m[1]),'utf8'));
const css=await transform(sheets.join('\n'),{loader:'css',minify:true,charset:'utf8'});
const stylesheet=asset('style','css',css.code);
// Icons are literal kebab-case names in HTML and JS, including names in
// per-instrument maps. Keep only those available in this pinned Lucide build.
const used=new Set();
for(const name of readdirSync(out).sort().filter(n=>/\.(js|html)$/.test(n))){
  const source=readFileSync(resolve(out,name),'utf8');
  for(const [,token] of source.matchAll(/['"\x60]([a-z0-9-]+)['"\x60]/g)){
    const key=token.replace(/(^|-)([a-z0-9])/g,(_,sep,letter)=>letter.toUpperCase());
    if(Object.hasOwn(library,key))used.add(key);
  }
}
const names=[...used].sort().join(',');
const vendor=await build({
  stdin:{contents:"import {createIcons,"+names+"} from 'lucide';const icons={"+names+"};globalThis.lucide={createIcons:opts=>createIcons({...opts,icons})};",resolveDir:root},
  write:false,bundle:true,minify:true,format:'iife',target:'es2022',legalComments:'inline'
});
const icons=asset('lucide','js',vendor.outputFiles[0].contents);
const modules=/<script type="module" src="\/([\w-]+\.js)"><\/script>/g;
const imports=[...html.matchAll(modules)].map(m=>"import './web/"+m[1]+"';");
const {metafile}=await build({
  absWorkingDir:root,stdin:{contents:imports.join('\n'),resolveDir:root},
  bundle:true,splitting:true,format:'esm',target:'es2022',outdir:assets,
  entryNames:'app-[hash]',chunkNames:'[name]-[hash]',charset:'utf8',minify:true,metafile:true
});
const entry=Object.entries(metafile.outputs).find(([,info])=>info.entryPoint==='<stdin>');
const url=path=>'/static/'+path.split('/').pop();
const preloads=entry[1].imports.filter(i=>i.kind==='import-statement')
  .map(i=>'<link rel="modulepreload" href="'+url(i.path)+'">');
if(!sheets.length||!imports.length||!Object.values(metafile.outputs).some(o=>o.entryPoint==='web/score-engine.js')){
  throw Error('Expected separate catalog and reader bundles');
}
html=html.replace(cssLinks,'').replace(modules,'').replace('/icons/dist/umd/lucide.min.js',icons)
  .replace('</head>',['<link rel="stylesheet" href="'+stylesheet+'">',...preloads,
    '<script type="module" src="'+url(entry[0])+'"></script>','</head>'].join('\n'))
  .replace(/^\s+$/gm,'');
if(fnos){
  html=html.replace('<body>',`<body>
    <aside id="fnos-preview" hidden style="padding:10px;text-align:center;background:#fff2ce;color:#704915;font-size:14px">飞牛前端已运行 · HTTP 仅供预览。登录、云曲库及麦克风请使用已配置的 HTTPS 网页地址。</aside>
    <script>document.getElementById('fnos-preview').hidden=location.protocol==='https:';</script>`);
}
for(const name of ['index.html','lan.html'])writeFileSync(resolve(out,name),html);
for(const [module,folder,files] of [
  ['@coderline/alphatab','alpha',['LICENSE','dist/alphaTab.js','dist/alphaTab.min.js','dist/font','dist/soundfont/LICENSE','dist/soundfont/sonivox.sf2']],
  ['lucide','icons',['LICENSE','dist/umd/lucide.min.js']]
]){
  for(const file of files)copy('node_modules/'+module+'/'+file,resolve(out,folder,file));
}
if(fnos){
  writeFileSync(resolve(out,'release.json'),JSON.stringify({tag:'v'+version,target:'fnos'}));
  process.exit(0);
}
for(const file of ['worker/index.mjs','worker/wrangler.json','frontend.mjs','worker/setup.mjs','worker/README.md'])copy(file,resolve(dir,file));
writeFileSync(resolve(dir,'package.json'),JSON.stringify({name:'bandable-frontend',private:true,version,type:'module',
  scripts:{start:'node frontend.mjs',configure:'node worker/setup.mjs',verify:'wrangler deploy --dry-run --config worker/wrangler.json',deploy:'wrangler deploy --config worker/wrangler.json'},
  devDependencies:{wrangler:'4.173.1'}},null,2));
writeFileSync(resolve(out,'_headers'),"/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: same-origin\n  Permissions-Policy: microphone=(self), camera=()\n  X-Frame-Options: DENY\n\n/static/*\n  Cache-Control: public, max-age=31536000, immutable\n"+["/","/lan","/lan/","/lan.html","/index.html","/release.json"].map(path=>path+"\n  Cache-Control: no-cache\n").join(""));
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
