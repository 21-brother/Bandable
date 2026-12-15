// Loopback-only dev adapter. Nothing here is packaged in Workers or the FPK.
import {request} from 'node:https';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {pipeline} from 'node:stream';
export function previewAPI(req,res,port,config){
  const expected='http://127.0.0.1:'+port;
  const error=(status,msg)=>{
    if(res.headersSent)return res.destroy();
    res.writeHead(status,{'content-type':'application/json; charset=utf-8'});
    res.end(JSON.stringify({error:msg}));
  };
  res.setHeader('Cache-Control','no-store');
  if(req.headers.host!=='127.0.0.1:'+port)return error(403,'仅本机预览');
  const health=req.url==='/api/preview-health'&&req.method==='GET';
  if(!health&&(req.method!=='POST'||req.headers.origin!==expected||req.headers['x-riffroom']!=='1'||
     !/^\/api\/v1\/(hub\/[a-z-]+|rooms\/([A-Z2-9]{8}\/)?[a-z-]+)$/.test(req.url)))return error(403,'仅允许本机页面发起请求');
  const headers={origin:config.FRONTEND_ORIGIN,'x-riffroom':'1'};
  for(const name of ['authorization','content-type','content-length','x-score']){
    if(!health&&req.headers[name])headers[name]=req.headers[name];
  }
  const token=/(?:^|;\s*)rr_test_fnos=([0-9a-f]{36})(?:;|$)/.exec(req.headers.cookie||'');
  if(token&&req.url.startsWith('/api/v1/hub/'))headers.cookie='riff_session='+token[1];
  const out=request(new URL(health?'/healthz':req.url,config.LAN_BACKEND_ORIGIN),{
    method:req.method,headers,timeout:req.url==='/api/v1/hub/catalog-import'?120000:20000
  },up=>{
    const type=up.headers['content-type']||'';
    if(!/^(application\/(json|octet-stream)|audio\/)/i.test(type)){
      up.resume();return error(502,'飞牛未返回预期格式，请检查内网反代');
    }
    const review=req.headers['x-artist-review'];
    // Local review receipts contain catalog metadata only, never session headers.
    if(up.statusCode===200&&['/api/v1/hub/catalog-admin','/api/v1/hub/catalog-aliases'].includes(req.url)
        &&/^audit-(?:snapshot|readback|plan|preview|saved|checked)-[0-9]{1,6}$/.test(review)){
      const chunks=[];
      up.on('error',()=>error(502,'无法读取核对结果'));
      up.on('data',chunk=>chunks.push(chunk));
      up.on('end',()=>{
        try{
          const data=JSON.parse(Buffer.concat(chunks));
          const dir=new URL('../work/artist-audit/',import.meta.url);
          mkdirSync(dir,{recursive:true});
          if(req.url.endsWith('catalog-admin')){
            const rows=data.items.map(({id,sha,title,author,revision,state,active,version,arranger,transcriber,work})=>
              ({id,sha,title,author,revision,state,active,version,arranger,transcriber,work}));
            writeFileSync(new URL(review+'.json',dir),JSON.stringify({total:data.total,stats:data.stats,rows}));
            data.items=rows;
          }else{
            const {token,...receipt}=data;
            writeFileSync(new URL(review+'.json',dir),JSON.stringify(receipt));
            if(review==='audit-plan-0')data.plan=JSON.parse(readFileSync(new URL('plan.json',dir),'utf8'));
          }
          res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'});
          res.end(JSON.stringify(data));
        }catch{error(500,'无法保存核对记录或读取计划');}
      });
      return;
    }
    if(req.url==='/api/v1/hub/catalog-aliases'&&up.statusCode===200&&['scan','load'].includes(review)){
      const chunks=[];
      up.on('error',()=>error(502,'读取扫描结果失败'));
      up.on('data',chunk=>chunks.push(chunk));
      up.on('end',()=>{
        try{
          const {artists,works,groups,mixed}=JSON.parse(Buffer.concat(chunks));
          if(!Array.isArray(groups)||!Array.isArray(mixed))return error(400,'仅支持艺人候选扫描');
          const data={artists,works,groups,mixed};
          const dir=new URL('../work/',import.meta.url);
          if(review==='scan'){
            mkdirSync(dir,{recursive:true});
            writeFileSync(new URL('artist-candidates.json',dir),JSON.stringify(data));
          }else data.review=JSON.parse(readFileSync(new URL('artist-advice.json',dir),'utf8'));
          res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'});
          res.end(JSON.stringify(data));
        }catch{error(500,'未找到本地建议或无法读写核对文件');}
      });
      return;
    }
    const cookie=up.headers['set-cookie']?.find(s=>s.startsWith('riff_session='));
    if(cookie)res.setHeader('Set-Cookie',cookie.replace(/^riff_session=/,'rr_test_fnos=').replace(/Max-Age=\d+/,s=>s==='Max-Age=0'?s:'Max-Age=3600'));
    res.writeHead(up.statusCode,{'Content-Type':type});pipeline(up,res,()=>{});
  });
  out.on('timeout',()=>out.destroy());
  out.on('error',()=>error(502,'内网飞牛连接失败，请核对后端和 HTTPS'));
  req.on('error',()=>out.destroy());req.pipe(out);
}
