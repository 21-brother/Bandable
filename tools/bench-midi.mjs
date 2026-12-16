// Compare algorithms against independent references, never against their own output.
// Run from the repository root. Additional positional arguments are GP directories.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import * as alpha from '@coderline/alphatab';
import {loadOriginal} from '../gtp.mjs';
import {generateTab} from '../web/fingering.js';
import {scoreClock} from '../web/fret-hand.js';
import {smf,note} from '../test/midi-fixture.mjs';

const args=process.argv.slice(2);
const option=(name,def)=>args.find(s=>s.startsWith('--'+name+'='))?.split('=')[1]??def;
const result={schema:1,files:[],skipped:[],rows:[]};
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const read=file=>loadOriginal(fs.readFileSync(file),alpha);
const sum=(rows,k)=>rows.reduce((n,r)=>n+(r[k]||0),0);
function row(type,id,values){result.rows.push({type,id,...values});}
function group(list,key){
  const out=new Map();
  for(const item of list){
    const k=key(item);
    if(!out.has(k))out.set(k,[]);
    out.get(k).push(item);
  }
  return out;
}
function attacks(track){
  const notes=[];
  for(const [hand,staff] of track.staves.entries())for(const bar of staff.bars)
    for(const voice of bar.voices)for(const b of voice.beats)for(const n of b.notes){
      if(n.isTieDestination||b.graceType)continue;
      let dest=n;
      while(dest.tieDestination&&dest.tieDestination.beat.absolutePlaybackStart>dest.beat.absolutePlaybackStart)dest=dest.tieDestination;
      const start=b.absolutePlaybackStart;
      notes.push({start,p:n.realValue,hand,bar:bar.index+1,string:n.string,fret:n.fret,dead:n.isDead,
        duration:dest.beat.absolutePlaybackStart+dest.beat.playbackDuration-start});
    }
  return notes.sort((a,b)=>a.start-b.start||b.p-a.p);
}

