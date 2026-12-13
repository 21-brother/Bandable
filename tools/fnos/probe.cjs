const http=require('node:http');
setTimeout(()=>process.exit(1),9000);
function probe(){
  const r=http.get('http://127.0.0.1:18377/healthz',{agent:false},res=>{
    let body='';
    res.setEncoding('utf8');
    res.on('data',chunk=>{body+=chunk;});
    res.on('end',()=>process.exit(res.statusCode===200 && body.includes('riffroom-api')?0:1));
  });
  r.setTimeout(1500,()=>r.destroy());
  r.on('error',()=>setTimeout(probe,200));
}
probe();
