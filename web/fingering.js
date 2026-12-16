import {phrasePlan,positionCost,handShape} from './fret-hand.js';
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

// Bass lines often stay near third position, where repeated roots can
// be stopped with the left hand. Keep open strings available for shifts.
function registerCost(pick,isBass,stringCount){
  const {i,fret}=pick;
  if(isBass){
    if(!fret)return .87;
    return .085*Math.abs(fret-3)+.07*Math.max(0,fret-9)**2+.05*(stringCount-1-i);
  }
  return .058*fret+.08*Math.max(0,fret-12)**2;
}

// Standard-tuning shapes in low-to-high order. Each group starts on
// a particular string. Removing a common offset also matches barre forms.
const grips=[
  new Set(['022100','022000','020100','020000','022200','022400',
    '320003','320033','320001','02210','02200','0221','0220','022']),
  new Set(['32010','32000','32030','02220','02210','02020','02010',
    '02230','02200','0222','0221','022']),
  new Set(['0232','0231','0212','0233','0230','023'])
];
function familiar(slots,first,last){
  const forms=grips[slots.length-1-last];
  if(!forms)return false;
  let minimum=Infinity;
  for(let i=first;i<=last;i++){
    if(slots[i].note.isDead)return false;
    minimum=Math.min(minimum,slots[i].fret);
  }
  let shape='';
  for(let i=last;i>=first;i--)shape+=slots[i].fret-minimum;
  return forms.has(shape);
}

function gripCost(slots,shape,regular){
  const {first,last,count,gaps}=shape;
  const common=regular&&count>=3&&!gaps&&familiar(slots,first,last);
  return shape.cost+(count>=3?4.8:.3)*gaps-(common?2:0);
}

function stringCost(last,pick,isBass){
  if(!last)return 0;
  const cross=Math.abs(pick.i-last.i);
  const interval=Math.abs(pick.pitch-last.pitch);
  // A bass-to-chord leap should not drag the chord up the neck.
  if(last.start===pick.start){
    // An inverted string order or a skipped string makes a strum awkward.
    if(last.note.isDead||pick.note.isDead)return .1*cross;
    if(last.pitch>pick.pitch&&pick.i<last.i)return 4;
    return .12*cross+1.32*Math.max(0,cross-1);
  }
  if(interval>12)return .4*cross+.6*Math.max(0,cross-2);
  if(isBass){
    // A fifth on the next string and an octave two strings away both
    // fit under one hand. Penalize skips for smaller melodic intervals.
    if(interval===12&&cross===2)return 0;
    if(interval===7&&cross===1)return .05;
    return .55*cross+4*Math.max(0,cross-1)**2+(interval===0&&cross?3:0);
  }
  let cost=.38*cross+.18*Math.max(0,cross-1)**2;
  if(cross>1){
    const open=!last.fret||!pick.fret;
    cost+=(cross-1)*(open&&interval>=7 ? 1.2 : interval>9 ? 2.3 : 2.8);
  }
  if(!interval&&cross)cost+=2;
  return cost;
}

// Keep the returning note of a short A-B-A figure on its original string.
function alternationCost(state,pick){
  const back=state.path?.prev?.pick,last=state.last;
  if(!back||back.pitch!==pick.pitch||last.pitch===pick.pitch||
     back.start>=last.start||pick.start-back.start>960)return 0;
  if(back.i!==pick.i)return 2;
  return last.fret&&pick.fret ? .25*Math.abs(pick.fret-last.fret) : 0;
}

