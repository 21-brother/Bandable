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
  return notes;
}

// Search several fingerings together instead of picking a string for each
// note in isolation. A state tracks sounding strings and the range of index
// finger positions which still fit the preceding notes without shifting.
const beamWidth=24;

function stringCost(last,pick){
  if(!last)return 0;
  const cross=Math.abs(pick.i-last.i);
  const interval=Math.abs(pick.pitch-last.pitch);
  // A bass-to-chord leap should not drag the chord up the neck.
  if(last.start===pick.start||interval>12)return .08*cross;
  let cost=.38*cross+.18*Math.max(0,cross-1)**2;
  if(cross>1&&interval<=5)cost+=(cross-1)*1.4;
  if(!interval&&cross)cost+=2;
  return cost;
}

// Prefer covering the music to saving an awkward shift.
const compare=(a,b)=>a.melodyLost-b.melodyLost||a.lost-b.lost||a.cost-b.cost;
function plan(notes,tuning,capo,maxFret,melody) {
  let states=[{cost:0,lost:0,melodyLost:0,upper:null,slots:Array(tuning.length).fill(null),low:1,high:maxFret,
    last:null,fret:0,end:-Infinity,path:null}];
  for(const [id,note] of notes.entries()){
    const onTop=melody?.has(note);
    const accompaniment=melody&&!onTop;
    const start=note.beat.absolutePlaybackStart;
    const until=start+Math.max(1,note.beat.playbackDuration);
    const pitch=note.calculateRealValue(false,false)-capo;
    const candidates=[];
    if(note.harmonicType!==1)for(let i=0;i<tuning.length;i++){
      const fret=pitch-tuning[i];
      if(fret>=0&&fret<=maxFret)candidates.push({id,note,i,fret,start,until,pitch});
    }
    const best=new Map();
    function offer(key,next){
      const prev=best.get(key);
      if(!prev||compare(next,prev)<0)best.set(key,next);
    }
    for(const state of states){
      const {last}=state;
      const together=last?.start===start;
      const rest=start-state.end;
      const ease=rest>=960 ? 0 : rest>=240 ? .72 : 1;
      // Reserve ties across the boundary even when several notes attack at once.
      const slots=state.slots.map(s=>{
        if(!s)return null;
        if(s.until>start||s.note===note.tieOrigin)return s;
        return s.note.tieDestination?.beat.absolutePlaybackStart>=start?s:null;
      });
      let heldLow=Infinity,heldHigh=0,held='';
      for(const s of slots)if(s){
        held+=s.i+':'+s.id+',';
        if(s.fret){heldLow=Math.min(heldLow,s.fret);heldHigh=Math.max(heldHigh,s.fret);}
      }
      let found=false;
      for(const pick of candidates){
        const {i,fret}=pick;
        if(note.isTieDestination){
          if(!note.tieOrigin||slots[i]?.note!==note.tieOrigin)continue;
        }else if(slots[i])continue;
        // Never suggest a distant bass position under a sustained melody.
        // Open strings require no fretting finger.
        const span=fret?Math.max(heldHigh,fret)-Math.min(heldLow,fret):0;
        if(span>(melody?3:5))continue;
        found=true;
        let low=ease?state.low:1,high=ease?state.high:maxFret;
        // A four-fret box allows any finger to reach the new note. Moving
        // that box costs more than changing to a neighbouring string.
        let cost=state.cost+.06*fret+.08*Math.max(0,fret-12)**2+ease*stringCost(last,pick);
        if(!fret&&state.low>4)cost+=ease*1.2;
        if(fret){
          const min=Math.max(1,fret-3);
          if(fret<low||min>high){
            const shift=Math.max(low-fret,min-high);
            cost+=ease*(1.3*shift+.36*shift*shift);
            low=high=fret<low?fret:min;
          }else{
            low=Math.max(low,min);high=Math.min(high,fret);
          }
          cost+=4*Math.max(0,span-3)**2;
          if(onTop&&state.upper&&state.upper.start!==start&&start-state.upper.until<960){
            cost+=1.4*Math.max(0,Math.abs(fret-state.upper.fret)-3)**2;
          }
          if(state.fret&&!together){
            const move=Math.abs(fret-state.fret);
            cost+=ease*(.22*move+.36*Math.max(0,move-2)**2+.78*Math.max(0,move-3)**2);
          }
        }
        const nextSlots=slots.slice();
        nextSlots[i]=pick;
        const anchor=fret||(ease?state.fret:0);
        const upper=onTop&&fret?pick:state.upper;
        offer(held+'|'+i+'/'+low+'/'+high+'/'+anchor+'/'+upper?.fret,{
          cost,lost:state.lost,melodyLost:state.melodyLost,upper,slots:nextSlots,low,high,last:pick,fret:anchor,
          end:Math.max(state.end,until),path:{pick,prev:state.path}
        });
      }
      // A bass note may be playable now but block the next melody note.
      // Keep the alternative without it. Unassigned notes stay audible.
      if(!found||accompaniment)offer(held+'|skip/'+last?.i+'/'+state.low+'/'+state.high+'/'+state.fret+'/'+state.upper?.fret,
        {...state,slots,lost:state.lost+1,melodyLost:state.melodyLost+(onTop?1:0)});
    }
    states=[...best.values()].sort(compare).slice(0,beamWidth);
  }
  return states[0];
}

