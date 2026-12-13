import {localKeyNetwork} from './augnet.js';
import {predictKeys} from './key-prediction.js';

const hash='abde4e34d93dd0f7feca8359bacc9d025019aa189532586cc091ec57476528e6';
const url=new URL('./augnet-key.bin?v='+hash.slice(0,12),import.meta.url).href;

async function loadNetwork() {
  // Cache only public weights. Neither score data nor predictions leave this worker
  // for remote services. CacheStorage may be unavailable on plain HTTP LANs.
  let cache;
  try { cache=await self.caches?.open('riffroom-augnet-v1'); } catch {}
  let response;
  try { response=await cache?.match(url); } catch {}
  const cached=!!response;
  response ??= await fetch(url);
  if (!response.ok) throw new Error('Model unavailable');
  const buffer=await response.arrayBuffer();
  let valid=buffer.byteLength===332588;
  if (valid && crypto.subtle) {
    const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',buffer));
    valid=Array.from(digest,b=>b.toString(16).padStart(2,'0')).join('')===hash;
  }
  if (!valid) {
    if (cached) await cache.delete(url);
    throw new Error('Invalid model weights');
  }
  if (!cached && cache) {
    try { await cache.put(url,new Response(buffer)); } catch {}
  }
  return localKeyNetwork(buffer);
}

self.onmessage=async ({data})=>{
  try {
    const model=await loadNetwork();
    self.postMessage({predictions:predictKeys(model,data)});
  } catch (error) {
    self.postMessage({error:error.message});
  }
};
