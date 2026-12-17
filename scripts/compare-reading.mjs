import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { arrangeReadingGraph, readingVocabulary } from '../resources/canvas-reading-layout.js';

const size = ([width,height]) => ({width,height});
const point = ([x,y]) => ({x,y});
function check({record,pins,name}, actual) {
  const nodes = record.canvas.nodes.map(n=>({...n,position:pins[n.id] && point(pins[n.id])}));
  const links = [...record.canvas.relations];
  for (const idea of record.suggestions ?? []) {
    if (!['pending','discussing'].includes(idea.status)) continue;
    nodes.push({id:idea.id,suggestion:idea,position:pins[idea.id] && point(pins[idea.id])});
    links.push({from:idea.anchor,to:idea.id,kind:'延伸',suggestion:true});
  }
  for (const [i,card] of record.canvas.nodes.entries()) {
    for(const field of ['id','title','type','detail','source','evidence','confirmation']) {
      assert.deepEqual(actual.cards[i][field],card[field],name+' '+field);
    }
  }
  const sizes = new Map(Object.entries(actual.sizes).map(([key,value])=>[key,size(value)]));
  const labels = new Map(links.map((link,i)=>{
    assert.equal(actual.lines[i].join(''),link.kind.replace(/[\r\n]/g,''),name+' complete label');
    return [link,{...size(actual.labels[i]),lines:actual.lines[i]}];
  }));
  const reading = arrangeReadingGraph(nodes,links,sizes,{labels,pinnedIds:new Set(Object.keys(pins))});
  const meta = ({reason,...rest})=>rest;
  assert.deepEqual(actual.nodes,Object.fromEntries([...reading.nodeMeta].map(([id,n])=>[id,meta(n)])),name+' node roles');
  assert.deepEqual(actual.edges,links.map(link=>meta(reading.edgeMeta.get(link))),name+' edge semantics');
  // Swift and Web share the semantic model. Native geometry additionally
  // reserves lanes, routes around obstacles, and preserves manual positions.
  const boxes = new Map(Object.entries(actual.positions).map(([id,[x,y]]) =>
    [id, {x,y,...sizes.get(id)}]));
  const overlaps = (a,b) => a.x < b.x+b.width && b.x < a.x+a.width &&
    a.y < b.y+b.height && b.y < a.y+a.height;
  assert.equal(boxes.size,nodes.length,name+' card count');
  const axes = new Map();
  for(const [id,box] of boxes){
    assert.ok(Number.isFinite(box.x) && Number.isFinite(box.y),name+' finite positions');
    if(pins[id]) assert.deepEqual(actual.positions[id],pins[id],name+' pin '+id);
    const meta=actual.nodes[id];
    if(!Object.keys(pins).length && meta.role==='main'){
      const y=box.y+box.height/2;
      if(axes.has(meta.groupId)) assert.equal(axes.get(meta.groupId),y,name+' main axis');
      axes.set(meta.groupId,y);
    }
    for(const [other,b] of boxes){
      if(id===other || (pins[id] && pins[other])) continue;
      assert.ok(!overlaps(box,b),name+' overlapping cards '+id+' '+other);
    }
  }
  function onBorder([x,y],b){
    return (x===b.x || x===b.x+b.width) && y>=b.y && y<=b.y+b.height ||
      (y===b.y || y===b.y+b.height) && x>=b.x && x<=b.x+b.width;
  }
  const occupied=[...boxes.values()];
  assert.equal(actual.routes.length,links.length,name+' complete routes');
  assert.equal(new Set(actual.routes.map(r=>r.index)).size,links.length,name+' unique routes');
  for(const {index,path,box,secondary} of actual.routes){
    const e=links[index], meta=actual.edges[index];
    if(meta.kind==='main') assert.equal(secondary,false,name+' primary path');
    if(!Object.keys(pins).length && ['branch','main'].includes(meta.kind) &&
       actual.nodes[meta.readingFrom].rank<actual.nodes[meta.readingTo].rank){
      assert.ok(boxes.get(meta.readingFrom).x < boxes.get(meta.readingTo).x,name+' rank order');
    }
    assert.ok(path.length>=2 && path.flat().every(Number.isFinite),name+' valid line');
    assert.ok(onBorder(path[0],boxes.get(e.from)) && onBorder(path.at(-1),boxes.get(e.to)),name+' arrow direction');
    for(let k=1;k<path.length;k++){
      const [x,y]=path[k-1],[u,v]=path[k];
      assert.ok(x===u || y===v,name+' orthogonal segment');
      for(const [id,card] of boxes){
        if(id===e.from || id===e.to) continue;
        const seg={x:Math.min(x,u),y:Math.min(y,v),width:Math.abs(x-u),height:Math.abs(y-v)};
        assert.ok(!overlaps(seg,card),name+' line '+index+' crosses '+id);
      }
    }
    if(!e.kind){assert.equal(box,undefined);continue;}
    const label={...point(box[0]),...size(box[1])};
    assert.deepEqual(box[1],actual.labels[index],name+' label size');
    assert.ok(occupied.every(b=>!overlaps(b,label)),name+' overlapping label '+index);
    occupied.push(label);
  }
  if(name.startsWith('dense-branch')){
    assert.ok(actual.routes.some(r=>r.secondary),name+' secondary links');
    const minY=Math.min(...Array.from(boxes.values(),p=>p.y));
    const maxY=Math.max(...Array.from(boxes.values(),p=>p.y+p.height));
    assert.ok(maxY-minY<1900,name+' compact branches');
    const axis=axes.values().next().value;
    const above=id=>boxes.get(String(id)).y<axis-80;
    for(const [a,b] of [[0,6],[6,9],[9,18],[14,13],[13,15],[25,24]]) {
      assert.equal(above(a),above(b),name+' stays on one side '+a+' '+b);
    }
    for(const suggestion of record.suggestions){
      const a=boxes.get(suggestion.anchor),b=boxes.get(suggestion.id);
      assert.ok(Math.hypot(a.x-b.x,a.y-b.y)<480,name+' adjacent suggestion');
    }
  }

}

