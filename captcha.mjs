import {randomBytes,randomInt,createHash} from 'node:crypto';
import {deflateSync,crc32} from 'node:zlib';

const glyphs=[
  [14,17,19,21,25,17,14],[4,12,4,4,4,4,14],[14,17,1,2,4,8,31],
  [30,1,1,14,1,1,30],[2,6,10,18,31,2,2],[31,16,16,30,1,1,30],
  [6,8,16,30,17,17,14],[31,1,2,4,8,8,8],[14,17,17,14,17,17,14],[14,17,17,15,1,2,12]
];
function chunk(name,data){
  const b=Buffer.alloc(data.length+12);
  b.writeUInt32BE(data.length);b.write(name,4);data.copy(b,8);
  b.writeUInt32BE(crc32(b.subarray(4,-4)),b.length-4);
  return b;
}
function render(code){
  const width=166,height=54,stride=width+1;
  const pixels=Buffer.alloc(stride*height,245);
  for(let y=0;y<height;y++)pixels[y*stride]=0;
  const dot=(x,y,v)=>{
    x=Math.round(x);y=Math.round(y);
    if(x>=0&&x<width&&y>=0&&y<height)pixels[y*stride+1+x]=v;
  };
  for(let i=0;i<550;i++)dot(randomInt(width),randomInt(height),randomInt(135,240));
  for(let i=0;i<3;i++){
    const phase=randomInt(20),base=randomInt(8,46);
    for(let x=0;x<width;x++)dot(x,base+9*Math.sin(x/20+phase),150);
  }
  for(const [index,digit] of [...code].entries()){
    const x0=10+index*30+randomInt(5),y0=randomInt(7,18),tilt=randomInt(-20,21)/100;
    const color=randomInt(25,75);
    for(let y=0;y<28;y++)for(let x=0;x<20;x++){
      if(glyphs[digit][y>>2]&(16>>(x>>2)))
        dot(x0+x+tilt*(y-14)+Math.sin(y/6),y0+y-tilt*(x-10),color);
    }
  }
  const header=Buffer.alloc(13);
  header.writeUInt32BE(width);header.writeUInt32BE(height,4);header[8]=8;
  return 'data:image/png;base64,'+Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),
    chunk('IHDR',header),chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))]).toString('base64');
}
function fail(status,message){throw Object.assign(Error(message),{status});}
export function createCaptcha(env={},{
  clock=Date.now,generate=()=>String(randomInt(100000)).padStart(5,'0'),request=fetch
}={}){
  const siteKey=env.RIFFROOM_TURNSTILE_SITE,secret=env.RIFFROOM_TURNSTILE_SECRET;
  const pending=new Map(),rates=new Map(),submitted=new Map();
  return {
    issue(ip){
      if(siteKey||secret){
        if(!siteKey||!secret)fail(503,'请管理员补全 Turnstile 设置');
        return {type:'turnstile',siteKey};
      }
      const now=clock();
      for(const [id,c] of pending)if(c.until<=now)pending.delete(id);
      for(const [peer,r] of rates)if(r.until<=now)rates.delete(peer);
      if(pending.size>=2048||(!rates.has(ip)&&rates.size>=4096))fail(429,'验证码服务繁忙，请稍后再试');
      const r=rates.get(ip)??{count:0,until:now+60000};rates.set(ip,r);
      if(++r.count>40)fail(429,'刷新过于频繁，请稍后再试');
      const id=randomBytes(24).toString('hex'),code=generate();
      pending.set(id,{code,until:now+180000});
      return {type:'image',id,image:render(code)};
    },
    async verify(data,hostname){
      if(siteKey||secret){
        if(!siteKey||!secret)fail(503,'请管理员补全 Turnstile 设置');
        const token=data.turnstileToken;
        if(!token||typeof token!=='string'||token.length>2048)fail(400,'请先完成人机验证');
        const now=clock(),fingerprint=createHash('sha256').update(token).digest('hex');
        for(const [id,until] of submitted)if(until<=now)submitted.delete(id);
        if(submitted.has(fingerprint))fail(400,'请重新完成人机验证');
        if(submitted.size>=8192)fail(429,'验证繁忙，请稍后重试');
        submitted.set(fingerprint,now+300000);
        let result;
        try{
          const res=await request('https://challenges.cloudflare.com/turnstile/v0/siteverify',{
            method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
            body:new URLSearchParams({secret,response:token})
          });
          if(!res.ok)throw Error();
          result=await res.json();
        }catch{fail(503,'验证服务暂时不可用，请稍后重试');}
        if(result?.success!==true||result.hostname!==hostname||result.action!=='register')
          fail(400,'人机验证失败，请重新验证');
        return;
      }
      const id=data.captchaId,c=pending.get(id);
      pending.delete(id);
      if(!c||c.until<=clock())fail(400,'请获取新的注册验证码');
      if(c.code!==data.captchaCode)fail(400,'验证码错误，已失效，请重新输入');
    }
  };
}
