const http=require('node:http');
const child=Number(process.argv[2]);
setTimeout(()=>process.exit(1),12000);
function probe(){
  if(child)try{process.kill(child,0);}catch{process.exit(1);}
  const r=http.get('http://127.0.0.1:18376/healthz',{agent:false},res=>{
    let body='';
    res.setEncoding('utf8');
    res.on('data',chunk=>{body+=chunk;});
    res.on('end',()=>process.exit(res.statusCode===200 && body.includes('bandable-web')?0:1));
  });
  r.setTimeout(1500,()=>r.destroy());
  r.on('error',()=>setTimeout(probe,200));
}
probe();
