import {melodyAnalysis} from './melody.js';
import {arrangementCues,textureDistance} from './section-cues.js';
import {predict,kinds} from './section-model.js';
import priors from './section-priors.js';

const mean=values=>values.reduce((sum,v)=>sum+v,0)/Math.max(1,values.length);

// Per-bar texture from the original arrangement, independent of the practice mix.
function describe(score,harmony,melody) {
  const cues=arrangementCues(score);
  const tracks=score.tracks.map(track=>({track,lead:track===melody?.track,drums:track.isPercussion}));
  return score.masterBars.map((bar,i)=>{
    let lead=0,notes=0,high=0,pitched=0;
    const rhythm=Array(8).fill(0),density=[0,0,0,0],kit=new Set();
    const activity=tracks.map(({track,lead:isLead,drums})=>{
      let count=0;
      for (const staff of track.staves) for (const voice of staff.bars[i]?.voices??[]) {
        for (const beat of voice.beats) {
          if (beat.isRest || beat.graceType) continue;
          let attacks=0,top=-1;
          for (const note of beat.notes) {
            if (note.isTieDestination) continue;
            attacks++;
            if (drums || staff.isPercussion) kit.add(note.percussionArticulation);
            else if (!note.isDead) top=Math.max(top,note.realValue);
          }
          if (!attacks) continue;
          if (top>=0) {high+=top;pitched++;}
          if (isLead && top>=0 && attacks===1) lead++;
          count++;
          notes+=attacks;
          const slot=Math.max(0,Math.min(7,Math.floor(8*beat.displayStart/harmony.timeline[i].duration)));
          rhythm[slot]++;
          density[slot>>1]+=attacks;
        }
      }
      return count;
    });
    const chord=harmony.timeline[i].spans[0]?.name.match(/^([A-G])([#b]?)/);
    const root=chord?({C:0,D:2,E:4,F:5,G:7,A:9,B:11}[chord[1]]+(chord[2]==='#'?1:chord[2]?-1:0)+12)%12:null;
    return {...cues[i],activity,kit,lead,rhythm,density,notes,root,register:high/Math.max(1,pitched),
      meter:bar.timeSignatureNumerator+'/'+bar.timeSignatureDenominator};
  });
}

const aliases=new Map([['intro','前奏'],['verse','主歌'],['prechorus','预副歌'],['chorus','副歌'],
    ['bridge','桥段'],['interlude','间奏'],['solo','独奏'],['outro','尾奏'],['refrain','副歌'],
    ['サビ','副歌'],['aメロ','主歌'],['bメロ','预副歌']]);
function knownKind(name){
  const tag=name.trim().toLowerCase().replace(/[\s-]+/g,'').replace(/\d+$/,'');
  return kinds.includes(tag)?tag:aliases.get(tag);
}

// Viterbi over section names. A brief build into a chorus is more likely
// to be a pre-chorus than another verse. Anchors keep their exact spelling.
function nameParts(parts,probs){
  // Reuse a previously marked transition when its neighbours and length
  // agree (e.g. a second verse missing the build into its chorus).
  const patterns=[];
  const tags=parts.map(p=>p.name&&knownKind(p.name));
  for(let i=1;i<parts.length-1;i++){
    if(tags[i-1]&&tags[i]&&tags[i+1])patterns.push({from:tags[i-1],to:tags[i+1],kind:tags[i],
      length:parts[i+1].start-parts[i].start});
  }
  const back=[];
  let prev;
  for(const [i,part] of parts.entries()){
    const length=(parts[i+1]?.start??probs.length)-part.start;
    const bin=length<=5?0:length<=10?1:length<=17?2:3;
    const transition=part.inferred&&patterns.find(p=>p.from===tags[i-1]&&p.to===tags[i+1]&&
      Math.abs(p.length-length)<=2);
    const anchor=tags[i]||transition?.kind;
    const pointers=[];
    const scores=kinds.map((kind,k)=>{
      const evidence=Math.log(probs[part.start].scores[k]+1e-8)+.6*priors.duration[k][bin];
      const local=anchor?(kind===anchor?0:-Infinity):evidence;
      if(!prev)return local;
      const costs=prev.map((v,j)=>v+.52*priors.transition[j][k]);
      const best=Math.max(...costs);
      pointers.push(costs.indexOf(best));
      return local+best;
    });
    back.push(pointers);
    prev=scores;
  }
  let choice=prev.indexOf(Math.max(...prev));
  for(let i=parts.length-1;i>=0;i--){
    if(!parts[i].name){
      const p=parts[i],support=probs[p.start].scores[choice];
      const uncertain=p.weak||support<.11||choice===0&&i>0||choice===7&&p.start<probs.length*.5;
      p.kind=uncertain&&!p.inferred?'段落':kinds[choice];
      if(p.weak)delete p.weak;
    }
    choice=back[i][choice];
  }
}

function numberParts(parts){
  const totals=new Map(),seen=new Map();
  const key=p=>p.name?knownKind(p.name)??p.kind:p.kind;
  for(const p of parts)totals.set(key(p),(totals.get(key(p))??0)+1);
  for(const p of parts){
    const kind=key(p),count=(seen.get(kind)??0)+1;
    seen.set(kind,count);
    if(!p.name)p.name=kind+(totals.get(kind)>1||kind==='段落'?' '+count:'');
  }
}

// With strong repeated melodic phrases, a change in orchestration alone
// should not split a chorus. Retain texture segmentation for simpler scores.
function melodicSections(bars,melody) {
  if (!melody || bars[0]?.activity.length<2) return null;
  const energy=g=>mean(g.copies.map(c=>mean(bars.slice(c.start,c.start+g.length).map(b=>b.notes))));
  const candidates=melody.groups.filter(g=>g.length>=8 && g.copies.length>=3 &&
    g.length*g.copies.length>=bars.length*.35);
  const hook=candidates.sort((a,b)=>energy(b)*b.copies.length-energy(a)*a.copies.length)[0];
  if (!hook || hook.copies[0].start<4 || energy(hook)<mean(bars.map(b=>b.notes))*.95) return null;
  const n=bars.length;
  const blocks=melody.groups.flatMap(g=>g.copies.map(c=>({start:c.start,end:c.start+g.length,group:g})))
    .sort((a,b)=>a.start-b.start);
  const parts=[];
  const add=(start,kind)=>parts.push({start,kind});
  const voice=melody.bars;
  function gap(start,end) {
    if (end-start<4) return;
    if (!start) {
      const entry=voice.slice(0,end).findIndex(notes=>notes.length);
      if (entry>=4 || entry<0) add(0,'前奏');
      if (entry>=0) add(entry>=4?entry:0,'主歌');
      return;
    }
    let left=start,right=end;
    while (left<end && !voice[left].length) left++;
    while (right>left && !voice[right-1].length) right--;
    if (left-start>=4) add(start,left===n?'尾奏':'间奏');
    else left=start;
    if (end-right<4) right=end;
    if (right-left>=4) {
      const after=parts.at(-1)?.kind;
      const kind=end===n && after==='副歌' ? '副歌延伸' :
        end===n ? '尾奏' : parts.some(p=>p.kind==='副歌') ? '桥段' : '过渡';
      add(left,kind);
    }
    if (end-right>=4) add(right,end===n?'尾奏':'间奏');
  }
  let cursor=0;
  for (const {start,end,group} of blocks) {
    if (start>cursor) gap(cursor,start);
    if (group===hook) add(start,'副歌');
    else if (hook.copies.some(c=>c.start>=end && c.start-end<4)) {
      add(start,'主歌');
      // Look near the middle for a phrase break and a change in arrangement.
      // Count phrases from the downbeat after a late pickup.
      const pickup=voice[start][0]?.slot>=24?1:0;
      const split=start+pickup+4*Math.round(group.length/8);
      if (group.length>=14 && end-split>=4) {
        const breaks=group.copies.filter(c=>{
          const j=c.start+split-start;
          const pause=48-(voice[j-1].at(-1)?.slot??0)+(voice[j][0]?.slot??48);
          const contrast=mean([0,1,2].map(k=>textureDistance(bars[j-3+k],bars[j+k])));
          return pause>=12 && contrast>.16;
        });
        if (breaks.length*2>=group.copies.length) add(split,'预副歌');
      }
    } else add(start,'重复段');
    cursor=end;
  }
  gap(cursor,n);
  if (parts[0]?.start!==0) return null;
  return parts;
}

function select(bars,probs,written){
  const n=bars.length,partial=written.length>0;
  const taken=new Uint8Array(n);
  const parts=written.map(s=>({...s}));
  if(!parts.length||parts[0].start>0)parts.unshift(partial?{start:0,kind:'开头',name:'开头'}:{start:0});
  // Exclude nearby alternatives without an O(n²) scan on long scores.
  const radius=partial?4:3;
  const occupy=i=>taken.fill(1,Math.max(0,i-radius+1),i+radius);
  for(const part of parts)occupy(part.start);
  // Respect written choices: fill only confident omissions. Regular four-bar
  // phrases on both sides provide corroboration, not an automatic cut.
  const candidates=[];
  let next=1;
  for(let i=radius;i<=n-(partial?4:2);i++){
    if(taken[i])continue;
    while(parts[next]?.start<=i)next++;
    const left=i-parts[next-1].start,right=(parts[next]?.start??n)-i;
    let threshold=.31;
    if(partial){
      if(left+right<12)continue;
      threshold=written.length<=2 ? .65 : left%4===0&&right%4===0 ? .76 : .84;
    }else if(n-i>=4&&n-i<=8&&probs[i].scores.at(-1)>.9&&bars[i].notes<bars[i-1].notes*.6){
      threshold=.12;
    }
    if(probs[i].p>=threshold)candidates.push(i);
  }
  for(const i of candidates.sort((a,b)=>probs[b].p-probs[a].p)){
    if(taken[i])continue;
    parts.push(partial?{start:i,inferred:true}:{start:i});
    occupy(i);
  }
  // A solo part may be silent for whole phrases and lacks the other
  // instruments' downbeats. Recover local peaks only inside long gaps.
  parts.sort((a,b)=>a.start-b.start);
  if(!partial&&bars[0].activity.length===1){
    const extra=[];
    for(const [j,part] of parts.entries()){
      const end=parts[j+1]?.start??n;
      if(end-part.start<32)continue;
      for(let i=part.start+5;i<=end-5;i++){
        const p=probs[i].p;
        if(p>=.14&&!probs.slice(i-4,i+5).some((b,k)=>b.p>p||k<4&&b.p===p))extra.push({start:i,weak:true});
      }
    }
    if(extra.length)return parts.concat(extra).sort((a,b)=>a.start-b.start);
  }
  return parts;
}

export function segment(bars,melody,written=[]){
  const n=bars.length;
  const original=()=>{
    if(!written.length)return {sections:[{start:0,kind:'全曲',name:'全曲'}],source:'未分段'};
    const sections=written.slice();
    if(sections[0].start>0)sections.unshift({start:0,kind:'开头',name:'开头'});
    return {sections,source:'谱面'};
  };
  // Keep arbitrary rehearsal letters and personal notes intact. Only extend
  // recognizable song-form markings, never a custom or reviewed timeline.
  if(n<12||!bars.some(b=>b.notes))return original();
  if(written.length&&!written.some(s=>knownKind(s.name)))return original();
  const hooks=!written.length&&melodicSections(bars,melody);
  const probs=hooks?null:predict(bars,melody);
  const parts=hooks||select(bars,probs,written);
  if(parts.length<2||written.length&&!parts.some(p=>p.inferred))return original();
  if(!hooks)nameParts(parts,probs);
  numberParts(parts);
  return {sections:parts,source:written.length?'谱面 + 推测':'推测'};
}

export function analyseSections(score,harmony,melody=melodyAnalysis(score,harmony),official=null) {
  if(official)return {sections:official,source:'官方精校',density:describe(score,harmony,melody).map(bar=>bar.density)};
  const written=score.masterBars.flatMap((bar,start)=>{
    const name=bar.section?.text?.trim() || bar.section?.marker?.trim();
    return name?[{start,name,kind:name.replace(/\s*\d+$/,'')}]:[];
  });
  const bars=describe(score,harmony,melody);
  return {...segment(bars,melody,written),density:bars.map(bar=>bar.density)};
}