function enableTab(staff,tuning){
  staff.stringTuning.tunings=tuning.slice();
  staff.stringTuning.name=tuning===dropD?'Drop D':tuning===standard||tuning===bass?'Standard':'Custom';
  staff.stringTuning.isStandard=tuning===standard||tuning===bass;
  staff.showTablature=true;
}

function assignTrack(parts,tuning,capo,maxFret){
  const notes=parts.flatMap(p=>p.notes).sort((a,b)=>a.beat.absolutePlaybackStart-b.beat.absolutePlaybackStart ||
    Number(b.isTieDestination)-Number(a.isTieDestination)||b.realValue-a.realValue);
  const melody=parts.length>1?new Set(parts[0].notes):null;
  const result=plan(notes,tuning,capo,maxFret,melody);
  const assigned=new Set();
  for(let path=result.path;path;path=path.prev){
    const {note,i,fret}=path.pick;
    assigned.add(note);
    const lookup=note.beat.noteStringLookup;
    if(lookup.get(note.string)===note)lookup.delete(note.string);
    note.string=tuning.length-i;
    note.fret=fret;
    lookup.set(note.string,note);
  }
  for(const {staff,notes} of parts){
    if(notes.some(n=>assigned.has(n)))enableTab(staff,tuning);
  }
  return result.lost;
}

// One track has one physical fretboard, even when piano hands are written separately.
export function generateTab(track, options = defaults, isBass = false) {
  const parts = track.staves.filter(staff => !staff.isPercussion)
    .map(staff => ({staff, notes:pitchedNotes(staff)})).filter(part => part.notes.length);
  const lower = options.tuning === 'dropD' || (options.tuning === 'auto' && parts.some(({notes,staff}) => notes.some(note => {
    const pitch = note.calculateRealValue(false, false) - staff.capo;
    return pitch === 38 || pitch === 39;
  })));
  const tuning = options.strings || (isBass ? bass : lower ? dropD : standard);
  const maxFret = isBass ? 24 : options.maxFret??defaults.maxFret;
  const capo=options.strings?(options.capo??0):(parts[0]?.staff.capo??0);
  for(const {staff} of parts)staff.capo=capo;
  const skipped=assignTrack(parts,tuning,capo,Math.max(0,maxFret-capo));
  const hints = ['自动指法参考', options.strings?'自定义调弦':tuning === dropD ? 'Drop D' : '标准调弦', maxFret + ' 品内'];
  if (parts.length > 1) hints.push('上下谱表共用指板，优先上谱表');
  if (skipped) hints.push(skipped + ' 个音未能标注弦位，保留五线谱和播放');
  return hints.join(' · ');
}
