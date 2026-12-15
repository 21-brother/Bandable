import {parseLabel,shiftedKey,shiftedLabel} from './chord-display.js';

function setPitch(note,pitch) {
  note.octave=Math.floor(pitch/12);
  note.tone=pitch%12;
  note.string=note.fret=NaN;
}

// Keep the instrument tuning. Match all simultaneous attacks together so that
// moving a note to another string can make room for a second chord tone.
function refret(staff,groups,limit,retuned) {
  const tuning=[...staff.tuning].reverse().map(open=>open+staff.capo);
  const busy=tuning.map(()=>-Infinity);
  let missing=0;
  for (const [start,notes] of [...groups].sort((a,b)=>a[0]-b[0])) {
    const owners=new Map();
    for (const entry of notes) {
      const {note,pitch}=entry;
      const tied=note.isTieDestination;
      entry.strings=tuning.map((_,i)=>i+1).filter(s=>{
        const fret=pitch-tuning[s-1];
        return busy[s-1]<=start && fret>=0 && fret<=limit && (!tied || s===note.tieOrigin?.string);
      }).sort((a,b)=>retuned
        ? Math.abs(pitch-tuning[a-1]-note.fret)-Math.abs(pitch-tuning[b-1]-note.fret)
        : Math.abs(a-note.string)-Math.abs(b-note.string));
    }
    function assign(entry,seen) {
      for (const s of entry.strings) {
        if (seen.has(s)) continue;
        seen.add(s);
        const other=owners.get(s);
        if (!other || assign(other,seen)) {
          owners.set(s,entry);
          entry.string=s;
          return true;
        }
      }
      return false;
    }
    for (const entry of notes) assign(entry,new Set());
    for (const {note,pitch,string} of notes) {
      if (!string) {
        // Leave the pitch audible and visible on the standard staff.
        setPitch(note,pitch);
        missing++;
        continue;
      }
      note.string=string;
      note.fret=pitch-tuning[string-1];
      note.beat.noteStringLookup.set(string,note);
      busy[string-1]=start+Math.max(1,note.beat.playbackDuration);
    }
  }
  return missing;
}

// Always run on a fresh score, before creating any missing tablature.
export function transposeScore(score,semitones,maxFret,setups={}) {
  const warnings=new Map();
  if (!semitones && !Object.keys(setups).length) return warnings;
  for (const track of score.tracks) {
    let missing=0;
    const setup=setups[track.index];
    if(!semitones&&!setup)continue;
    for (const staff of track.staves) {
      if(staff.isPercussion&&!semitones)continue;
      const groups=new Map(),chords=new Set();
      for (const bar of staff.bars) {
        const key=shiftedKey(bar.keySignature,semitones);
        if (!staff.isPercussion) bar.keySignature=key;
        for (const voice of bar.voices) for (const beat of voice.beats) {
          const chord=beat.chord;
          if (chord && !chords.has(chord)) {
            chords.add(chord);
            chord.name=shiftedLabel(chord.name,semitones,key);
            chord.showDiagram=chord.showFingering=false;
          }
          if (parseLabel(beat.text,false)) beat.text=shiftedLabel(beat.text.trim(),semitones,key);
          if (staff.isPercussion) continue;
          beat.noteStringLookup.clear();
          beat.noteValueLookup.clear();
          for (const note of beat.notes) {
            if (note.isPercussion || (!note.isPiano && !note.isStringed)) continue;
            const pitch=note.calculateRealValue(false,false)+semitones;
            if (note.realValue+semitones<0 || note.realValue+semitones>127) {
              throw new RangeError('超出 MIDI 音域，请缩小变调幅度。');
            }
            note.accidentalMode=0;
            if (note.trillValue>=0) note.trillValue+=semitones;
            if (note.isStringed && note.harmonicType===1) {
              // A natural harmonic cannot simply be moved along the fretboard.
              const sounding=note.calculateRealValue(false,true)+semitones;
              note.harmonicType=0;
              setPitch(note,sounding);
              missing++;
            } else if (note.isStringed) {
              const start=beat.absolutePlaybackStart;
              if (!groups.has(start)) groups.set(start,[]);
              groups.get(start).push({note,pitch});
            } else setPitch(note,pitch);
          }
        }
      }
      // Read every original pitch before changing the open strings.
      const retuned=setup&&staff.tuning.join()!==setup.strings.join();
      if(setup&&groups.size){
        staff.capo=setup.capo;
        staff.stringTuning.tunings=setup.strings.slice();
        staff.stringTuning.name='Custom';
        staff.stringTuning.isStandard=false;
      }
      const limit=staff.tuning.length===6?maxFret:24;
      missing+=refret(staff,groups,Math.max(0,limit-staff.capo),retuned);
      if (!staff.isPercussion) for (const bar of staff.bars) for (const voice of bar.voices) {
        for (const beat of voice.beats) for (const n of beat.notes) beat.noteValueLookup.set(n.realValue,n);
      }
    }
    if (missing) warnings.set(track.index,missing);
  }
  return warnings;
}