// Strip fingerings but retain the actual durations, rests and tuning. Using GP
// note data directly isolates the planner from MIDI quantization and GM patches.
function fretTest(t,id,bass){
  const staff=t.staves[0],strings=staff.tuning,capo=staff.capo||0;
  const all=attacks(t).filter(n=>n.string>0&&Number.isInteger(n.fret)&&n.duration>0);
  if(all.length<24)return false;
  const ref=all.filter(n=>n.bar<all[0].bar+32);
  if(ref.length<24)return false;
  const beats=[];
  for(const n of ref){
    const beat={absolutePlaybackStart:n.start,playbackDuration:n.duration,noteStringLookup:new Map()};
    n.out={beat,realValue:n.p,calculateRealValue:()=>n.p,isPiano:true,isDead:n.dead};
    beat.notes=[n.out];beats.push(beat);
  }
  const model={bars:[{voices:[{beats}]}],capo,stringTuning:{}};
  const ms=scoreClock(t.score);
  generateTab({score:t.score,staves:[model]},{strings,capo,maxFret:bass?24:22},bass);
  const m={notes:0,assigned:0,exact:0,chords:0,wide:0,skips:0,moves:0,distance:0,leaps:0,
    open:0,refOpen:0,shifts:0,largeShift:0,hard:0,
    fast:0,fastMove:0,fastShift:0,fastCross:0,
    single:0,cross:0,invalid:0,grips:0,switches:0,firstBar:ref[0].bar};
  let prev,held=[],bottom=1,top=24;
  for(const [start,grouped] of group(ref,n=>n.start)){
    const played=grouped.filter(n=>!n.dead);
    const notes=played.filter(n=>n.out.string>0);
    m.notes+=played.length;m.assigned+=notes.length;
    m.open+=notes.filter(n=>n.out.fret===0).length;
    m.refOpen+=played.filter(n=>n.fret===0).length;
    m.exact+=notes.filter(n=>n.string===n.out.string&&n.fret===n.out.fret).length;
    held=held.filter(n=>n.start+n.duration>start);
    for(const n of grouped.filter(n=>n.out.string>0)){
      if(held.some(h=>h.out.string===n.out.string)||strings[strings.length-n.out.string]+capo+n.out.fret!==n.p)m.invalid++;
      held.push(n);
    }
    if(!notes.length)continue;
    const quick=prev&&ms(start)-ms(prev.start)<=180;
    if(quick)m.fast++;
    const frets=held.filter(n=>!n.dead&&n.out.fret>0).map(n=>n.out.fret);
    if(held.length>1){
      m.chords++;
      // Minimum finger count: crossing a lower fret breaks a possible barre.
      const positions=held.filter(n=>!n.dead).sort((a,b)=>a.out.string-b.out.string).map(n=>n.out.fret);
      let fingers=0;
      for(const [i,fret] of positions.entries()){
        if(!fret)continue;
        let j=i-1;
        while(j>=0&&positions[j]>fret)j--;
        if(positions[j]!==fret)fingers++;
      }
      if(fingers>4)m.hard++;
      if(frets.length>1&&Math.max(...frets)-Math.min(...frets)>3)m.wide++;
      const stringsUsed=grouped.filter(n=>n.out.string>0).map(n=>n.out.string);
      if(stringsUsed.length>=3&&Math.max(...stringsUsed)-Math.min(...stringsUsed)+1>stringsUsed.length){
        m.skips++;m.skipBar??=notes[0].bar;
      }
    }
    // Count the minimum position changes for a four-fret hand frame.
    // A rest of at least one beat permits a free reset. Ignore open strings.
    if(!prev||start-prev.end>=960){bottom=1;top=24;}
    if(frets.length){
      const lo=Math.max(1,Math.max(...frets)-3),hi=Math.max(lo,Math.min(...frets));
      if(lo>top||hi<bottom){
        m.shifts++;
        if(quick){m.fastShift++;m.fastShiftBar??=notes[0].bar;}
        m.shiftBar??=notes[0].bar;
        if(Math.max(lo-top,bottom-hi)>=3)m.largeShift++;
        bottom=lo;top=hi;
      }else{bottom=Math.max(bottom,lo);top=Math.min(top,hi);}
    }
    const pos=frets.length?(Math.max(...frets)+Math.min(...frets))/2:null;
    const pitch=notes.map(n=>n.p).join(','),shape=notes.map(n=>n.out.string).join(',');
    if(prev&&start-prev.end<960){
      if(pos!==null&&prev.pos!==null){
        const d=Math.abs(pos-prev.pos);
        m.moves++;m.distance+=d;
        if(quick&&d>=3){m.fastMove++;m.fastMoveBar??=notes[0].bar;}
        if(d>=5){m.leaps++;m.jumpBar??=notes[0].bar;}
      }
      if(prev.notes.length===1&&notes.length===1){
        m.single++;
        if(Math.abs(prev.notes[0].out.string-notes[0].out.string)>1){
          if(quick)m.fastCross++;
          m.cross++;m.crossBar??=notes[0].bar;
        }
      }
      if(notes.length>=2&&prev.pitch===pitch){m.grips++;if(shape!==prev.shape)m.switches++;}
    }
    prev={start,notes,end:Math.max(...notes.map(n=>n.start+n.duration)),pitch,shape,pos};
  }
  row(bass?'bass':'guitar',id,m);
  return true;
}
function corpus(){
  const limit=Number(option('limit',300));
  if(!Number.isInteger(limit)||limit<1)throw Error('Expected --limit=positive_integer');
  const dirs=args.filter(x=>!x.startsWith('--'));
  const pool=dirs.flatMap(dir=>fs.readdirSync(dir,{recursive:true}).filter(p=>/\.gp[345x]?$/i.test(p)).map(p=>path.join(dir,p)));
  const fixed=['seed/train.gp','seed/zaijian-jieke.gp'];
  if(dirs.length&&fs.existsSync('local-data/video/take/lazy.gp5'))fixed.unshift('local-data/video/take/lazy.gp5');
  const seen=new Set();
  for(const file of [...fixed,...pool.map(p=>[hash(p),p]).sort().map(x=>x[1])]){
    if(result.files.length>=limit)break;
    const bytes=fs.readFileSync(file),sha=hash(bytes);
    if(seen.has(sha))continue;
    seen.add(sha);
    const key=sha.slice(0,12);
    let s;
    try{s=loadOriginal(bytes,alpha);}catch{result.skipped.push([key,'parse']);continue;}
    let guitars=0,basses=0;
    for(const t of s.tracks){
      if(t.isPercussion||t.staves.length!==1||!t.staves[0].isStringed)continue;
      const strings=t.staves[0].tuning.length,program=t.playbackInfo.program;
      const bass=strings===4&&program>=32&&program<=39;
      if(bass?basses>=1:(guitars>=2||strings!==6||program<24||program>=32))continue;
      if(fretTest(t,key+'-'+t.index,bass)){if(bass)basses++;else guitars++;}
    }
    if(guitars+basses)result.files.push({name:path.basename(file),sha,guitars,basses});
    else result.skipped.push([key,'no eligible track']);
  }
}

