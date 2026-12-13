import {melodyAnalysis} from './melody.js';

const mean=values=>values.reduce((sum,v)=>sum+v,0)/Math.max(1,values.length);
const clamp=x=>Math.max(0,Math.min(1,x));

// Per-bar texture from the original arrangement, independent of the practice mix.
function describe(score,harmony,melody) {
  const tracks=score.tracks.map(track=>({track,lead:track===melody?.track,drums:track.isPercussion}));
  return score.masterBars.map((bar,i)=>{
    let lead=0,notes=0,high=0,pitched=0;
    const rhythm=Array(8).fill(0),density=[0,0,0,0],kit=new Set(),contour=[];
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
          if (isLead && top>=0 && attacks===1) {lead++;contour.push(top);}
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
    return {activity,kit,lead,rhythm,density,notes,root,contour,register:high/Math.max(1,pitched),
      meter:bar.timeSignatureNumerator+'/'+bar.timeSignatureDenominator};
  });
}

function ratio(a,b) {return Math.abs(a-b)/Math.max(1,a,b);}
function distance(a,b) {
  let changed=0,active=0;
  for (let i=0;i<a.activity.length;i++) {
    if (a.activity[i] || b.activity[i]) {
      active++;
      changed+=ratio(a.activity[i],b.activity[i]);
    }
  }
  const rhythm=mean(a.rhythm.map((x,i)=>ratio(x,b.rhythm[i])));
  const common=[...a.kit].filter(k=>b.kit.has(k)).length;
  const drums=1-common/Math.max(1,a.kit.size+b.kit.size-common);
  return .44*changed/Math.max(1,active)+.22*ratio(a.notes,b.notes)+.18*rhythm+
    (a.kit.size || b.kit.size ? .14*drums : 0)+
    (a.register && b.register ? .08*clamp(Math.abs(a.register-b.register)/9):0);
}

// Compare both sides of each bar line with the normal variation *within*
// each side. This reduces spurious sections from fills and passing chords.
function boundaries(bars) {
  const candidates=[];
  for (let i=3;i<=bars.length-3;i++) {
    const before=bars.slice(i-3,i),after=bars.slice(i,i+3);
    const contrast=mean(before.flatMap(a=>after.map(b=>distance(a,b))));
    const scatter=mean([before,after].flatMap(group=>[distance(group[0],group[1]),
      distance(group[0],group[2]),distance(group[1],group[2])]));
    const meter=before[2].meter!==after[0].meter && after[0].meter===after[1].meter;
    const score=contrast-.75*scatter+(meter ? .26 : 0)+(i%4===0 ? .025 : 0);
    if (score>.20) candidates.push({start:i,score});
  }
  // Non-maximum suppression with a three-measure radius.
  const selected=new Set([0]);
  for (const {start} of candidates.sort((a,b)=>b.score-a.score)) {
    if (![0,1,2,3].some(d=>selected.has(start-d) || selected.has(start+d))) selected.add(start);
  }
  return [...selected].sort((a,b)=>a-b);
}

// Compare the first phrase by relative chord roots and lead intervals so a
// transposed repeat can retain the same section family.
function related(a,b) {
  const n=Math.min(a.length,b.length,8);
  if (n<4) return false;
  const left=a.slice(0,n),right=b.slice(0,n);
  const diff=mean(left.map((bar,j)=>distance(bar,right[j])));
  if (diff>.16) return false;
  const roots=left.flatMap((bar,j)=>bar.root===null || right[j].root===null ? [] :
    [(bar.root-right[j].root+12)%12]);
  const match=roots.filter(x=>x===roots[0]).length/n;
  const motion=group=>group.flatMap(bar=>bar.contour.slice(1).map((pitch,j)=>pitch-bar.contour[j]));
  const x=motion(left),y=motion(right);
  const melodic=x.length>=6 && x.filter((v,i)=>v===y[i]).length/Math.max(x.length,y.length)>.7;
  return (match>=.75 && new Set(left.map(bar=>bar.root)).size>1) || melodic;
}

