import assert from 'node:assert/strict';
import {limiter,validateScore,validateAudio} from '../safety.mjs';
let now=0;
const take=limiter(()=>now,2);
take('room',2,6);take('room',2,6);
assert.throws(()=>take('room',2,6),e=>e.status===429&&e.retry===10);
take('login',1);
assert.throws(()=>take('third',1),{status:429});
now=10000;take('room',2,6);
now=61000;take('third',1);
const buffer=s=>Buffer.from(s);
for(const [ext,data] of [['gp','PK'],['mxl','PK\x03\x04'],['gp5','%PDF-1.7'],['pdf','%PDF-1.7'],
  ['xml','<score-partwise><!ENTITY x "bad"></score-partwise>'],['musicxml','<html></html>'],['gpx','BCFZ']]){
  assert.throws(()=>validateScore(buffer(data),ext),{status:400});
}
validateScore(buffer('%PDF-1.7\n%%EOF'),'pdf');
validateScore(buffer('<score-timewise></score-timewise>'),'xml');
assert.throws(()=>validateAudio(Buffer.alloc(100)),{status:400});
validateAudio(buffer('OggS demo audio for test'));
console.log('Rate limits, bounded buckets and upload validation passed');
