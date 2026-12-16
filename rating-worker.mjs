import {parentPort} from 'node:worker_threads';
import {isMidi} from './midi.mjs';
import {midiRatingScore} from './midi-score.mjs';
import {loadOriginal} from './gtp.mjs';
import * as alpha from '@coderline/alphatab/core';
import {estimateDifficulty} from './grade.mjs';

// Return only the requested metadata, never score contents.
parentPort.on('message',({bytes,measure})=>{
  try{
    const score=isMidi(bytes)?midiRatingScore(bytes):loadOriginal(bytes,alpha);
    parentPort.postMessage(measure?score.masterBars.map(bar=>bar.calculateDuration()):estimateDifficulty(score));
  }catch{
    parentPort.postMessage(0);
  }
});
