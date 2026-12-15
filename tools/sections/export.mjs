import {readFileSync,writeFileSync} from 'node:fs';
import {root} from './data.mjs';

const {rows}=JSON.parse(readFileSync(root+'test-scores.json','utf8'));
const delta=row=>row.after.f1-row.before.f1;
const table=[['曲名（规范化）','小节','轨数','变化','原谱分界数','旧预测数','旧命中数','新预测数','新命中数',
  '旧 F1 (%)','新 F1 (%)','变化（百分点）','旧 ±1 F1 (%)','新 ±1 F1 (%)','有明确类别的分界数',
  '旧位置与类型都对','新位置与类型都对','隐藏标记数','补全数','补全命中','保留全部标记时新增数']];
for(const row of rows.sort((a,b)=>delta(a)-delta(b))){
  const {work,bars,tracks,before:b,after:a,beforeNear,afterNear,partial,extra}=row;
  const d=delta(row);
  const name=String(work).replace(/[\r\n\t]/g,' ').trim();
  table.push([/^[=+@\-＝＋＠－]/u.test(name)?"'"+name:name,bars,tracks,d<0?'下降':d>0?'提升':'持平',
    b.ref,b.pred,b.hit,a.pred,a.hit,...[b.f1,a.f1,d,beforeNear.f1,afterNear.f1].map(n=>(n*100).toFixed(2)),
    a.labeled,b.right,a.right,partial.ref,partial.pred,partial.hit,extra]);
}
const quote=x=>'"'+String(x).replaceAll('"','""')+'"';
writeFileSync(root+'段落识别逐曲对照.csv','\uFEFF'+table.map(row=>row.map(quote).join(',')).join('\r\n')+'\r\n');
console.log(rows.length,'songs exported');
