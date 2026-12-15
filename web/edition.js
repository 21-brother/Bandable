import {validateExtra as checkExtra,validateSections} from '../sidecar.mjs';
export {EditionError,validateExtra,validateReview,maxExtra} from '../sidecar.mjs';

// HTTP on a LAN has no SubtleCrypto. Keep file identities equal across devices.
export function lanHash(bytes){
  const h=new Uint32Array(8),k=new Uint32Array(64);
  for(let n=2,i=0;i<64;n++){
    let prime=true;
    for(let j=2;j*j<=n;j++)if(!(n%j)){prime=false;break;}
    if(!prime)continue;
    if(i<8)h[i]=Math.sqrt(n)*2**32;
    k[i++]=Math.cbrt(n)*2**32;
  }
  const buf=new Uint8Array(Math.ceil((bytes.length+9)/64)*64);
  buf.set(bytes);buf[bytes.length]=128;
  const view=new DataView(buf.buffer);
  view.setBigUint64(buf.length-8,BigInt(bytes.length)*8n);
  const w=new Uint32Array(64),rot=(x,n)=>(x>>>n)|(x<<(32-n));
  for(let offset=0;offset<buf.length;offset+=64){
    for(let i=0;i<16;i++)w[i]=view.getUint32(offset+4*i);
    for(let i=16;i<64;i++){
      const x=w[i-15],y=w[i-2];
      w[i]=w[i-16]+(rot(x,7)^rot(x,18)^(x>>>3))+w[i-7]+(rot(y,17)^rot(y,19)^(y>>>10));
    }
    let [a,b,c,d,e,f,g,z]=h;
    for(let i=0;i<64;i++){
      const t=z+(rot(e,6)^rot(e,11)^rot(e,25))+((e&f)^(~e&g))+k[i]+w[i];
      const u=(rot(a,2)^rot(a,13)^rot(a,22))+((a&b)^(a&c)^(b&c));
      z=g;g=f;f=e;e=(d+t)|0;d=c;c=b;b=a;a=(t+u)|0;
    }
    [a,b,c,d,e,f,g,z].forEach((x,i)=>h[i]+=x);
  }
  return Array.from(h,x=>x.toString(16).padStart(8,'0')).join('');
}
export async function fingerprint(bytes){
  if(!crypto.subtle)return lanHash(bytes);
  const hash=await crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,'0')).join('');
}
export function localExtra(hash,extra){
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open('riffroom-extras',1);
    req.onupgradeneeded=()=>req.result.createObjectStore('annotations');
    req.onerror=()=>reject(req.error);
    req.onsuccess=()=>{
      const db=req.result,writing=extra!==undefined;
      const tx=db.transaction('annotations',writing?'readwrite':'readonly');
      const store=tx.objectStore('annotations');
      const r=!writing?store.get(hash):extra===null?store.delete(hash):store.put(extra,hash);
      tx.oncomplete=()=>resolve(r.result);
      tx.onabort=()=>reject(tx.error);
      db.close();
    };
  });
}


export function scoreAnalysis(score,review,compute){
  if(!review)return compute(score);
  return {
    chords:{timeline:review.timeline,inferred:false,reviewed:true},
    structure:{sections:review.sections,density:review.density,source:'精校'},
    keys:review.keys
  };
}

export function officialData(result,sha,bars){
  const {edition,revision}=result;
  if(!Number.isSafeInteger(revision)||revision<0)throw Error('官方精校版本无效');
  if(!edition)return {revision};
  if(edition.mode==='full')return {revision,extra:checkExtra(edition.extra,sha,bars)};
  if(edition.mode!=='sections'||edition.sha256!==sha||edition.count!==bars.length)throw Error('官方段落不匹配');
  return {revision,sections:validateSections(edition.sections,bars.length)};
}
