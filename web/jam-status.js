export function rehearsalStatus(members){
  const playing=members.filter(m=>m.joined&&!m.listening&&!m.stale);
  const tracks=new Map();
  for(const m of playing){
    if(!Number.isInteger(m.track))continue;
    if(!tracks.has(m.track))tracks.set(m.track,[]);
    tracks.get(m.track).push(m.name);
  }
  return {
    tracks,
    doubles:[...tracks].filter(([,names])=>names.length>1),
    pending:members.filter(m=>m.invited&&!m.joined&&!m.left&&!m.declined&&!m.stale).length,
    away:members.filter(m=>m.stale&&(m.invited||m.joined)&&!m.declined&&!m.left).length,
    players:playing.length,
    listeners:members.filter(m=>m.listening&&!m.stale).length
  };
}
export function rehearsalPlan(title,{loop,speed,shift}){
  const range=loop?'第 '+loop[0]+'–'+loop[1]+' 小节 · 循环':'整首歌';
  const tuning=Number.isInteger(shift)?shift?(shift>0?'+':'')+shift+' 半音':'原调':'';
  return [title,range,Number.isFinite(speed)?Math.round(speed*100)+'%':'',tuning].filter(Boolean).join(' · ');
}