export function compareReading(folder,records) {
  const cmd=join(folder,'compare-reading');
  const cwd=fileURLToPath(new URL('../',import.meta.url));
  execFileSync('swiftc',['-swift-version','5','native/Reading.swift','native/BranchLayout.swift','native/Routing.swift','native/EdgeRouter.swift','native/Graph.swift',
    'native/Migration.swift','scripts/compare-reading.swift','-o',cmd],{cwd,timeout:90000});
  writeFileSync(join(folder,'reading-vocabulary.json'),JSON.stringify(readingVocabulary()));
  const cases=records.map((record,i)=>({name:'replay-'+i,record,pins:{}}));
  const add=(name,kinds,relations,pins={},suggestions=[])=>{
    const nodes=kinds.map((type,i)=>({id:String(i),type,title:'布局 '+i,detail:''}));
    const edges=relations.map(([a,b,kind='导向'],i)=>({id:'e'+i,from:String(a),to:String(b),kind}));
    for (const reversed of [false,true]) cases.push({name:name+(reversed?'-reversed':''),pins,
      record:{id:'reading',harness:'isolated',suggestions,canvas:{title:name,summary:'',
        nodes:reversed?[...nodes].reverse():nodes,relations:reversed?[...edges].reverse():edges}}});
  };
  add('reverse',['方案','问题','决定','验证'],[[0,1,'回应'],[0,2],[3,2,'reportsVerificationOf']]);
  add('parallel',['问题','方向','备选方案','方案','决定'],[[0,1],[1,2],[0,3],[2,3,'另一方案'],[2,4],[3,4]]);
  add('cycle',['任务','问题','约束','风险','说明','结论'],[[0,1],[1,0],[1,1],[1,1,'复盘'],[2,0,'支持'],[3,2],[0,5],[1,5]]);
  add('siblings',['需求','决定','建议','建议','建议','建议','证据','约束'],[[0,1],[0,2],[0,3],[0,4],[0,5],[6,3],[7,6]],{'1':[80,80],'3':[80,320]});
  add('support',['依据','风险','参考','备注'],[[0,1,'支持'],[1,2,'共用状态规则'],[2,0,'限制']]);
  add('wrap',['question','proposal','decision'],[[0,1,'很长的关系说明，应该完整保留并换行。'.repeat(4)],[0,1,'two\nlines'],[1,2,'🧵'.repeat(30)],[0,2,'跨列']],{'0':[40,60],'1':[295,60]});
  const suggestion={id:'s',title:'试验',status:'pending',anchor:'0',reason:'依据',trial:'对照',trigger:{session:'a',turn:'1',from:'user',quote:'试试'}};
  add('idea',['决定'],[],{},[suggestion]);
  add('side',['决定','证据'],[[1,0,'支持']],{s:[-220,35]},[suggestion,{...suggestion,id:'t',status:'discussing'},{...suggestion,id:'z',status:'rejected'}]);
  add('auxiliary-idea',['问题','方案','依据'],[[0,1],[2,1,'支持']],{},[{...suggestion,anchor:'2'}]);
  add('manual-obstacle',['问题','方案','决定','任务'],[[0,1],[1,2],[0,2],[0,3]],{
    0:[0,0],1:[350,0],2:[700,0],3:[350,-150]
  });
  // Synthetic labels and stable ids on a skewed six-stage graph, with
  // several roots, forks, reversed relations, joins and five suggestions.
  add('dense-branch', Array(26).fill('方向'), [
    [0,1],[0,2],[3,2,'回应'],[0,4],[0,5],[0,6],[6,7],[6,8],[6,9],[11,10],[10,4],[11,3],
    [12,11],[14,13],[15,13,'回应'],[16,15],[17,10],[16,18],[9,18],[19,18],[20,17],[22,20],
    [21,10],[19,20],[19,21],[23,3,'一段跨越多列的关系说明文字'],[20,24],[25,24],[20,12]
  ],{},[3,16,17,21,20].map(id=>({...suggestion,id:'s'+id,anchor:String(id)})));
  // Seeded differential testing also covers conflicting stage merges and ties.
  let seed=1701;
  const pick=n=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)%n);
  for(let k=0;k<24;k++){
    const n=4+pick(11);
    add('mix-'+k,Array.from({length:n},()=>['问题','task','建议','决定','证据','验证','条件'][pick(7)]),
      Array.from({length:2*n},()=>[pick(n),pick(n),['回应','支持','导向','相关','alternative_to','next','说明'][pick(7)]]));
  }
  const outputs=JSON.parse(execFileSync(cmd,[],{input:JSON.stringify(cases),timeout:60000,maxBuffer:32*1024*1024}));
  assert.equal(outputs.length,cases.length);
  cases.forEach((input,i)=>check(input,outputs[i]));
  for(let i=records.length;i<cases.length;i+=2) {
    const a=outputs[i], b=outputs[i+1], name=cases[i].name;
    assert.deepEqual(a.positions,b.positions,name+' stable coordinates after shuffling');
    const keyed=(output,record)=>Object.fromEntries(output.routes.map(({index,...route})=>{
      const key=record.canvas.relations[index]?.id ?? 'idea-'+index;
      return [key,route];
    }));
    assert.deepEqual(keyed(a,cases[i].record),keyed(b,cases[i+1].record),name+' stable routing');
  }
  return cases.length;
}
