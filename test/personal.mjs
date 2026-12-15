import assert from 'node:assert/strict';
import {personalPanel} from '../web/personal.js';
import {readFileSync} from 'node:fs';

const markup=readFileSync(new URL('../web/index.html',import.meta.url),'utf8');
const elements=new Map();
function element(){
  return {dataset:{},children:[],classList:{toggle(){},remove(){},add(){}},setAttribute(){},
    append(...children){this.children.push(...children);},querySelector(){return this.children.at(-1);},
    replaceChildren(...children){this.children=children;},showModal(){this.open=true;},close(){this.open=false;this.onclose?.();}};
}
function get(id){
  assert(markup.includes('id="'+id+'"'),id);
  if(!elements.has(id))elements.set(id,element());
  return elements.get(id);
}
globalThis.document={createElement:element,getElementById:get};
let user='a',login=0,uploads=[];
const draw=personalPanel({owner:()=>user,login:()=>login++,select(){},upload:async(files,progress)=>{
  uploads.push(files);
  progress(0);progress(1,'过大的谱件');
}});
const view=()=>draw(0,[0,0,0,0],{quota:20*1048576,bytes:0});
view();
assert.deepEqual(get('personal-tabs').children.map(b=>Number(b.dataset.tab)),[1,3,4,0,2]);
assert(!get('cloud-storage').hidden);
draw(1,[0,5,0,1]);
assert(get('cloud-storage').hidden);
view();
assert(get('space-used').textContent.endsWith('20 MB'));
draw(0,[1,0,0,0,0],{quota:20*1048576,scoreBytes:1024,reviewBytes:512,bytes:1536});
assert.equal(get('space-hint').textContent,'原谱 1.0 KB · 精校 512 B');
assert.equal(get('space-used').textContent,'1.5 KB / 20 MB');
draw(4,[1,0,0,0,9999],undefined,10000);
assert.match(get('personal-tip').textContent,/9,999 \/ 10,000/);
view();
const picker=get('cloud-pick');
picker.files=[new File(['gp'],'a.gp'),new File(['xml'],'b.xml')];
picker.onchange();
assert(get('cloud-confirm').open);
assert.equal(get('cloud-files').children.length,2);
assert.equal(uploads.length,0);
await get('cloud-send').onclick();
assert.equal(uploads[0].length,2);
assert(get('upload-status').textContent.includes('过大的谱件'));
const drop=()=>get('library-content').ondrop({preventDefault(){},dataTransfer:{files:picker.files}});
drop();assert(get('cloud-confirm').open);
user='b';view();
assert(!get('cloud-confirm').open);
assert.equal(get('cloud-send').onclick,null);
assert.equal(uploads.length,1);
drop();await get('cloud-send').onclick();
assert.equal(uploads.length,2);
user=null;view();drop();assert.equal(login,1);
delete globalThis.document;
console.log('Personal tabs, file selection, drop, confirmation, batch errors and account switch passed');
