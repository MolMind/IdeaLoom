import assert from 'node:assert/strict';
import test from 'node:test';
import { report } from '../scripts/continuity-report.js';

test('小样本、未知用量与事故独立计数，拒绝正文及重复编号',()=>{
  const days=[{day:'2026-12-13',seconds:42}];
  const row={day:days[0].day,id:'case1',host:'codex',from:'deepseek-harness',advanced:true,hit:true,ms:7,chars:100};
  const r=report({days,cases:[row]});
  assert.equal(r.overall.knownTokens,null);
  assert.equal(r.overall.missingTokens,1);
  assert.equal(r.overall.hit.result,'样本不足');
  assert.equal(r.decision,'继续观察');
  assert.equal(report({days,cases:[{...row,incident:true}]}).decision,'停止受影响路径');
  assert.throws(()=>report({days,cases:[row,row]}));
  assert.throws(()=>report({days,cases:[{...row,prompt:'private'}]}));
});

test('两周双向样本按宿主计算比例，单侧失误不能被另一侧掩盖',()=>{
  const days=[{day:'2026-12-01',seconds:10},{day:'2026-12-14',seconds:20}];
  const cases=[];
  for(const [i,host] of ['codex','deepseek-harness'].entries()) {
    const from=i?'codex':'deepseek-harness';
    for(let n=0;n<20;n++) {
      const row={day:days[i].day,host,from};
      cases.push({...row,id:host+n,hit:true,advanced:true,ms:n,chars:200,tokens:50,retained:true},
        {...row,id:'skip'+host+n,falseSave:false});
    }
  }
  const r=report({days,cases});
  assert.equal(r.decision,'进入人工复核');
  assert.equal(r.overall.p95ms,18);
  for (const x of cases.slice(0,6)) if ('retained' in x) x.retained=false;
  assert.equal(report({days,cases}).decision,'继续观察');
});
