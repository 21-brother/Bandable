import {parentPort} from 'node:worker_threads';
import {loadOriginal} from './gtp.mjs';
import * as alpha from '@coderline/alphatab/core';
import {estimateDifficulty} from './grade.mjs';

// Return only the requested metadata, never score contents.
parentPort.on('message',({bytes,measure})=>{
  try{

    const score=loadOriginal(bytes,alpha);
    parentPort.postMessage(measure?score.masterBars.map(bar=>bar.calculateDuration()):estimateDifficulty(score));
  }catch{
    parentPort.postMessage(0);
  }
});