function nameSections(parts) {
  const groups=[];
  for (const part of parts) {
    const group=groups.find(g=>related(g[0].bars,part.bars));
    if (group) group.push(part);
    else groups.push([part]);
  }
  const energy=group=>mean(group.map(p=>p.energy));
  const repeated=groups.filter(g=>g.length>1).sort((a,b)=>energy(b)-energy(a));
  const middle=mean(parts.slice(1,-1).map(p=>p.energy));
  let next=0;
  for (const group of groups) {
    const first=group[0];
    let kind='';
    if (group.length>1 && repeated.length>=2 && energy(repeated[0])>energy(repeated[1])*1.18) {
      if (group===repeated[0]) kind='副歌';
      if (group===repeated[1]) kind='主歌';
    } else if (group.length>1 && first!==parts[0] && energy(group)>mean(parts.map(p=>p.energy))*1.22) {
      kind='副歌';
    }
    if (group.length===1) {
      if (first===parts[0] && first.energy<middle*.8) kind='前奏';
      else if (first===parts.at(-1) && first.energy<middle*.8) kind='尾奏';
      else if (first.lead>=7 && first.lead>mean(parts.map(p=>p.lead))*1.65) kind='独奏';
      else if (first!==parts[0] && first!==parts.at(-1) && !first.lead && parts.some(p=>p.lead>=3)) kind='间奏';
    }
    if (!kind) kind=next<26?String.fromCharCode(65+next++):'段落 '+(++next);
    group.forEach((part,i)=>{
      part.kind=kind;
      part.name=kind+(group.length>1?' '+(i+1):'');
    });
  }
}

// With strong repeated melodic phrases, a change in orchestration alone
// should not split a chorus. Retain texture segmentation for simpler scores.
function melodicSections(bars,melody) {
  if (!melody || bars[0]?.activity.length<2) return null;
  const energy=g=>mean(g.copies.map(c=>mean(bars.slice(c.start,c.start+g.length).map(b=>b.notes))));
  const candidates=melody.groups.filter(g=>g.length>=8 &&
    (g.copies.length>=3 || (g.length>=12 && melody.groups.length>=2)));
  const hook=candidates.sort((a,b)=>energy(b)*b.copies.length-energy(a)*a.copies.length)[0];
  if (!hook || hook.copies[0].start<4 || energy(hook)<mean(bars.map(b=>b.notes))*.95) return null;
  const n=bars.length;
  const blocks=melody.groups.flatMap(g=>g.copies.map(c=>({start:c.start,end:c.start+g.length,group:g})))
    .sort((a,b)=>a.start-b.start);
  const parts=[];
  const add=(start,kind)=>parts.push({start,kind,name:kind});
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
          const contrast=mean([0,1,2].map(k=>distance(bars[j-3+k],bars[j+k])));
          return pause>=12 && contrast>.16;
        });
        if (breaks.length*2>=group.copies.length) add(split,'预副歌');
      }
    } else add(start,'重复段');
    cursor=end;
  }
  gap(cursor,n);
  if (parts[0]?.start!==0) return null;
  const totals=new Map(),seen=new Map();
  for (const p of parts) totals.set(p.kind,(totals.get(p.kind)??0)+1);
  for (const p of parts) {
    const number=(seen.get(p.kind)??0)+1;
    seen.set(p.kind,number);
    if (totals.get(p.kind)>1) p.name+=' '+number;
  }
  return parts;
}

export function analyseSections(score,harmony,melody=melodyAnalysis(score,harmony)) {
  const length=score.masterBars.length;
  const written=score.masterBars.flatMap((bar,start)=>{
    const name=bar.section?.text?.trim() || bar.section?.marker?.trim();
    return name?[{start,name,kind:name.replace(/\s*\d+$/,'')}]:[];
  });
  const bars=describe(score,harmony,melody);
  let sections=written,source='谱面';
  if (written.length) {
    if (sections[0].start>0) sections.unshift({start:0,name:'开头',kind:'开头'});
  } else {
    const form=melodicSections(bars,melody);
    if (form) return {sections:form,source:'推测',density:bars.map(bar=>bar.density)};
    const starts=length>=12 ? boundaries(bars) : [0];
    const parts=starts.map((start,i)=>{
      const slice=bars.slice(start,starts[i+1]??length);
      return {start,bars:slice,energy:mean(slice.map(b=>b.notes)),lead:mean(slice.map(b=>b.lead))};
    });
    if (parts.length>1) {
      nameSections(parts);
      sections=parts.map(({start,name,kind})=>({start,name,kind}));
      source='推测';
    } else {
      sections=[{start:0,name:'全曲',kind:'全曲'}];
      source='未分段';
    }
  }
  return {sections,source,density:bars.map(bar=>bar.density)};
}
