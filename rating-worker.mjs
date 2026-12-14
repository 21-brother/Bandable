import {parentPort} from 'node:worker_threads';
import {loadOriginal} from './gtp.mjs';
import * as alpha from '@coderline/alphatab/core';
import {estimateDifficulty} from './grade.mjs';

// Only the overall grade crosses the worker boundary. Never log score contents.
parentPort.on('message',bytes=>{
  try{

    const score=loadOriginal(bytes,alpha);
    parentPort.postMessage(estimateDifficulty(score));
  }catch{
    parentPort.postMessage(0);
  }
});
