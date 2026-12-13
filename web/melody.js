// Analyse unmodified notation only. Track names and MIDI programs are often
// placeholders (a wind instrument can double the sung melody).
function candidate(track,timeline) {
  let mono=0,attacks=0,moving=0,pitched=0,active=0,last;
  const pitches=new Set();
  const bars=timeline.map(({duration},i)=>{
    const events=new Map();
    for (const staff of track.staves) {
      if (staff.isPercussion) continue;
      for (const voice of staff.bars[i]?.voices??[]) for (const beat of voice.beats) {
        if (beat.graceType || beat.isRest) continue;
        const slot=Math.round(beat.displayStart*48/duration);
        for (const note of beat.notes) {
          if (note.isPercussion || note.isDead || note.isTieDestination || !Number.isInteger(note.realValue)) continue;
          const event=events.get(slot);
          if (event) {
            event.pitch=Math.max(note.realValue,event.pitch);
            event.single=false;
          } else events.set(slot,{slot,pitch:note.realValue,single:true});
        }
      }
    }
    const notes=[...events.values()].sort((a,b)=>a.slot-b.slot);
    if (notes.length) active++;
    for (const {pitch,single} of notes) {
      attacks++;
      mono+=Number(single);
      moving+=Number(last!==undefined && pitch!==last);
      pitched+=pitch;
      pitches.add(pitch);
      last=pitch;
    }
    return notes;
  });
  if (active<4 || pitches.size<4 || mono<attacks*.65 || moving<attacks*.24) return null;
  const register=Math.min(1,Math.max(0,(pitched/attacks-40)/20));
  const coverage=Math.min(1,active/(.6*bars.length));
  const fluency=Math.min(1,moving/(.65*attacks));
  const score=coverage*(.42*mono/attacks+.28*register+.30*fluency);
  return {track,bars,score};
}

// Seed alignments from rhythm and melodic intervals. Restrict common seeds
// to recent occurrences so a long ostinato doesn't create quadratic work.
function alignments(bars) {
  const history=new Map(),votes=new Map();
  for (const [i,notes] of bars.entries()) {
    if (notes.length<2) continue;
    const key=notes.map(n=>n.slot+':'+(n.pitch-notes[0].pitch)).join(',');
    const matches=history.get(key)??[];
    for (const prev of matches) {
      const gap=i-prev;
      if (gap<6) continue;
      const shift=notes[0].pitch-bars[prev][0].pitch;
      const id=gap+':'+shift;
      const entry=votes.get(id)??{gap,shift,count:0};
      entry.count++;
      votes.set(id,entry);
    }
    matches.push(i);
    if (matches.length>24) matches.shift();
    history.set(key,matches);
  }
  return [...votes.values()].filter(v=>v.count>=3).sort((a,b)=>b.count-a.count).slice(0,64);
}

function matches(a,b,shift) {
  let same=0,j=0;
  for (const note of a) {
    while (j<b.length && b[j].slot<note.slot) j++;
    if (b[j]?.slot===note.slot && b[j].pitch===note.pitch+shift) same++;
  }
  return same;
}

function repeatedPhrases(bars) {
  const pairs=[];
  for (const {gap,shift} of alignments(bars)) {
    let first=-1,last=-1;
    function finish() {
      if (first<0) return;
      // Exclude a shared late pickup before a complete phrase.
      if ((last-first+1)%4===1 && bars[first][0].slot>=24) first++;
      const length=last-first+1;
      if (length>=6 && length<=gap) {
        let hits=0,total=0;
        const tones=new Set();
        for (let i=first;i<=last;i++) {
          hits+=matches(bars[i],bars[i+gap],shift);
          total+=Math.max(bars[i].length,bars[i+gap].length);
          for (const note of bars[i]) tones.add(note.pitch);
        }
        if (hits>=14 && hits>=.72*total && tones.size>=4) {
          pairs.push({start:first,other:first+gap,length,shift,similarity:hits/total});
        }
      }
      first=last=-1;
    }
    for (let i=0;i+gap<bars.length;i++) {
      const a=bars[i],b=bars[i+gap];
      const same=matches(a,b,shift);
      if (!same || same<.5*Math.max(a.length,b.length)) continue;
      if (i-last>2) finish();
      if (first<0) first=i;
      last=i;
    }
    finish();
  }
  // Merge pairwise alignments into families. A shorter motif nested inside
  // an already matched phrase is not a new structural boundary.
  const groups=[],occupied=new Uint8Array(bars.length);
  for (const pair of pairs.sort((a,b)=>b.length-a.length || b.similarity-a.similarity)) {
    const {start,other,length,shift}=pair;
    const group=groups.find(g=>g.length===length && g.copies.some(c=>c.start===start || c.start===other));
    const known=group?.copies.find(c=>c.start===start || c.start===other);
    const base=known ? known.shift-(known.start===start?0:shift) : 0;
    const extra=[{start,shift:base},{start:other,shift:base+shift}].filter(c=>!group?.copies.some(o=>o.start===c.start));
    if (!extra.length || extra.some(c=>occupied.subarray(c.start,c.start+length).includes(1))) continue;
    for (const c of extra) occupied.fill(1,c.start,c.start+length);
    if (group) group.copies.push(...extra);
    else groups.push({length,copies:extra});
  }
  for (const g of groups) g.copies.sort((a,b)=>a.start-b.start);
  return groups;
}

export function melodyAnalysis(score,harmony) {
  const candidates=score.tracks.filter(t=>!t.isPercussion).map(t=>candidate(t,harmony.timeline))
    .filter(c=>c && c.score>=.64).sort((a,b)=>b.score-a.score);
  if (!candidates.length) return null;
  // Repeated phrases help choose between two plausible monophonic lines.
  let best;
  for (const c of candidates.slice(0,3)) {
    const groups=c.bars.length>=12?repeatedPhrases(c.bars):[];
    const score=c.score+.28*groups.reduce((n,g)=>n+g.length*g.copies.length,0)/c.bars.length;
    if (!best || score>best.score) best={track:c.track,groups,bars:c.bars,score};
  }
  return best;
}
