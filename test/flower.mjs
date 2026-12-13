// Optional integration test. Pass the local 197-bar 花の塔.gp as the argument.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as a from '@coderline/alphatab';
import {chordMap} from '../web/chords.js';
import {melodyAnalysis} from '../web/melody.js';
import {analyseSections} from '../web/sections.js';
import {prepareKeys,refineKeys,keyName} from '../web/keys.js';
import {localKeyNetwork} from '../web/augnet.js';
import {keyFeatures} from '../web/key-features.js';
import {predictKeys} from '../web/key-prediction.js';

const score=a.importer.ScoreLoader.loadScoreFromBytes(readFileSync(process.argv[2]));
assert.equal(score.masterBars.length,197);
const harmony=chordMap(score);
const melody=melodyAnalysis(score,harmony);
const {sections,source}=analyseSections(score,harmony,melody);
assert.equal(source,'推测');
assert.deepEqual(sections.map(s=>[s.start+1,s.name]),[
  [1,'前奏'],[10,'主歌 1'],[19,'预副歌 1'],[28,'副歌 1'],[60,'间奏 1'],
  [67,'主歌 2'],[76,'预副歌 2'],[84,'副歌 2'],[116,'间奏 2'],[124,'桥段'],
  [143,'副歌 3'],[175,'副歌延伸'],[184,'尾奏']
]);
const hook=melody.groups.find(g=>g.length===32);
assert.deepEqual(hook.copies.map(c=>[c.start+1,c.shift-hook.copies[0].shift]),[[28,0],[84,-1],[143,0]]);
const analysis=prepareKeys(score,harmony,melody);
const bytes=readFileSync(new URL('../web/augnet-key.bin',import.meta.url));
const model=localKeyNetwork(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));
const predictions=predictKeys(model,keyFeatures(score,analysis.sections));
for (const keys of [analysis.sections,refineKeys(analysis,predictions)]) {
  assert.deepEqual(keys.map(k=>[k.start+1,keyName(k)]),
    [[1,'A♭ 大调'],[27,'A 大调'],[66,'A♭ 大调'],[142,'A 大调']]);
}
console.log('花の塔 passed (197 measures, 13 sections, three choruses, four key regions with and without AI)');
