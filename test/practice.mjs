import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as alpha from '@coderline/alphatab';
import {grades,arrange} from '../web/arrangement.js';
import {originalLevel,rateScore,estimateDifficulty} from '../web/difficulty.js';
import {rehearsalPlan,rehearsalStatus} from '../web/jam-status.js';

import {readCollections,moveSong} from '../web/collections.js';
const catalog=readCollections({groups:[null,{id:'valid',name:'练习',ids:['a','b','a',null,'c']},{id:'bad'}],
  tags:{a:['Rock',null,'#rock','排练'],b:'invalid'}});
assert.equal(catalog.groups.length,1);
assert.deepEqual(catalog.tags.a,['Rock','排练']);
assert.equal(catalog.tags.b,undefined);
const ids=catalog.groups[0].ids;
assert.deepEqual(ids,['a','b','c']);
assert.equal(moveSong(ids,'a','c'),true);
assert.deepEqual(ids,['c','b','a']);
assert.equal(moveSong(ids,'a','gone'),false);
assert.deepEqual(readCollections(null).groups,[]);
assert.deepEqual(grades,['极简','简化','标准']);
const bytes=readFileSync(new URL('../seed/train.gp',import.meta.url));
const score=alpha.importer.ScoreLoader.loadScoreFromBytes(bytes);
const song={id:'local:test'};
const difficulty=rateScore(song,score);
assert(difficulty>=1&&difficulty<=5);
arrange(score,score.tracks.map(()=>0),new alpha.Settings());
assert.equal(originalLevel(song),difficulty);
assert.equal(originalLevel({id:'room:test',songId:'local:test'}),difficulty);
const written=(tempo,duration)=>({tempo,tracks:[{staves:[{bars:[{voices:[{
  beats:Array.from({length:duration},()=>({duration,notes:[{}]}))
}]}]}]}]});
assert(estimateDifficulty(written(75,4))<estimateDifficulty(written(160,16)));
assert.equal(rehearsalPlan('歌曲',{loop:[3,7],speed:.75,shift:2}),'歌曲 · 第 3–7 小节 · 循环 · 75% · +2 半音');
const status=rehearsalStatus([{name:'A',joined:true,track:0},{name:'B',joined:true,track:0},
  {joined:true,listening:true},{invited:true},{invited:true,declined:true},{invited:true,stale:true},{invited:true,left:true}]);
assert.deepEqual(status.doubles,[[0,['A','B']]]);
assert.deepEqual([status.players,status.listeners,status.pending,status.away],[2,1,1,1]);
console.log('Original difficulty, independent track levels and rehearsal summaries passed');
