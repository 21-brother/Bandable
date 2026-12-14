import {existsSync,readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {validateScore} from '../catalog.mjs';
import assert from 'node:assert/strict';

const source=fileURLToPath(new URL('../seed/',import.meta.url));
export function buildLibrary(folder=source){
  const manifest=folder===source&&!existsSync(resolve(source,'library.json'))?'examples.json':'library.json';
  const entries=JSON.parse(readFileSync(resolve(folder,manifest),'utf8'));
  assert(Array.isArray(entries)&&entries.length>0&&entries.length<=100);
  const ids=new Set();
  let total=0;
  const items=entries.map(row=>{
    const {id,ext,sha}=row;
    assert(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(id)&&/^[a-z0-9]{2,10}$/.test(ext)&&!ids.has(id),'Invalid or duplicate ID');
    ids.add(id);
    const file=readFileSync(resolve(folder,id+'.'+ext));
    total+=file.length;
    assert(total<=12*1024*1024,'Split into smaller packages');
    assert.equal(createHash('sha256').update(file).digest('hex'),sha,id);
    validateScore(file,ext,assert);
    return {...row,file:file.toString('base64')};
  });
  const payload=Buffer.from(JSON.stringify({format:'riffroom-library',items}));
  assert(payload.length<=17*1024*1024,'Oversized library');
  return payload;
}
if(import.meta.main){
  const destination=resolve(process.argv[3]||'dist/library/Riffroom-Library.riffpack');
  const payload=buildLibrary(process.argv[2]);
  mkdirSync(dirname(destination),{recursive:true});
  writeFileSync(destination,payload);
  console.log(destination,payload.length,'bytes',createHash('sha256').update(payload).digest('hex'));
}
