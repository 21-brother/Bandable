// Schema shared by the browser, the library API and ephemeral rooms.
export const maxExtra=4*1024*1024;
export const playableFormats=['mid','midi','gp','gtp','gp3','gp4','gp5','gpx','xml','musicxml','mxl'];
export const scoreFormats=[...playableFormats,'pdf'];
export class EditionError extends Error{}
function check(valid){
  if(!valid)throw new EditionError('扩展数据不完整或与原谱不一致。请核对文件和小节。');
}
export const validHash=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
export function validateExtra(extra,hash,bars){
  check(validHash(hash)&&extra?.sha256===hash);
  const clean={sha256:hash,...validateReview(extra,bars)};
  check(new TextEncoder().encode(JSON.stringify(clean)).length<=maxExtra);
  return clean;
}
// Rebuild from known fields only. Never trust annotations supplied by another device.
export function validateReview(data,bars){
  const n=bars?.length??data?.timeline?.length;
  check(playableFormats.includes(data?.ext) && n>0 && n<=25000 && Array.isArray(data.timeline) && data.timeline.length===n &&
    Array.isArray(data.density) && data.density.length===n);
  function changes(rows,convert){
    check(Array.isArray(rows) && rows.length<=n && rows[0]?.start===0);
    return rows.map((row,i)=>{
      check(Number.isInteger(row?.start) && row.start<n && (!i||row.start>rows[i-1].start));
      return convert(row);
    });
  }
  const keys=changes(data.keys,({start,fifths,minor})=>{
    check((fifths===null || Number.isInteger(fifths)&&Math.abs(fifths)<=7) && typeof minor==='boolean');
    return {start,fifths,minor,inferred:false};
  });
  const sections=validateSections(data.sections,n);
  const density=data.density.map(row=>{
    check(Array.isArray(row)&&row.length===4&&row.every(v=>Number.isSafeInteger(v)&&v>=0));
    return row.slice();
  });
  const timeline=data.timeline.map((bar,i)=>{
    const duration=bars?bars[i].calculateDuration():bar?.duration;
    check(bar?.duration===duration && Number.isFinite(duration) && duration>=0 && duration<=1e8 && Array.isArray(bar.spans) && bar.spans.length<=512);
    let cursor=0;
    const spans=bar.spans.map(span=>{
      check(span && Number.isFinite(span.start) && Number.isFinite(span.end) && span.start>=cursor &&
        span.start<span.end && span.end<=duration && typeof span.name==='string' && span.name.trim() && span.name.length<=40);
      cursor=span.end;
      return {start:span.start,end:span.end,name:span.name};
    });
    return {duration,spans};
  });
  return {ext:data.ext,keys,sections,density,timeline};
}

export function validateSections(rows,n){
  check(Number.isSafeInteger(n)&&n>0&&n<=25000&&Array.isArray(rows)&&rows.length<=n&&rows[0]?.start===0);
  return rows.map(({start,name},i)=>{
    check(Number.isInteger(start)&&start<n&&(!i||start>rows[i-1].start));
    check(typeof name==='string'&&name.trim()&&name.length<=128);
    return {start,name,kind:name.replace(/\s*\d+$/,'')};
  });
}
