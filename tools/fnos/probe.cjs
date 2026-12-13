const http=require('node:http');
// First boot may be copying and validating an existing music library.
const child=Number(process.argv[2]);
setTimeout(()=>process.exit(1),child?30*60*1000:9000);
function probe(){
  if(child)try{process.kill(child,0);}catch{process.exit(1);}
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
