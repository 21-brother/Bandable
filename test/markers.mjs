import assert from 'node:assert/strict';
import {capturePosition,groupMarks} from '../web/markers.js';
import {localScoreFilter} from '../search-text.mjs';

const api={
  tickPosition:8281,timePosition:6900,playbackSpeed:.75,isLooping:false,
  tickCache:{masterBars:[0,1,0,1].map((index,i)=>({masterBar:{index},start:3840*i,end:3840*(i+1)}))},
  playbackRange:{startTick:0,endTick:15360}
};
const selection={enabled:false,from:1,to:2,exact:false};
// A whole-score selection, a stale checkbox or a pending range alone must
// never cause a position bookmark to turn repeat on when reopened.
const point={tick:8280,bar:1,ms:5175,loop:null};
assert.deepEqual(capturePosition(api,selection),point);
assert.deepEqual(capturePosition(api,{...selection,enabled:true}),point);
api.isLooping=true;
assert.deepEqual(capturePosition(api,selection),point);
selection.enabled=true;
assert.deepEqual(capturePosition(api,selection).loop,{from:1,to:2,startTick:0,endTick:15360,exact:false});
api.playbackRange={startTick:8160,endTick:9600};
const exact=capturePosition(api,{enabled:true,from:1,to:1,exact:true});
assert.deepEqual(exact,{...point,loop:{from:1,to:1,startTick:8160,endTick:9600,exact:true}});
api.playbackRange=null;
assert.deepEqual(capturePosition(api,selection),point);
api.tickPosition=0;
assert.equal(capturePosition(api,selection).tick,0);

const fixture=[
  {sha:'a',name:'尾奏',title:'春日影',ext:'gp',tick:4960},
  {sha:'b',name:'间奏',title:'春日影',ext:'mxl',tick:880},
  {sha:'a',name:'主歌',title:'春日影',ext:'gp',tick:960},
  {sha:'a',name:'主歌循环',title:'春日影',ext:'gp',tick:960,loop:exact.loop}
];
const original=structuredClone(fixture);
const result=groupMarks(fixture);
assert.deepEqual(result.map(r=>r.sha),['a','b']);
assert.deepEqual(result[0].marks.map(m=>m.name),['主歌','主歌循环','尾奏']);
assert.deepEqual(fixture,original);
assert.deepEqual(groupMarks(fixture.filter(localScoreFilter('主歌')))[0].marks,[fixture[2],fixture[3]]);
assert.deepEqual(groupMarks([]),[]);
assert.equal(groupMarks(Array.from({length:27},(_,tick)=>({...fixture[0],tick})))[0].marks.length,27);
console.log('Bookmark position, active ranges, repeat passes, grouping, search and version isolation passed.');
