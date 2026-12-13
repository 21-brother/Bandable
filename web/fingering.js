// alphaTab stores tunings high to low, but numbers strings from the bass up.
const standard = [64, 59, 55, 50, 45, 40];
const dropD = [64, 59, 55, 50, 45, 38];
const bass = [43, 38, 33, 28];
export const defaults = {tuning:'standard', maxFret:22};

function pitchedNotes(staff) {
  const notes = [];
  for (const bar of staff.bars) {
    for (const voice of bar.voices) {
      for (const beat of voice.beats) {
        for (const note of beat.notes) {
          if (note.isPiano && !note.isPercussion) notes.push(note);
        }
      }
    }
  }
  return notes.sort((a,b) => a.beat.absolutePlaybackStart - b.beat.absolutePlaybackStart ||
    Number(b.isTieDestination) - Number(a.isTieDestination) || b.realValue - a.realValue);
}

function assignStaff(staff, notes, tuning, maxFret) {
  const busyUntil = Array(tuning.length).fill(-Infinity);
  let count = 0;
  for (const note of notes) {
    // Adding a string to a natural harmonic would change its sounding pitch.
    if (note.harmonicType === 1) continue;
    const start = note.beat.absolutePlaybackStart;
    const pitch = note.calculateRealValue(false, false) - staff.capo;
    // Prefer the lowest available fret. A tied note must stay on its string.
    const index = tuning.findIndex((open,i) =>
      pitch >= open && pitch <= open + maxFret && busyUntil[i] <= start &&
      (!note.isTieDestination || note.tieOrigin?.string === tuning.length-i));
    if (index < 0) continue;
    if (!count) {
      staff.stringTuning.tunings = tuning.slice();
      staff.stringTuning.name = tuning === dropD ? 'Drop D' : 'Standard';
      staff.stringTuning.isStandard = tuning !== dropD;
      staff.showTablature = true;
    }
    if (note.beat.noteStringLookup.get(note.string) === note) note.beat.noteStringLookup.delete(note.string);
    note.string = tuning.length-index;
    note.fret = pitch - tuning[index];
    note.beat.noteStringLookup.set(note.string, note);
    busyUntil[index] = start + Math.max(1, note.beat.playbackDuration);
    count++;
  }
  return count;
}

// Only used on tracks without native TAB. Keep each piano staff independent.
export function generateTab(track, options = defaults, isBass = false) {
  const parts = track.staves.filter(staff => !staff.isPercussion)
    .map(staff => ({staff, notes:pitchedNotes(staff)})).filter(part => part.notes.length);
  const lower = options.tuning === 'dropD' || (options.tuning === 'auto' && parts.some(({notes,staff}) => notes.some(note => {
    const pitch = note.calculateRealValue(false, false) - staff.capo;
    return pitch === 38 || pitch === 39;
  })));
  const tuning = isBass ? bass : lower ? dropD : standard;
  const maxFret = isBass ? 24 : options.maxFret;
  let skipped = 0;
  for (const {staff,notes} of parts) {
    skipped += notes.length - assignStaff(staff, notes, tuning, maxFret);
  }
  const hints = ['自动指法参考', tuning === dropD ? 'Drop D' : '标准调弦', maxFret + ' 品内'];
  if (parts.length > 1) hints.push('各谱表独立');
  if (skipped) hints.push(skipped + ' 个音未能标注弦位');
  return hints.join(' · ');
}
