// Optional macOS integration probe. No writes outside disposable profiles,
// no automatic approvals, no synthetic model calls or live conversations.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openCaptureStore } from '../src/viewer-capture-store.js';
import { loomConnection } from '../src/viewer-device.js';
import { desktopCore } from '../integrations/dsh-native/desktop-core.js';

const cli='/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh';
const pkg=resolve(process.argv[2]??'native/release/IdeaLoom.app','Contents/Resources');
const build=Number(execFileSync('/usr/bin/plutil',['-extract','CFBundleVersion','raw',resolve(pkg,'../Info.plist')]));
const id='deepseek-harness';
const {name,version:target}=JSON.parse(readFileSync(join(pkg,'plugin-versions.json')))[id];
const source=readFileSync(new URL('../artifacts/dsh-native-install-review-1.0.10-20261216/idealoom-deepseek-plugin.tgz',import.meta.url));
const digest=createHash('sha256').update(source).digest('hex');
const known=JSON.parse(readFileSync(join(pkg,'legacy-deepseek.json')));
assert.ok(known[digest]);
const original=process.env.HOME;

for (const linked of [false,true]) {
  const home=realpathSync(mkdtempSync(join(tmpdir(),'idealoom-dsh-verify-')));
  try {
    process.env.HOME=home;
    const dir=join(home,'.idealoom'),profile=join(home,'.dsh/profiles/desktop');
    const env={HOME:home,PATH:'/usr/bin:/bin',CI:'1',LANG:'en_US.UTF-8',TMPDIR:home};
    const invoke=(file,args,input)=>execFileSync(file,args,{env,cwd:home,input,timeout:75000});
    const archive=join(home,'prior.tgz');
    const folder=join(dir,'connect/deepseek',digest);
    mkdirSync(profile,{recursive:true});
    const config=join(profile,'package.json');
    writeFileSync(config,JSON.stringify({name:'dsh-profile-desktop',private:true,dsh:{profile:{bundles:[name]}}}));
    writeFileSync(archive,source);
    if(linked) {
      mkdirSync(folder,{recursive:true});
      invoke('/usr/bin/tar',['-xzf',archive,'-C',folder,'--strip-components=1']);
    }
    invoke(cli,['plugin','--profile','desktop','add','--offline','--ignore-scripts',linked?folder:archive]);
    const store=openCaptureStore(join(dir,'capture.sqlite'));
    const key=loomConnection(id);
    try { store.attach(key,join(home,'IdeaLoom')); } finally { store.close(); }
    const act=(action,deepSeekRunning=false)=>JSON.parse(invoke(process.execPath,[join(pkg,'topic-actions.mjs')],
      JSON.stringify({action,host:id,build,deepSeekRunning,id:key.id})));
    const before=readFileSync(config);
    assert.equal(act('plugin-versions').versions[id].installed,'1.0.10');
    assert.equal(act('maintain',true).result,'quit');
    if(linked) {
      const custom=join(folder,'custom.txt');
      writeFileSync(custom,'customized');
      assert.equal(act('maintain').result,'manual');
      rmSync(custom);
    }
    assert.deepEqual(readFileSync(config),before);
    const result=act('maintain');
    assert.equal(result.result,'updated');
    assert.equal(result.versions[id].installed,target);
    assert.equal(result.versions[id].shared,true);
    const installed=realpathSync(join(profile,'node_modules',name));
    assert.ok(await desktopCore(dir,id,installed));
    assert.equal(act('maintain').result,'ready');
    assert.equal(act('disconnect').removed,true);
    assert.equal(act('maintain').result,'inactive');
    console.log('PASS DeepSeek',linked?'directory':'archive','defer, upgrade, core activation and disconnect');
  } finally {
    if(original===undefined) delete process.env.HOME;
    else process.env.HOME=original;
    rmSync(home,{recursive:true,force:true});
  }
}
