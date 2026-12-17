import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const hosts = ['codex','deepseek-harness'];
const metrics = {retained:0.9, falseSave:0.1, hit:0.85};
const flags = [...Object.keys(metrics),'advanced','discovery','wrongSelection','incident'];
const fields = new Set(['id','day','host','from','ms','tokens','chars',...flags]);
const numeric = x => Number.isSafeInteger(x) && x>=0;
const invalid = () => { throw new Error('试用记录格式不正确，请检查脱敏字段、唯一编号、日期和计数。'); };

function summarize(rows) {
  const scores = {};
  for (const [name,threshold] of Object.entries(metrics)) {
    const total = rows.filter(r => name in r).length;
    const count = rows.filter(r => r[name]).length;
    const pass = name === 'falseSave' ? count/total <= threshold : count/total >= threshold;
    scores[name] = {count,total,result:total<20?'样本不足':pass?'达标':'未达标'};
  }
  const queries = rows.filter(r=>r.ms!==undefined);
  const times = queries.map(r=>r.ms).sort((a,b)=>a-b);
  const percentile = p => times[Math.ceil(times.length*p)-1] ?? null;
  const known = queries.filter(r=>numeric(r.tokens));
  return {...scores, advanced:rows.filter(r=>r.advanced).length,discovery:rows.filter(r=>r.discovery).length,
    wrongSelections:rows.filter(r=>r.wrongSelection).length,incidents:rows.filter(r=>r.incident).length,
    queries:queries.length, p50ms:percentile(0.5), p95ms:percentile(0.95),
    chars:queries.reduce((n,r)=>n+r.chars,0), missingTokens:queries.length-known.length,
    knownTokens:known.length ? known.reduce((n,r)=>n+r.tokens,0) : null};
}

export function report({days,cases}) {
  if (!Array.isArray(days) || !Array.isArray(cases)) invalid();
  const dates=new Set(), ids=new Set();
  let seconds=0;
  for (const row of days) {
    if (!row || Object.keys(row).some(k=>!['day','seconds'].includes(k)) || !numeric(row.seconds)
      || !/^\d{4}-\d{2}-\d{2}$/.test(row.day) || dates.has(row.day)
      || !Number.isFinite(Date.parse(row.day)) || new Date(row.day).toISOString().slice(0,10)!==row.day) invalid();
    dates.add(row.day);
    seconds+=row.seconds;
  }
  for (const r of cases) {
    if (!r || Object.keys(r).some(k=>!fields.has(k)) || typeof r.id!=='string' || !/^[a-z0-9_-]{1,40}$/i.test(r.id)
      || ids.has(r.id) || !dates.has(r.day) || !hosts.includes(r.host) || ('from' in r && !hosts.includes(r.from))
      || flags.some(k=>k in r && typeof r[k]!=='boolean') || ('retained' in r && 'falseSave' in r)
      || (r.advanced && (!r.hit || !r.from)) || (('hit' in r || 'wrongSelection' in r || 'tokens' in r || 'ms' in r || 'chars' in r)
        && (!numeric(r.ms) || !numeric(r.chars) || (r.tokens!=null && !numeric(r.tokens))))) invalid();
    ids.add(r.id);
  }
  const overall=summarize(cases);
  const byHost=Object.fromEntries(hosts.map(h=>[h,summarize(cases.filter(r=>r.host===h))]));
  const directions=hosts.flatMap(from=>hosts.map(to=>({from,to,...summarize(cases.filter(r=>r.from===from && r.host===to))})));
  const sorted=[...dates].sort();
  const span=dates.size ? (Date.parse(sorted.at(-1))-Date.parse(sorted[0]))/86400000+1 : 0;
  const gaps=[];
  if (span<14) gaps.push('观察未满两周');
  if (!dates.size || seconds/dates.size>=120) gaps.push('整理负担未达标或缺失');
  if (overall.advanced<10 || directions.some(d=>d.from!==d.to && !d.advanced)) gaps.push('接续次数或双向覆盖不足');
  for (const [h,summary] of Object.entries(byHost)) {
    for (const k of Object.keys(metrics)) if (summary[k].result!=='达标') gaps.push(h+' '+k+' '+summary[k].result);
  }
  return {activeDays:dates.size,spanDays:span,secondsPerDay:dates.size?seconds/dates.size:null,
    overall,byHost,directions,gaps,decision:overall.incidents?'停止受影响路径':gaps.length?'继续观察':'进入人工复核'};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try { console.log(JSON.stringify(report(JSON.parse(readFileSync(process.argv[2],'utf8'))),null,2)); }
  catch { console.error('无法生成报告，请核对本机试用文件及字段。'); process.exitCode=1; }
}
