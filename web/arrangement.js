export const grades = ['简单','标准','复杂'];
export function role(track) {
  const program = track.playbackInfo.program;
  if (track.isPercussion) return '鼓';
  if (/贝斯|貝斯|ベース|\bbass\b/i.test(track.name) || (program >= 32 && program <= 39)) return '贝斯';
  if (/节奏|和弦|伴奏|rhythm|chord/i.test(track.name)) return '和弦';
  if (/主音|独奏|lead|solo/i.test(track.name)) return '主音';
  if (program >= 24 && program <= 31) return '吉他';
  return program < 8 ? '键盘' : '其他';
}

function canMerge(beat) {
  return !beat.isRest && !beat.dots && !beat.hasTuplet && !beat.graceType &&
    !beat.isTremolo && !beat.isLetRing && !beat.whammyBarPoints &&
    beat.notes.every(n => !n.isTieOrigin && !n.isTieDestination && !n.hasBend &&
      !n.slideTarget && !n.slideOrigin && !n.hammerPullOrigin && !n.hammerPullDestination &&
      !n.slurOrigin && !n.slurDestination);
}

// Pair adjacent, aligned attacks into one longer note. Never shorten a measure
// or move events across rests, tempo changes, lyrics or chord boundaries.
function thinVoice(voice, limit, kind, level) {
  const stack = [];
  for (const beat of voice.beats) {
    stack.push(beat);
    while (stack.length > 1) {
      const right = stack.at(-1), left = stack.at(-2);
      if (left.duration <= limit || left.duration !== right.duration ||
          left.displayStart % (2 * left.displayDuration) !== 0 ||
          right.text || right.chordId || right.lyrics?.length || right.automations.length ||
          !canMerge(left) || !canMerge(right)) break;
      left.duration /= 2;
      left.displayDuration += right.displayDuration;
      stack.pop();
    }
  }
  voice.beats = stack;
  for (const beat of stack) {
    if (beat.notes.length < 2 || !canMerge(beat)) continue;
    if (kind === '鼓') {
      // Keep the backbeat, drop extra cymbal hits or off-beat kick doubles.
      const accent = beat.notes.find(n => [35,36,38,40].includes(n.realValue));
      const hat = beat.notes.find(n => [42,44,46].includes(n.realValue));
      if (!level && accent) {
        for (const n of [...beat.notes]) if (n !== accent) beat.removeNote(n);
      } else if (hat && accent && beat.displayStart % 960) beat.removeNote(accent);
    } else if (!level && beat.notes.length > 3) {
      const ordered = [...beat.notes].sort((a,b)=>b.realValue-a.realValue);
      for (const n of ordered.slice(3)) beat.removeNote(n);
    }
    beat.notes.forEach((note,index)=>{ note.index = index; });
  }
}

export function arrange(score, levels, settings) {
  score.tracks.forEach((track,i) => {
    const level = levels[i];
    if (level === 2) return;
    const kind = role(track);
    const voices = track.staves.flatMap(staff => staff.bars.flatMap(bar => bar.voices));
    let fastest = 1;
    for (const v of voices) for (const beat of v.beats) {
      if (canMerge(beat)) fastest = Math.max(fastest,beat.duration);
    }
    const grid = Math.min(16,fastest) / (level ? 2 : 4);
    const limit = Math.max(kind === '鼓' ? (level ? 8 : 4) : 1, grid);
    for (const voice of voices) thinVoice(voice, limit, kind, level);
    track.finish(settings, new Map());
  });
}
