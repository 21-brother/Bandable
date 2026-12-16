const http=require('node:http');
const socketPath=require('node:path').join(__dirname,'app.sock');
const child=Number(process.argv[2]);
setTimeout(()=>process.exit(1),12000);
function probe(socket=false){
  if(child)try{process.kill(child,0);}catch{process.exit(1);}
  const r=http.get(socket?{socketPath,path:'/app/bandablepersonal/healthz',headers:{'X-Trim-Userid':'1000'},agent:false}:{host:'127.0.0.1',port:18379,path:'/healthz',agent:false},res=>{
    let body='';
    res.setEncoding('utf8');
    res.on('data',chunk=>{body+=chunk;});
    res.on('end',()=>{
      if(res.statusCode!==200||!body.includes('bandable-personal'))process.exit(1);
      if(socket)process.exit(body.includes('gateway')?0:1);
      probe(true);
    });
  });
  r.setTimeout(1500,()=>r.destroy());
  r.on('error',()=>setTimeout(probe,200));
}
probe();
