import {Buffer} from 'node:buffer';

function vlq(n){
  const out=[n&127];
  while((n>>=7)>0)out.unshift(128|(n&127));
  return out;
}
export function smf(tracks,ppq=480){
  const result=[Buffer.from('MThd'),Buffer.from([0,0,0,6,0,Number(tracks.length>1),0,tracks.length,ppq>>8,ppq])];
  for(const track of tracks){
    let previous=0;
    const bytes=[];
    for(const [at,...data] of [...track].sort(([a],[b])=>a-b)){
      bytes.push(...vlq(at-previous),...data);previous=at;
    }
    bytes.push(0,255,47,0);
    const size=Buffer.alloc(4);size.writeUInt32BE(bytes.length);
    result.push(Buffer.from('MTrk'),size,Buffer.from(bytes));
  }
  return Buffer.concat(result);
}
export function note(track,ch,key,at,duration=480,velocity=83){
  track.push([at,144+ch,key,velocity],[at+duration,128+ch,key,0]);
}
function text(kind,value){
  const data=Buffer.from(value);
  return [0,255,kind,data.length,...data];
}
export function practiceMidi(){
  const meta=[text(3,'晴天练习'),text(6,'主歌'),[0,255,81,3,9,137,104],[0,255,88,4,4,2,24,8],[0,255,89,2,0,0],
    [7680,255,6,6,...Buffer.from('副歌')],[7680,255,81,3,7,161,32]];
  const piano=[text(3,'钢琴'),[0,192,0]],guitar=[text(3,'木吉他'),[0,193,25]];
  const bass=[[0,194,33]],drums=[[0,201,0]];
  for(let bar=0;bar<8;bar++){
    const offset=bar*1920;
    const [root,third,fifth]=[[48,52,55],[45,48,52],[41,45,48],[43,47,50]][bar%4];
    note(piano,0,root,offset+6,1888,58);
    for(const [j,key] of [root,third,fifth,third].entries()){
      note(piano,0,key+24,offset+j*480+[0,9,-8,12][j],442);
      note(bass,2,(j===2?fifth:root)-12,offset+480*j,420,76);
    }
    for(const start of [0,720,960,1440]){
      (root<45?[root,fifth,third+12]:[root,third,fifth]).forEach((key,k)=>note(guitar,1,key,offset+start+k*7,start===720?207:440,86-k*5));
    }
    for(let j=0;j<8;j++){
      note(drums,9,42,offset+j*240,52,60);
      if(j%2===0)note(drums,9,j%4?38:36,offset+j*240,42,99);
    }
  }
  return smf([meta,piano,guitar,bass,drums]);
}