// Ignore fingering and MIDI program. Keep hand labels solely for scoring.
function piano(id,source){
  const byKey=group(source,n=>n.start+'/'+n.p),seq=[];
  const labels=new Map();
  for(const [key,list] of byKey){
    const n=list[0];
    note(seq,0,n.p,n.start,Math.max(1,n.duration));
    if(list.length===1)labels.set(key,n);
  }
  const t=loadOriginal(smf([seq],960),alpha).tracks[0];
  const found=attacks(t);
  let correct=0,matched=0,wrongBar;
  for(const n of found){
    const ref=labels.get(n.start+'/'+n.p);
    if(!ref)continue;
    matched++;
    if(t.staves.length===2&&n.hand===ref.hand)correct++;
    else wrongBar??=ref.bar;
  }
  row('hands',id,{notes:labels.size,correct,matched,split:Number(t.staves.length===2),wrongBar});
}
function pianoSet(){
  for(const f of fs.readdirSync('seed').filter(x=>x.endsWith('.mxl')).sort()){
    const t=read('seed/'+f).tracks[0];
    if(t.staves.length===2)piano(f,attacks(t));
  }
  for(const shift of [-12,-7,0,5,12]){
    for(const style of ['sustained','broken','chords','moving']){
      const seq=[];
      for(let bar=0;bar<8;bar++){
        const root=shift+48+[0,5,2,-3][bar%4]+(style==='moving'?bar*2-6:0);
        function add(hand,tick,len,offset){
          seq.push({hand,start:bar*3840+tick,p:root+offset,duration:len,bar:bar+1});
        }
        for(let i=0;i<8;i++){
          if(style==='chords'&&i%2)continue;
          const offset=[19,17,16,14,16,17,14,16][i];
          add(0,i*480,style==='chords'?960:480,offset);
          if(style==='chords')add(0,i*480,960,offset+4);
        }
        if(style==='sustained')add(1,0,3840,0);
        else if(style==='chords')for(const x of [0,7])add(1,0,3840,x);
        else for(let j=0;j<8;j++)add(1,j*480,480,[0,7,12,7][j%4]);
      }
      piano(style+shift,seq);
    }
  }
}
function timingSet(){
  const patterns={eighth:[0,480],sixteenth:[0,240,480,720],triplet:[0,320,640],
    syncopated:[0,240,720],fast:[0,120,240,360,480,600,720,840],swing:[0,640],strum:[0,480]};
  for(const [kind,steps] of Object.entries(patterns))for(const jitter of [0,30,55,80])for(let seed=1;seed<=6;seed++){
    let state=seed*997;
    const noise=()=>Math.round(jitter*((state=state*16807%2147483647)/2147483647*2-1));
    const seq=[],keys=new Set();
    let index=0;
    for(let beat=0;beat<32;beat++)for(const [j,x] of steps.entries()){
      const start=beat*960+x,duration=(steps[j+1]??960)-x;
      const shift=noise();
      const pitches=kind==='strum'?[48,52,55,60]:[60+[0,2,4,7,9,7,4,2][index++%8]];
      for(const [k,p] of pitches.entries()){
        const tick=Math.max(0,start+shift+k*Math.round(jitter*.38));
        note(seq,0,p,tick,Math.max(15,Math.round(duration*.88)+noise()));
        keys.add(start+'/'+p);
      }
    }
    const t=loadOriginal(smf([seq],960),alpha).tracks[0];
    const output=attacks(t);
    let exact=0,rests=0,ties=0,wrongBar;
    for(const n of output){
      if(keys.delete(n.start+'/'+n.p))exact++;
      else wrongBar??=n.bar;
    }
    for(const b of t.staves[0].bars)for(const v of b.voices)for(const beat of v.beats){
      if(beat.isRest&&beat.playbackDuration<240)rests++;
      ties+=beat.notes.filter(n=>n.isTieDestination).length;
    }
    row(jitter?'human':'clean',[kind,jitter,seed].join('-'),{notes:exact+keys.size,exact,got:output.length,rests,ties,wrongBar});
  }
}
if(!args.includes('--notes-only'))corpus();
pianoSet();
timingSet();
function summarize(){
  for(const [kind,rows] of group(result.rows,r=>r.type)){
    const fields=Object.keys(rows[0]).filter(k=>typeof rows[0][k]==='number'&&!k.endsWith('Bar'));
    console.log(kind,rows.length,fields.map(k=>k+'='+sum(rows,k)).join(' '));
  }
}
const reference=option('against','');
if(reference){
  const prev=JSON.parse(fs.readFileSync(reference,'utf8'));
  if(prev.schema!==result.schema||
    prev.files.map(f=>f.sha).join()!==result.files.map(f=>f.sha).join()||
    prev.rows.map(r=>[r.type,r.id,r.notes].join('/')).join()!==result.rows.map(r=>[r.type,r.id,r.notes].join('/')).join()){
    throw Error('Sample set changed. Re-run the baseline before comparing.');
  }
  const changes=new Map();
  for(const [i,r] of result.rows.entries()){
    const old=prev.rows[i];
    if(!changes.has(r.type))changes.set(r.type,{});
    const delta=changes.get(r.type);
    for(const k of Object.keys(r))if(typeof old[k]==='number'&&!k.endsWith('Bar'))delta[k]=(delta[k]||0)+r[k]-old[k];
  }
  for(const [type,delta] of changes)console.log('delta',type,JSON.stringify(delta));
}
summarize();
const out=option('out','');
if(out)fs.writeFileSync(out,JSON.stringify(result,null,2)+'\n');
