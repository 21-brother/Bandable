import {readFileSync,writeFileSync} from 'node:fs';
const [front,api,zone,lan]=process.argv.slice(2);
function valid(value){
  try{return new URL(value).protocol==='https:' && new URL(value).origin===value;}
  catch{return false;}
}
if(!valid(front)||!valid(api)||front===api)throw Error('请分别填写网页和 API 的 HTTPS 源地址，不带路径、参数或末尾斜杠。');
const host=new URL(front).hostname;
if(!zone || !host.endsWith('.'+zone) || new URL(front).port)throw Error('请提供网页所在区域，网页使用 HTTPS 默认端口。');
const path=new URL('./wrangler.json',import.meta.url);
const config=JSON.parse(readFileSync(path));
if(lan!==undefined&&(!valid(lan)||lan===front||lan===api))throw Error('请提供独立的内网 API HTTPS 源地址。');
config.vars={FRONTEND_ORIGIN:front,BACKEND_ORIGIN:api,...(lan?{LAN_BACKEND_ORIGIN:lan}:{})};
config.routes=[{pattern:host+'/*',zone_name:zone}];
writeFileSync(path,JSON.stringify(config,null,2)+'\n');
console.log('地址配置完成，浏览器将直接访问 '+api+'/api/v1');
