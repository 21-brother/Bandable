// The target payload assumes 10 ms Opus packets. SCTP framing and the
// browser event loop differ from RTP. Never use these numbers for device sync.
export const profiles=[
  {name:'省流',kbps:24,bytes:30},
  {name:'均衡',kbps:48,bytes:60},
  {name:'高音质',kbps:96,bytes:120}
];
const attempts=200,deadline=650;
export function probeSummary(values,sent=attempts) {
  const sorted=values.filter(n=>Number.isFinite(n) && n>=0 && n<=deadline).sort((a,b)=>a-b);
  const percentile=q=>sorted[Math.ceil(sorted.length*q)-1]??null;
  return {median:percentile(.5),p95:percentile(.95),missed:sent-sorted.length,sent};
}

// Each endpoint sends its own profile and acknowledges incoming probes with
// short replies. This keeps the simulated payload independent in both directions.
export function probeLink(pc,rate) {
  const link=pc.createDataChannel('riff-timing',{id:2,negotiated:true,ordered:false,maxRetransmits:0});
  link.binaryType='arraybuffer';
  const sizes=profiles.map(p=>p.bytes);
  let seq=0,windowStart=0,responses=0,bytes,closed=false;
  const sent=new Map();
  function reset(kbps) {
    bytes=profiles.find(p=>p.kbps===kbps).bytes;
    sent.clear();
  }
  reset(rate);
  link.onmessage=({data})=>{
    if(closed || link.readyState!=='open' || !(data instanceof ArrayBuffer) || data.byteLength<8) return;
    const view=new DataView(data),now=performance.now();
    if(view.getUint8(0)!==82) return;
    if(view.getUint8(1)===0 && sizes.includes(data.byteLength)) {
      if(now-windowStart>=1000) {windowStart=now;responses=0;}
      if(++responses>150 || link.bufferedAmount>4096) return;
      view.setUint8(1,1);
      try {link.send(data.slice(0,8));} catch { /* link closing */ }
    } else if(view.getUint8(1)===1 && data.byteLength===8) {
      const packet=sent.get(view.getUint32(2));
      if(packet && packet.ms==null && now-packet.at<=deadline) packet.ms=now-packet.at;
    }
  };
  function tick() {
    if(closed || link.readyState!=='open') return;
    const now=performance.now();
    sent.set(++seq,{at:now});
    if(sent.size>attempts) sent.delete(sent.keys().next().value);
    if(link.bufferedAmount>4096) return;
    const packet=new DataView(new ArrayBuffer(bytes));
    packet.setUint8(0,82);
    packet.setUint32(2,seq);
    try {link.send(packet.buffer);} catch { /* account as missing */ }
  }
  function summary() {
    const now=performance.now(),values=[];
    let total=0;
    for(const packet of sent.values()) {
      if(now-packet.at>3500) continue;
      if(packet.ms!=null) values.push(packet.ms);
      else if(now-packet.at<=deadline) continue;
      total++;
    }
    return probeSummary(values,total);
  }
  return {tick,summary,reset,ready:()=>link.readyState==='open',close:()=>{closed=true;sent.clear();link.close();}};
}
