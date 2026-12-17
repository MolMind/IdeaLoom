import { readFileSync,writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { unpackRegularFiles } from './build-deepseek-plugin.js';
import { harnessCatalog } from '../resources/harness-catalog.js';
import { adapterInfo,fileReader } from '../native/plugin-versions.mjs';
import assert from 'node:assert/strict';

import {coreDigest} from '../integrations/dsh-native/desktop-core.js';
const resources=process.argv[2];
const index={};
const minimumAdapter={codex:'0.1.9','deepseek-harness':'1.0.11','claude-code':'0.1.1','grok-build':'0.2.1'};
const core=coreDigest(fileReader(join(resources,'marketplace/plugins/idealoom/runtime')));
const hash = name=>createHash('sha256').update(readFileSync(name)).digest('hex');
for (const {id,packageName,packageVersion,artifact} of harnessCatalog.adapters) {
  let read;
  if(id==='deepseek-harness') {
    const files=unpackRegularFiles(readFileSync(join(resources,artifact)));
    read=key=>files.get('package/'+key);
  } else read=fileReader(join(resources,id==='codex'?'marketplace/plugins/idealoom':id+'/package'));
  const info=adapterInfo(id,read);
  assert.equal(info.name,packageName);
  assert.equal(info.version,packageVersion);
  for(const [part,path] of Object.entries({planner:'integrations/dsh-native/planner.js',store:'src/viewer-capture-store.js',snapshot:'integrations/dsh-native/snapshot.js'})) {
    assert.equal(info[part],hash(path),id+' stale '+part);
  }
  index[id]={...info,core,abi:1,coreVersion:'1.0.0',minimumAdapter:minimumAdapter[id]};
}
writeFileSync(process.argv[3],JSON.stringify(index));
