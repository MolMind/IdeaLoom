import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync,readFileSync,symlinkSync } from 'node:fs';
import { dirname,join } from 'node:path';
import { tmpdir } from 'node:os';
import { adapterInfo,compareAdapter,inspectVersions } from '../native/plugin-versions.mjs';
import { harnessCatalog } from '../resources/harness-catalog.js';

const codex=harnessCatalog.adapters.find(a=>a.id==='codex');
const manifest=JSON.parse(readFileSync(new URL('../integrations/codex/plugin.json',import.meta.url)));
const expected=adapterInfo('codex',name=>name==='plugin.json'?JSON.stringify(manifest):name);

test('插件版本与采集指纹独立，较新版本不会被提示降级',()=>{
  assert.equal(manifest.version,codex.packageVersion);
  assert.equal(compareAdapter(expected,expected).status,'current');
  assert.equal(compareAdapter(expected,{...expected,version:'0.1.10'}).status,'newer');
  assert.equal(compareAdapter(expected,{...expected,version:'0.1.7'}).status,'older');
  for(const part of ['planner','store','snapshot','capture']){
    const info=compareAdapter(expected,{...expected,[part]:'different'});
    assert.equal(info.status,'different');
    assert.deepEqual(info.changes,[part]);
  }
  assert.throws(()=>compareAdapter(expected,{...expected,name:'other'}));
});

test('只读核验已激活的 Codex 路径，不运行插件、写入队列或读取异常链接',t=>{
  const home=realpathSync(mkdtempSync(join(tmpdir(),'idealoom-installed-')));
  t.after(()=>rmSync(home,{force:true,recursive:true}));
  const root=join(home,'.codex/plugins/cache/idealoom-local/idealoom/0.1.7');
  const state=join(home,'.idealoom/codex-plugin.json');
  const put=(file,data)=>{mkdirSync(dirname(file),{recursive:true});writeFileSync(file,data)};
  const read=()=>inspectVersions(home,{codex:expected}).codex;
  assert.equal(read(),undefined);
  const activation=JSON.stringify({root,enabled:true});
  put(state,activation);
  assert.equal(read().status,'unknown');
  adapterInfo('codex',name=>{
    const data=name==='plugin.json'?JSON.stringify({...manifest,version:'0.1.7'}):name;
    put(join(root,name),data);
    return data;
  });
  assert.deepEqual(read(),{status:'older',installed:'0.1.7',target:codex.packageVersion,changes:['capture']});
  const planner=join(root,'runtime/integrations/dsh-native/planner.js');
  put(planner,'throw Error("never run")');
  assert.deepEqual(read().changes,['planner','capture']);
  rmSync(planner);symlinkSync(state,planner);
  assert.equal(read().status,'unknown');
  assert.equal(readFileSync(state,'utf8'),activation);
  put(state,JSON.stringify({enabled:false,root}));
  assert.equal(read(),undefined);
});

test('DeepSeek 只比较处理模块，网页换肤不产生升级提示',()=>{
  const info=(store='store',web='one')=>adapterInfo('deepseek-harness',name=>{
    if(name==='package.json')return JSON.stringify({name:'@local/idealoom-dsh-native',version:'1.0.10'});
    if(name==='runtime/harness-connect.mjs')return 'const files = '+JSON.stringify({'src/viewer-capture-store.js':store,
      'src/harness-connect.js':'publish','integrations/dsh-native/snapshot.js':'schema','web/index.html':web})+';\n';
    return name;
  });
  assert.equal(compareAdapter(info(),info('store','two')).status,'current');
  assert.deepEqual(compareAdapter(info(),info('changed')).changes,['store']);
});
