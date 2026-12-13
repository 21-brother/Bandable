import assert from 'node:assert/strict';
import {requestShortPackets,receiveStats,adaptBuffer} from '../web/live.js';
import {probeSummary,profiles,probeLink} from '../web/link-test.js';
assert.deepEqual(profiles.map(p=>p.kbps*10/8),profiles.map(p=>p.bytes));
assert.deepEqual(probeSummary([18,9,35,652],5),{median:18,p95:35,missed:2,sent:5});
assert.deepEqual(probeSummary([],60),{median:null,p95:null,missed:60,sent:60});

// Exercise the diagnostic channel without audio devices or a browser.
{
  const sent=[];
  const channel={readyState:'open',bufferedAmount:0,send:b=>sent.push(b.slice(0)),close(){}};
  const probe=probeLink({createDataChannel(name,options){
    assert.equal(options.ordered,false);
    assert.equal(options.maxRetransmits,0);
    return channel;
  }},24);
  probe.tick();
  assert.equal(sent[0].byteLength,30);
  channel.onmessage({data:sent[0].slice(0)});
  assert.equal(new DataView(sent[1]).getUint8(1),1);
  channel.onmessage({data:sent[1]});
  channel.onmessage({data:sent[0].slice(0,20)});
  channel.onmessage({data:new ArrayBuffer(30)});
  assert.equal(sent.length,2);
  assert.equal(probe.summary().sent,1);
  assert.equal(probe.summary().missed,0);
  for(const {kbps,bytes} of profiles) {
    probe.reset(kbps);
    assert.equal(probe.summary().sent,0);
    probe.tick();
    assert.equal(sent.at(-1).byteLength,bytes);
  }
  probe.close();
  probe.tick();
  assert.equal(sent.length,5);
}

const audio='v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2\r\na=ptime:20\r\n';
const short=requestShortPackets(audio);
assert.equal(short.match(/a=ptime:/g).length,1);
assert(short.includes('a=ptime:10\r\n'));
assert.equal(requestShortPackets(short),short);
assert.equal(requestShortPackets('v=0'),'v=0');
const report=new Map([
  ['transport',{type:'transport',selectedCandidatePairId:'pair'}],
  ['pair',{type:'candidate-pair',currentRoundTripTime:.007}],
  ['in',{id:'in',type:'inbound-rtp',kind:'audio',packetsLost:4,packetsReceived:196,
    jitterBufferDelay:4,jitterBufferEmittedCount:200}]
]);
const measured=receiveStats(report,{id:'in',packetsLost:1,packetsReceived:99,
  jitterBufferDelay:3,jitterBufferEmittedCount:100});
assert.equal(measured.rtt,.007);
assert.equal(measured.loss,.03);
assert.equal(measured.buffer,.01);
assert.equal(receiveStats(report,measured.inbound).buffer,undefined);
for(const pcm of [false,true]) {
  const peer={pcm,target:12};
  for(let i=0;i<4;i++) peer.target=adaptBuffer(peer,.022,.03);
  assert.equal(peer.target,45);
  for(let i=0;i<16;i++) peer.target=adaptBuffer(peer,.002,0);
  assert.equal(peer.target,12);
}

// Run both audio processors in a deterministic simulated render clock.
const processors=new Map();
globalThis.registerProcessor=(name,ctor)=>processors.set(name,ctor);
globalThis.currentFrame=0;
globalThis.AudioWorkletProcessor=class {
  port={postMessage:v=>this.messages.push(structuredClone(v))};
  messages=[];
};
await import('../web/pcm-worklet.js');
const capture=new (processors.get('riff-capture'))();
for(let i=0;i<16;i++) capture.process([[new Float32Array(64).fill(i%2?.5:-.5)]]);
assert.equal(capture.messages.length,8);
assert(capture.messages.every(packet=>packet.byteLength===260));
const player=new (processors.get('riff-playout'))();
const push=i=>player.port.onmessage({data:capture.messages[i]});
function read(){
  const out=new Float32Array(128);
  player.process([],[[out]]);
  globalThis.currentFrame+=128;
  return out;
}
push(0);push(2);push(1);
assert.equal(read()[0],0);
push(3);
const data=read();
assert.equal(data[0],-.5);
assert.equal(data[64],.5);
assert(player.wait>2 && player.wait<3);
assert.equal(player.missed,0);
read();read();read();
assert.equal(player.next,4);
read(); // An empty queue holds its read position for a late burst.
assert.equal(player.next,4);
push(4);
assert.equal(read()[0],-.5);
push(6); // Known missing packet. Advance the read position and fade.
const gap=read();
assert(Math.abs(gap[127])<.001);
assert.equal(read()[0],-.5);
assert.equal(player.missed,2);
push(7);
player.port.onmessage({data:{target:45}});
assert.equal(player.queue.size,1);
assert.equal(player.target,17);
player.port.onmessage({data:25});
assert.equal(player.queue.size,0);
assert.equal(player.target,10);
assert.equal(read()[0],0);
console.log('Opus packet request, per-window statistics and PCM playout tests passed');
