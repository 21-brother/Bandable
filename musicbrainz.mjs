// Explicit, administrator-initiated lookups only. No files, sources, user IDs or session cookies leave the service.
const uuid=s=>typeof s==='string'&&/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(s);
const short=(s,n=150)=>typeof s==='string'?s.trim().slice(0,n):'';
function recording(r){
  const credits=r['artist-credit']||[];
  const releases=(r.releases||[]).filter(v=>v.title).sort((a,b)=>(a.date||'9999').localeCompare(b.date||'9999'));
  const perf=(r.relations||[]).filter(v=>v.type==='performance'&&uuid(v.work?.id));
  return {title:short(r.title),artist:short(credits.map(c=>(c.name||c.artist?.name||'')+(c.joinphrase||'')).join(''),100),
    artistMbid:credits.length===1&&uuid(credits[0].artist?.id)?credits[0].artist.id:'',
    year:short(r['first-release-date']||releases[0]?.date,4),album:short(releases[0]?.title),
    recordingMbid:r.id,mbid:perf.length===1?perf[0].work.id:'',note:short(r.disambiguation)};
}
export function musicBrainz({env,fail,check,label,send=fetch}){
  const contact=(env.RIFFROOM_MB_CONTACT||'').trim();
  const enabled=/^[\x21-\x7e]{3,150}$/.test(contact)&&/^(?:https:\/\/[^/]+|[^@]+@[^@]+\.)/.test(contact);
  let next=0;
  const cache=new Map();
  async function get(path,params){
    if(!enabled)fail(503,'尚未配置 MusicBrainz 在线服务，可手动关联作品网址');
    const url=new URL('https://musicbrainz.org/ws/2/'+path);
    url.search=new URLSearchParams({...params,fmt:'json'});
    const prior=cache.get(url.href);
    if(prior?.until>Date.now())return prior.data;
    const slot=Math.max(next,Date.now());
    if(slot>Date.now()+3300)fail(429,'音乐资料查询繁忙，稍后再试');
    next=slot+1100;
    if(slot>Date.now())await new Promise(resolve=>setTimeout(resolve,slot-Date.now()));
    let data;
    try{
      const response=await send(url,{redirect:'error',signal:AbortSignal.timeout(6000),
        headers:{accept:'application/json','user-agent':'RiffRoom/0.18.0 ('+contact+')'}});
      if(!response.ok){await response.body?.cancel();if(response.status===429||response.status===503)next=Date.now()+30000;throw Error();}
      const buffers=[];let size=0;
      for await(const b of response.body){
        size+=b.length;
        if(size>2*1024*1024)throw Error();
        buffers.push(b);
      }
      data=JSON.parse(Buffer.concat(buffers).toString());
    }catch{fail(502,'MusicBrainz 暂不可用，请稍后重试或手动填写');}
    if(cache.size>=32)cache.delete(cache.keys().next().value);
    cache.set(url.href,{until:Date.now()+900000,data});
    return data;
  }
  async function lookup(me,d){
    if(!me?.admin)fail(403,'仅管理员可匹配音乐资料');
    if(d.account!==me.id)fail(409,'账号已变化，请刷新');
    if(d.recordingMbid){
      check(uuid(d.recordingMbid));
      const r=await get('recording/'+d.recordingMbid,{inc:'artist-credits releases work-rels'});
      check(r.id===d.recordingMbid,'录音编号不匹配');
      return {candidate:recording(r)};
    }
    if(d.mbid){
      check(uuid(d.mbid));
      const w=await get('work/'+d.mbid,{inc:'artist-rels'});
      check(w.id===d.mbid,'作品编号不匹配');
      const names=types=>short([...new Set((w.relations||[]).filter(r=>types.includes(r.type)).map(r=>r.artist?.name).filter(Boolean))].join('、'));
      return {candidate:{mbid:w.id,title:short(w.title),composer:names(['composer']),lyricist:names(['lyricist']),arranger:names(['arranger'])}};
    }
    const term=(s,n)=>label(s,n).replace(/["\\]/g,' ').trim();
    const query='recording:"'+term(d.title,150)+'"'+(d.artist?' AND artist:"'+term(d.artist,100)+'"':'');
    const data=await get('recording',{query,limit:'10'});
    return {items:(data.recordings||[]).filter(r=>uuid(r.id)).map(recording)};
  }
  return {enabled,lookup};
}