// Prefer covering the music to saving an awkward shift.
const compare=(a,b)=>a.melodyLost-b.melodyLost||a.lost-b.lost||a.cost-b.cost;
function plan(notes,tuning,capo,maxFret,melody,isBass,score) {
  const frames=phrasePlan(notes,tuning,capo,maxFret,score);
  const regular=!isBass&&tuning.length===6&&tuning.every((p,i)=>p-standard[i]===tuning[0]-standard[0]);
  let states=[{cost:0,lost:0,melodyLost:0,upper:null,slots:Array(tuning.length).fill(null),low:1,high:maxFret,
    last:null,fret:0,end:-Infinity,path:null}];
  for(const [id,note] of notes.entries()){
    const onTop=melody?.has(note);
    const accompaniment=melody&&!onTop;
    const start=note.beat.absolutePlaybackStart;
    const until=start+Math.max(1,note.beat.playbackDuration||1);
    const pitch=note.calculateRealValue(false,false)-capo;
    const chord=notes[id+1]?.beat.absolutePlaybackStart===start||notes[id-1]?.beat.absolutePlaybackStart===start;
    const closing=chord&&notes[id+1]?.beat.absolutePlaybackStart!==start;
    const frame=frames[id];
    const repeat=chord&&frame.repeat;
    // Use the score's inter-onset interval, independent of practice speed.
    const speed=frame.urgency;
    const candidates=[];
    if(note.harmonicType!==1)for(let i=0;i<tuning.length;i++){
      const fret=pitch-tuning[i];
      if(fret>=0&&fret<=maxFret)candidates.push({id,note,i,fret,start,until,pitch});
    }
    for(const pick of candidates)pick.cost=registerCost(pick,isBass,tuning.length);
    const best=new Map();
    function offer(key,next){
      const prev=best.get(key);
      if(!prev||compare(next,prev)<0)best.set(key,next);
    }
    for(const state of states){
      const {last}=state;
      const together=last?.start===start;
      const rest=start-state.end;
      const ease=together ? 1 : rest>=960&&frame.gap>=350 ? 0 : rest>=240 ? .72 : 1;
      // Reserve ties across the boundary even when several notes attack at once.
      const slots=state.slots.map(s=>{
        if(!s)return null;
        if(s.until>start||s.note===note.tieOrigin)return s;
        return s.note.tieDestination?.beat.absolutePlaybackStart>=start?s:null;
      });
      let heldLow=Infinity,heldHigh=0,held='';
      for(const s of slots)if(s){
        held+=s.i+':'+s.id+',';
        if(s.fret&&!s.note.isDead){heldLow=Math.min(heldLow,s.fret);heldHigh=Math.max(heldHigh,s.fret);}
      }
      let found=false;
      for(const pick of candidates){
        const {i,fret}=pick;
        if(note.isTieDestination){
          if(!note.tieOrigin||slots[i]?.note!==note.tieOrigin)continue;
        }else if(slots[i])continue;
        // Never suggest a distant bass position under a sustained melody.
        // Open strings require no fretting finger.
        const span=fret&&!note.isDead?Math.max(heldHigh,fret)-Math.min(heldLow,fret):0;
        if(span>(melody?3:5))continue;
        found=true;
        let low=ease?state.low:1,high=ease?state.high:maxFret;
        // Compare successive grips string by string, not the previous
        // chord's lowest note against the next chord's highest note.
        const previous=together?state.previous:state.slots;
        const repeating=chord&&previous?.[i]?.pitch===pitch&&previous[i].start===(together?state.previousStart:last?.start);
        let cost=state.cost+pick.cost;
        if(!chord||together)cost+=ease*stringCost(last,pick,isBass);
        if(!chord&&last&&!state.previous)cost+=speed*(isBass?4:3.2)*Math.max(0,Math.abs(last.i-i)-1);
        if(!isBass&&!chord)cost+=alternationCost(state,pick);
        // Compact root-fifth-octave grips keep a power chord on adjacent strings.
        if(together&&!note.isDead&&!last.note.isDead&&last.pitch-pitch===7&&last.i+1===i&&last.fret-fret===2)cost-=.6;
        if(chord&&heldHigh&&fret)cost+=.14*span;
        if(repeating)cost-=ease*(repeat?9:2);
        if(isBass&&!fret&&state.low>1)cost+=.65*ease;
        if(!fret&&state.low>4)cost+=ease*.95;
        if(fret&&!note.isDead){
          // Intersect the comfortable four-fret positions for this phrase.
          const min=Math.max(1,fret-3);
          if(fret<low||min>high){
            const shift=Math.max(low-fret,min-high);
            cost+=ease*(1.15+(together?0:speed*1.38))*(3*shift+.8*shift*shift);
            low=high=fret<low?fret:min;
          }else{
            low=Math.max(low,min);high=Math.min(high,fret);
          }
          cost+=27*Math.max(0,span-3)**2;
          if(chord&&span>2)cost+=.65*(span-2);
          if(onTop&&state.upper&&state.upper.start!==start&&start-state.upper.until<960){
            cost+=1.4*Math.max(0,Math.abs(fret-state.upper.fret)-3)**2;
          }
          if(state.fret&&!together&&!chord&&!heldHigh){
            const move=Math.abs(fret-state.fret);
            cost+=ease*((isBass ? .85 : .56)*move+.68*Math.max(0,move-2)**2+3.6*Math.max(0,move-3)**2);
          }
        }
        const nextSlots=slots.slice();
        nextSlots[i]=pick;
        // Assign fingers only once the whole grip is known. For single notes
        // remember the provisional finger in case the next note overlaps.
        let fingers=state.fingers;
        if(closing||!chord){
          if(chord||heldHigh){
            const hand=handShape(nextSlots,fingers,start,isBass,low,high);
            cost+=chord?gripCost(nextSlots,hand,regular):hand.cost;
            fingers=hand.fingers;
          }else{
            fingers=null;
            if(fret&&!note.isDead){
              fingers=Array(slots.length).fill(0);
              fingers[i]=Math.min(4,Math.max(1,fret-high+1));
            }
          }
          // Favor early preparation, particularly just before a quick run.
          cost+=ease*(.18*frame.prepare+.06*speed)*positionCost(frame,low,high);
        }
        const pressed=note.isDead?0:fret;
        let anchor=pressed||(ease?state.fret:0);
        const entry=together?state.entry:state.fret;
        if((closing||!chord&&heldHigh)&&(pressed||heldHigh)){
          const min=pressed?Math.min(pressed,heldLow):heldLow;
          anchor=(min+Math.max(pressed,heldHigh))/2;
          if(entry&&frame.gap<350){
            const move=Math.abs(anchor-entry);
            cost+=ease*(.85*move+1.15*Math.max(0,move-1.5)**2+6*Math.max(0,move-3.5)**2);
          }
        }
        if((!chord||closing)&&entry&&anchor){
          const jump=Math.max(0,Math.abs(anchor-entry)-2);
          cost+=speed*(isBass?4:3.5)*jump*jump;
        }
        const upper=onTop&&fret?pick:state.upper;
        offer(held+'|'+i+'/'+low+'/'+high+'/'+anchor+'/'+upper?.fret,{
          cost,lost:state.lost,melodyLost:state.melodyLost,upper,slots:nextSlots,low,high,last:pick,fret:anchor,
          entry,fingers,previous:chord?previous:null,previousStart:together?state.previousStart:state.last?.start,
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

function assignTrack(parts,tuning,capo,maxFret,isBass,score){
  const notes=parts.flatMap(p=>p.notes).sort((a,b)=>a.beat.absolutePlaybackStart-b.beat.absolutePlaybackStart ||
    Number(b.isTieDestination)-Number(a.isTieDestination)||b.realValue-a.realValue);
  const melody=parts.length>1?new Set(parts[0].notes):null;
  const result=plan(notes,tuning,capo,maxFret,melody,isBass,score);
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
  const skipped=assignTrack(parts,tuning,capo,Math.max(0,maxFret-capo),isBass,track.score);
  const hints = ['自动指法参考', options.strings?'自定义调弦':tuning === dropD ? 'Drop D' : '标准调弦', maxFret + ' 品内'];
  if (parts.length > 1) hints.push('上下谱表共用指板，优先上谱表');
  if (skipped) hints.push(skipped + ' 个音未能标注弦位，保留五线谱和播放');
  return hints.join(' · ');
}
