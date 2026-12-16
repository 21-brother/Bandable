import {percentile} from './monitor.mjs';

export const monitorPath='/api/v1/hub/monitor';
const num=n=>n.toLocaleString('zh-CN');
const time=ms=>new Date(ms+28800000).toISOString().slice(5,19).replace('T',' ');
const ms=n=>n==null?'—':(n<10?n.toFixed(2):n.toFixed(1))+' ms';
function bytes(n){
  const u=['B','KB','MB','GB','TB'],i=Math.min(4,Math.floor(Math.log(Math.max(1,n))/Math.log(1024)));
  return (n/1024**i).toFixed(i===0?0:2)+' '+u[i];
}
const percent=n=>n==null?'—':n>0&&n<0.01?'&lt;0.01%':n.toFixed(n>0&&n<1?2:1)+'%';
const shell=(content,live=false)=>`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">${live?'<meta http-equiv="refresh" content="60">':''}
<title>服务监控 · 乐队有谱</title><style>
*{box-sizing:border-box}body{margin:0;background:#f3f5fb;color:#192344;font:14px/1.55 system-ui,"Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums}
main,header>div{width:min(1320px,94%);margin:auto}header{background:#182448;color:white}header>div,.row,nav,.brand{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
header>div,.row{justify-content:space-between}header>div{min-height:68px;padding:12px 0}header small{color:#c2cee8}
.brand{font-weight:650;font-size:18px}.brand svg{width:34px;background:#5264ff;border-radius:11px}.brand span{color:#c2cee8;font-size:14px;font-weight:400}
main{padding:26px 0 56px}h1,h2,p{margin:0}h1{font-size:24px}h2{font-size:16px}small,.hint,footer{font-size:13px;color:#606d88}
a{color:#374ed8;text-decoration:none}nav{gap:4px}nav a,.btn{padding:7px 13px;border-radius:9px;background:#fff;border:1px solid #dce1f2}
nav a:hover,.btn:hover{border-color:#5264ff}nav .active{color:white;background:#4055df;border-color:#4055df}
.grid{display:grid;gap:14px;grid-template-columns:repeat(4,minmax(0,1fr))}.charts{grid-template-columns:repeat(3,minmax(0,1fr))}
section,article{background:white;border:1px solid #e1e5f0;border-radius:16px;padding:20px;min-width:0}
section,.grid,footer{margin-top:18px}article b{font-size:clamp(22px,2vw,30px);letter-spacing:-.5px;display:block;margin:8px 0;line-height:1.3}
.label{display:flex;align-items:center;gap:8px;font-weight:600}.label:before{content:"";width:8px;height:8px;background:var(--c,#465bde);border-radius:50%}
.ok,.warn{background:#ddf7ef;color:#096c57;border-radius:7px;padding:4px 9px;font-size:13px}.warn{background:#ffebe7;color:#ad3a24}.warnline{color:#b04322}
.scroll{overflow:auto;margin:14px -6px 0;max-height:430px}table{width:100%;border-collapse:separate;border-spacing:0;white-space:nowrap;text-align:right;font-size:13px}
th,td{padding:10px 12px;border-bottom:1px solid #ebedf5}th{background:#f5f7fc;font-weight:550;color:#5b6986;position:sticky;top:0}td:first-child,th:first-child{text-align:left}tr:hover td{background:#f6f8ff}
summary{cursor:pointer;font-size:16px;font-weight:600}.empty{text-align:center;color:#677490;padding:26px 0 12px}.btn{display:inline-block;margin:16px 8px 0 0}
.plot{display:block;width:100%;height:78px;margin:12px 0 6px;background:repeating-linear-gradient(#edf0f8 0 1px,transparent 1px 25px)}
.charts b{font-size:21px}.charts article{padding:16px 20px}.charts .row{gap:4px}footer{line-height:1.9}
@media(max-width:940px){.grid{grid-template-columns:repeat(2,minmax(0,1fr))}.charts{grid-template-columns:1fr}}
@media(max-width:570px){main{padding-top:18px}.grid{gap:8px}section,article{padding:14px}.grid article b{font-size:19px}nav a{padding:6px 9px}small,.hint{font-size:12px}.brand span{display:none}section .row{gap:4px}}
</style></head><body><header><div><div class="brand"><svg viewBox="0 0 36 36" fill="none" stroke="white" stroke-width="3" stroke-linecap="round"><path d="M7 16v5m5-10v14m6-19v24m6-18v12m5-9v5"/></svg>乐队有谱 <span>／ 服务监控</span></div><small>Bandable API　·　超级管理员</small></div></header>
<main>${content}</main></body></html>`;
export function loginPage(origin,forbidden){
  return shell(`<section><h1>${forbidden?'仅超级管理员可查看':'请先登录超级管理员账号'}</h1>
    <p>请用同一浏览器登录乐队有谱，内网和公网入口的登录状态分别生效。完成后返回这里重新验证。</p>
    <a class="btn" href="${monitorPath}">重新验证</a>${origin?`<a class="btn" href="${origin}/lan" target="_blank" rel="noreferrer">登录内网</a><a class="btn" href="${origin}/" target="_blank" rel="noreferrer">登录公网</a>`:''}</section>`);
}
function table(labels,rows,empty='暂无数据'){
  const tr=(cells,tag='td')=>'<tr>'+cells.map(s=>'<'+tag+'>'+s+'</'+tag+'>').join('')+'</tr>';
  return rows.length?'<div class="scroll"><table><thead>'+tr(labels,'th')+'</thead><tbody>'+rows.map(r=>tr(r)).join('')+
    '</tbody></table></div>':'<p class="empty">'+empty+'</p>';
}
const card=(name,value,note,color)=>`<article><div class="label" style="--c:${color}">${name}</div><b>${value}</b><small>${note}</small></article>`;
const metrics=r=>[num(r.n),ms(r.n?r.ms/r.n:null),ms(percentile(r,50)),ms(percentile(r,95)),ms(percentile(r,99)),
  ms(r.n?r.max:null),num(r.slow),num(r.client),num(r.server),num(r.aborted),bytes(r.input),bytes(r.output)];
