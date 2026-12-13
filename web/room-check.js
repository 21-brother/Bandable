import {profiles,probeLink} from './link-test.js';
import {describe} from './live.js';

const el=id=>document.getElementById(id);
const ms=value=>value==null?'—':value.toFixed(1)+' ms';
const cell=(tag,text)=>Object.assign(document.createElement(tag),{textContent:text});

export function createCheck(request,current) {
  const panel=el('check-box'),quality=el('check-quality'),live=el('live-quality');
  const peers=new Map(),rows=new Map();
  let id,own,ack=0,ticker,pending,rate,notice;
  const unsupported=!window.RTCPeerConnection;
  function remove(p) {
    peers.delete(p.id);
    p.channel.close();
    p.pc.close();
  }
  function disconnect() {
    clearInterval(ticker);
    for(const p of peers.values()) remove(p);
    own=null;
    ack=0;
  }
  function close() {
    disconnect();
    rows.clear();
    el('check-rows').replaceChildren();
    id=pending=notice=null;
    panel.close();
    el('check-error').textContent='';
  }
  async function signal(p,type) {
    const desc=await describe(p.pc,type);
    if(desc && peers.get(p.id)===p) await request('probe',current(),{id,from:own,to:p.id,...desc});
  }
  function add(remote) {
    const pc=new RTCPeerConnection(current().route);
    const p={id:remote,pc,channel:probeLink(pc,rate),since:Date.now()};
    peers.set(remote,p);
    if(own<remote) signal(p,'offer').catch(()=>p.failed=true);
  }
  async function accept(p,msg) {
    await p.pc.setRemoteDescription({type:msg.type,sdp:msg.sdp});
    if(peers.get(p.id)===p && msg.type==='offer') await signal(p,'answer');
  }
  function open() {
    if(!panel.open) {
      quality.value=live.value;
      panel.showModal();
    }
  }
  async function change(action) {
    const s=current();
    if(!s || pending) return;
    const op=pending={action};
    el('check-error').textContent='';
    render(s);
    try {
      await request('check',s,{action,id,rate:Number(live.value)});
      if(current()!==s || pending!==op) return;
      op.sent=true;
      if(action==='leave' || action==='end') {
        disconnect();
        panel.close();
      }
    } catch(e) {
      if(current()!==s || pending!==op) return;
      pending=null;
      el('check-error').textContent=e.message;
      render(s);
      open();
    }
  }
  function entry() {
    open();
    if(!id && current()?.host && !unsupported) change('start');
  }
  el('check-open').onclick=el('check-quick').onclick=entry;
  el('check-close').onclick=el('check-later').onclick=()=>panel.close();
  el('check-action').onclick=()=>{
    if(!own && quality.value!==live.value) applyChoice();
    change(own?(current().host?'end':'leave'):id?'join':'start');
  };
  function applyChoice() {
    live.value=quality.value;
    live.dispatchEvent(new Event('change'));
  }
  quality.onchange=()=>{if(own) applyChoice();};
  live.addEventListener('change',()=>{
    quality.value=live.value;
    if(own) {
      rate=Number(live.value);
      for(const p of peers.values()) p.channel.reset(rate);
      change('quality');
    }
  });
  function render(s) {
    const active=!!own,count=s.members.filter(m=>m.testing).length;
    el('timing-network').hidden=!s.host && !id;
    const label=!id?'发起延迟测试':active?'测试中 · '+count+' 人':'加入延迟测试';
    for(const button of [el('check-open'),el('check-quick')]) {
      button.hidden=!id && !s.host;
      button.disabled=!!pending;
      button.querySelector('span').textContent=label;
      button.title=label;
      button.setAttribute('aria-label',label);
      button.classList.toggle('running',!!id);
    }
    el('check-heading').textContent=active?'延迟测试 · '+count+' 人':id?'房主邀请你测试延迟':'延迟测试';
    el('check-intro').textContent=unsupported?'当前浏览器不支持 WebRTC 直连。':active?
      (count===1?'等待其他成员加入。可以收起面板，测试会继续。':'实时显示你与每位成员的'+(s.route?.iceTransportPolicy==='relay'?'中继':'直连')+'往返时间。收起面板后继续测试。'):
      id?'加入后将与所有参测成员互发模拟数据包。无需开麦，也不会加入收听。':'房主发起后，成员可自行选择加入。';
    const action=el('check-action');
    action.textContent=active?(s.host?'结束测试':'退出测试'):id?'加入测试':'发起测试';
    action.disabled=!!pending || unsupported || (!id && !s.host);
    action.classList.toggle('primary',!active);
    el('check-later').textContent=active?'收起':'暂不参加';
    el('check-report').hidden=!active;
    if(active || !panel.open) quality.value=live.value;
    quality.disabled=!!pending;
    s.direct={};
    if(!active) return;
    const others=s.members.filter(m=>!m.self);
    el('check-table').hidden=!others.length;
    for(const [uid,row] of rows) if(!others.some(m=>m.uid===uid)) {
      rows.delete(uid);
      row.remove();
    }
    for(const m of others) {
      let row=rows.get(m.uid);
      if(!row) {
        row=el('check-rows').insertRow();
        rows.set(m.uid,row);
        const title=row.insertCell();
        title.append(cell('b',m.name),cell('small',''));
        for(let i=0;i<3;i++) row.insertCell();
      }
      const [name,median,p95,loss]=row.cells;
      name.lastChild.textContent=m.testing?profiles.find(p=>p.kbps===m.rate)?.name+' · '+m.rate+' kbps':'';
      const p=peers.get(m.probe),data=p?.channel.summary();
      const failed=p && (p.failed || ['failed','closed'].includes(p.pc.connectionState) || (!p.channel.ready() && Date.now()-p.since>10000));
      const state=m.stale?'离线':!m.testing?'未加入':failed?'连接失败':!p?.channel.ready()?'连接中':
        !data.sent?'采样中':data.median==null?'无回包':'';
      median.textContent=state || ms(data.median);
      median.className=state?'':data.median<40?'good':data.median<90?'fair':'poor';
      if(m.testing && !m.stale) s.direct[m.uid]={text:median.textContent,tone:median.className};
      p95.textContent=state?'—':ms(data.p95);
      loss.textContent=data?.sent && !failed?(data.missed*100/data.sent).toFixed(1)+'%':'—';
    }
  }
  function update(s,packet,sentOp) {
    if(sentOp && pending===sentOp) pending=null;
    const self=s.members.find(m=>m.self);
    if(id!==packet.check) {
      if(id) close();
      id=packet.check;
    }
    if(own!==self?.probe) {
      disconnect();
      own=self?.probe;
      if(own) {
        rate=Number(live.value);
        ticker=setInterval(()=>{for(const p of peers.values()) p.channel.tick();},10);
      }
    }
    if(own) {
      const ids=s.members.filter(m=>!m.self && m.probe).map(m=>m.probe);
      for(const p of peers.values()) if(!ids.includes(p.id)) remove(p);
      for(const remote of ids) if(!peers.has(remote)) add(remote);
      for(const msg of packet.probes) {
        if(msg.id<=ack) continue;
        ack=msg.id;
        const p=peers.get(msg.from);
        if(p) accept(p,msg).catch(()=>p.failed=true);
      }
      if(!pending && self.rate!==Number(live.value)) change('quality');
    }
    render(s);
    if(id && notice!==id) {
      notice=id;
      el('check-error').textContent='';
      open();
    }
  }
  return {update,render,open:entry,close,ack:()=>ack,submitted:()=>pending?.sent?pending:null};
}
