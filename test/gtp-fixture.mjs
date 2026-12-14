// One original two-bar phrase, encoded without using the production reader.
export function gtpFixture(v=221){
  const multi=v>=103,gp2=v>=200,count=multi?8:1;
  const bytes=[];
  const pad=n=>bytes.push(...Array(n).fill(0));
  const int=x=>bytes.push(x&255,x>>8&255,x>>16&255,x>>24&255);
  const text=s=>bytes.push(s.length+1,s.length,...Buffer.from(s));
  const header=(gp2?'FICHIER GUITAR PRO v':'FICHIER GUITARE PRO v')+(v===100?'1':(v/100).toFixed(2));
  bytes.push(header.length,...Buffer.from(header));pad(30-header.length);
  text('Steps');text('Test');text('');
  int(96);int(0);if(multi)int(0);
  for(let i=0;i<count;i++){
    if(v>=102)int(6);
    [64,59,55,50,45,40].forEach(int);
  }
  int(2);
  for(let i=0;i<count;i++){
    int(i?24:25);
    if(multi){int(22);text('Part '+i);bytes.push(0);[100,64,0,0,0].forEach(int);}
  }
  if(multi)pad(10);
  for(let bar=0;bar<2;bar++){
    bytes.push(4,4);pad(6);
    for(let i=0;i<count;i++){pad(2);bytes.push(i<2?4:0);pad(9);}
    pad(3);
    for(let i=0;i<Math.min(count,2);i++){
      for(let j=0;j<4;j++){
        int(j*960);bytes.push(0,bar&&j===0?64:j===2?8:0);
        if(gp2)bytes.push(0);
        if(bar&&j===0||j===2)continue;
        bytes.push(i?1:32,0);if(gp2)bytes.push(0);
        bytes.push(bar+j);if(gp2)bytes.push(6);
      }
    }
  }
  return Buffer.from(bytes);
}