const fields=['请求','平均','P50','P95','P99','最慢','≥ 500 ms','4xx','5xx','中断','入站','出站'];
function plot(title,points,get,format,color,now){
  const values=Array(60).fill(null);
  for(const s of points){
    const i=59-Math.floor((now-s.at)/60000);
    if(i>=0&&i<60&&values[i]==null)values[i]=get(s);
  }
  const peak=Math.max(0,...values),scale=74/Math.max(0.01,peak);
  const bars=values.map((n,i)=>n==null?'':`<rect x="${i*6}" y="${76-n*scale}" width="4.6" height="${Math.max(1,n*scale)}" rx="1.5"><title>${time(now-(59-i)*60000).slice(6,11)} · ${format(n)}</title></rect>`).join('');
  return `<article><div class="row"><div class="label" style="--c:${color}">${title}</div><small>峰值 ${bars?format(peak):'—'}</small></div>
    <svg class="plot" aria-label="${title}" viewBox="0 0 360 78" preserveAspectRatio="none" fill="${color}">${bars}</svg>
    <div class="row"><small>60 分钟前</small><small>最近一分钟</small></div></article>`;
}
export function dashboard({now,days,sum,daily,samples,hour,rows,live,failed,uptime,recent,users,clicks},auto){
  const r=sum.total,period=days===1?'今日':'近 '+days+' 天';
  const link=(n,refresh,label,active=false)=>`<a href="?days=${n}&amp;live=${+refresh}" class="${active?'active':''}">${label}</a>`;
  const latest=live.cpu==null&&samples[0]&&now-samples[0].at<65000?samples[0]:live;
  const jump=(h,label)=>`<a href="?days=${days}&amp;live=0&amp;hour=${h}#samples">${label}</a>`;
  const slow=recent.map(s=>[time(s.at),s.route,s.status||'中断',ms(s.ms),bytes(s.input),bytes(s.output)]);
  return shell(`<div class="row"><div><h1>运行概览</h1><small>${time(now)} 更新 · 北京时间 · 已运行 ${Math.floor(uptime/3600)} 小时 ${Math.floor(uptime/60)%60} 分</small></div>
    <nav>${[1,7,30].map(n=>link(n,auto,n===1?'今日':'近 '+n+' 天',n===days)).join('')}${link(days,!auto,auto?'暂停刷新':'自动刷新')}${link(days,auto,'刷新')}</nav></div>
    ${failed?'<section class="warn">监控数据暂未写入，正在重试。</section>':''}
    <div class="grid">
    ${card('注册用户',num(users),period+'新增 '+num(sum.users)+' 人','#5264df')}
    ${card('在库曲谱累计点击',num(clicks),period+'点击 '+num(sum.clicks)+' 次','#00a381')}
    ${card(period+'流量',bytes(r.input+r.output),'入站 '+bytes(r.input)+' · 出站 '+bytes(r.output),'#4589db')}
    ${card(period+' API 请求',num(r.n),'5xx '+num(r.server)+' · 服务错误率 '+percent(r.n?100*r.server/r.n:null),'#e08b3d')}
    </div>
    <section><div class="row"><h2>接口响应时间 · ${period}</h2><span class="${r.server?'warn':'ok'}">${r.server?'服务错误 '+num(r.server):r.n?'未记录 5xx':'暂无请求'}　慢请求 ${num(r.slow)}</span></div>
    ${table(fields,[metrics(r)])}
    <p class="hint">P95 表示约 95% 的请求在此时间内完成。分位数按耗时区间估算，平均值和最慢值按实际耗时计算。</p></section>
    <div class="grid">
    ${card('进程 CPU',percent(latest.cpu),'单核满载为 100%','#5264df')}
    ${card('常驻内存',bytes(live.rss),'JS 堆已用 '+bytes(live.heap),'#00a381')}
    ${card('事件循环 P95',ms(latest.lag),'最大延迟 '+ms(latest.peak),'#e08b3d')}
    ${card('最近采样吞吐',latest.elapsed>=1000?(latest.total.n*1000/latest.elapsed).toFixed(2)+' 次/秒':'采样中','收发 '+bytes((latest.total.input+latest.total.output)*1000/Math.max(1000,latest.elapsed))+'/秒','#4589db')}
    </div>
    <div class="grid charts">
    ${plot('响应 P95',samples,s=>percentile(s.total,95),ms,'#5264df',now)}
    ${plot('进程 CPU',samples,s=>s.cpu,percent,'#009e86',now)}
    ${plot('常驻内存',samples,s=>s.rss,bytes,'#4589db',now)}</div>
    <section><div class="row"><h2>接口明细 · ${period}</h2><small>按 P95 从高到低排列</small></div>
      ${table(['接口',...fields],Object.entries(sum.routes).sort((a,b)=>percentile(b[1],95)-percentile(a[1],95)).map(([k,v])=>[k,...metrics(v)]))}</section>
    <section><div class="row"><h2>最近慢请求与异常</h2><small>独立保留最近 100 条 · 最长 30 天 · ≥ 500 ms、5xx 或中断</small></div>
      ${table(['时间','接口','状态','耗时','入站','出站'],slow,'暂无慢请求、服务错误或中断')}</section>
    <section><details open><summary>每日统计 · ${period}</summary>${table(['日期','新增用户','曲谱点击',...fields],daily.filter(d=>d.data).reverse()
      .map(({date,data})=>[date,num(data.users),num(data.clicks),...metrics(data.total)]))}</details></section>
    <section id="samples"><div class="row"><h2>性能采样明细 · 最近 24 小时</h2>
    <nav>${hour<23?jump(hour+1,'更早'):''}<span>${time(now-(hour+1)*3600000)} 至 ${time(now-hour*3600000)}</span>${hour?jump(hour-1,'更新'):''}</nav></div>${table(['采样结束','间隔','CPU','常驻内存','堆内存','循环 P95','循环峰值','请求/秒','入站/秒','出站/秒',...fields],
      rows.map(s=>[time(s.at),Math.round(s.elapsed/1000)+' s',percent(s.cpu),bytes(s.rss),bytes(s.heap),ms(s.lag),ms(s.peak),
        (s.total.n*1000/Math.max(1,s.elapsed)).toFixed(2),bytes(s.total.input*1000/Math.max(1,s.elapsed)),bytes(s.total.output*1000/Math.max(1,s.elapsed)),...metrics(s.total)]),'此时段暂无数据，首次采样约需一分钟')}</section>
    <footer>${auto?'每 60 秒自动刷新':'自动刷新已暂停'} · 统计从升级时开始，未采集的时段留空。曲谱点击沿用谱库的 5 分钟去重规则。<br>
    统计进入业务接口的 POST 请求。耗时从进入服务到响应写完或连接中断，流量按读取和写出的正文计算，不含请求头、网页资源、直连音频与网络协议开销。进程指标仅覆盖乐队有谱后端。</footer>`,auto);
}
