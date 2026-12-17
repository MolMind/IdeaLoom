import {test} from 'node:test';
import assert from 'node:assert/strict';
import {approvalState,trustedPair} from '../connect/restore-hooks.mjs';

test('restore requires both exact native IdeaLoom hooks and existing user trust',()=>{
  const root='/tmp/example';
  const pluginId='idealoom@idealoom-local';
  const pair=['userPromptSubmit','stop'].map((eventName,i)=>({
    eventName,enabled:i===1,trustStatus:'trusted',pluginId,handlerType:'command',
    sourcePath:root+'/hooks/hooks.json',command:'node "'+root+'/scripts/capture.mjs" hook',
    key:pluginId+':hooks/hooks.json:'+(i?'stop':'user_prompt_submit')+':0:0'
  }));
  const check=hooks=>trustedPair({data:[{hooks,errors:[]}]},root);
  assert.deepEqual(check(pair),pair);
  assert.throws(()=>check(pair.slice(1)));
  assert.throws(()=>check([...pair,pair[0]]));
  assert.throws(()=>check([...pair,{enabled:true,command:'node viewer-capture.js'}]));
  for(const change of [{isManaged:true},{trustStatus:'modified'},{trustStatus:'untrusted'},
    {command:'node other.js'},{pluginId:'other'},{key:'other'},{sourcePath:'/other'}])
    assert.throws(()=>check([{...pair[0],...change},pair[1]]));
});

test('approval requires the exact active pair and distinguishes review, disabled and unavailable', () => {
  const root='/tmp/idealoom-test';
  const pluginId='idealoom@idealoom-local';
  const hooks=['userPromptSubmit','stop'].map((eventName,i)=>({
    eventName,enabled:true,trustStatus:'trusted',pluginId,handlerType:'command',
    sourcePath:root+'/hooks/hooks.json',command:'node "'+root+'/scripts/capture.mjs" hook',
    key:pluginId+':hooks/hooks.json:'+(i?'stop':'user_prompt_submit')+':0:0'
  }));
  const read = (items, errors=[]) => approvalState({data:[{hooks:items,errors}]}, root);
  assert.equal(read(hooks), 'approved');
  assert.equal(read([]), 'inactive');
  assert.equal(read(hooks.slice(1)), 'unavailable');
  assert.equal(read(hooks,['rpc']), 'unavailable');
  assert.equal(read([...hooks,...hooks]), 'unavailable');
  for (const index of [0,1]) {
    const patch = fields=>read(hooks.map((h,i)=>i===index ? {...h,...fields} : h));
    assert.equal(patch({enabled:false}),'disabled');
    assert.equal(patch({trustStatus:'untrusted'}),'review');
    assert.equal(patch({trustStatus:'modified'}),'review');
    assert.equal(patch({trustStatus:undefined}),'unavailable');
    assert.equal(patch({sourcePath:'/another/path'}),'unavailable');
    assert.equal(patch({isManaged:true}),'unavailable');
  }
});
