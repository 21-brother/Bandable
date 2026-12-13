// A 32nd note is 120 alphaTab ticks. Store pitch classes and note letters as
// separate sets in each bitmask (C..B, then C..B chromatic).
const naturals=[0,2,4,5,7,9,11];
const forced=[0,0,0,1,2,-1,-2];

function letter(pc,mode,key) {
  if (mode>=2) {
    const explicit=naturals.indexOf((pc-forced[mode]+12)%12);
    if (explicit>=0) return explicit;
  }
  // Guitar tabs often provide only pitch. Prefer spellings close to the
  // initial key estimate, including the raised seventh of a minor scale.
  const center=key.fifths+2;
  let fifth=pc*7;
  while (fifth>center+6) fifth-=12;
  while (fifth<center-5) fifth+=12;
  return (fifth*4%7+7)%7;
}

export function keyFeatures(score,sections) {
  const bars=[0];
  for (const bar of score.masterBars) {
    const end=bars.at(-1)+Math.max(1,Math.round(bar.calculateDuration()/120));
    if (!Number.isFinite(end) || end>131072) return null;
    bars.push(end);
  }
  const count=bars.at(-1);
  const chroma=new Int32Array(count),bass=new Int32Array(count);
  const low=new Int16Array(count).fill(32767), attacks=new Uint8Array(count);
  const staves=score.tracks.flatMap(t=>t.staves.filter(s=>!s.isPercussion));
  let section=0,active=0;
  for (let i=0;i<bars.length-1;i++) {
    if (sections[section+1]?.start===i) section++;
    for (const staff of staves) for (const voice of staff.bars[i]?.voices ?? []) {
      for (const beat of voice.beats) {
        if (beat.graceType || beat.isRest) continue;
        const start=bars[i]+Math.max(0,Math.round(beat.displayStart/120));
        const end=Math.min(bars[i+1],Math.max(start+1,
          bars[i]+Math.round((beat.displayStart+beat.displayDuration)/120)));
        if (!(start<end)) continue;
        for (const note of beat.notes) {
          const pitch=note.realValue;
          if (note.isPercussion || note.isDead || !Number.isInteger(pitch) || pitch<0) continue;
          const pc=pitch%12;
          const mask=(1<<letter(pc,note.accidentalMode,sections[section]))|(1<<(7+pc));
          if (!note.isTieDestination) attacks[start]=1;
          for (let t=start;t<end;t++) {
            if (!chroma[t]) active++;
            chroma[t]|=mask;
            if (pitch<low[t]) {low[t]=pitch; bass[t]=mask;}
          }
        }
      }
    }
  }
  return active ? {bars,chroma,bass,attacks} : null;
}
