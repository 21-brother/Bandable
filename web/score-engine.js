import {GtpError} from '../gtp.mjs';
import {MidiError} from '../midi.mjs';
export {loadOriginal} from '../gtp.mjs';
export {applyMidiPerformance} from '../midi-score.mjs';
export const isImportError=err=>err instanceof GtpError||err instanceof MidiError;

// Keep inference weights and structure analysis off the catalog's startup path.
export {chordMap} from './chords.js';
export {mountSections} from './section-strip.js';
