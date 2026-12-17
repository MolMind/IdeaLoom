import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, renameSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {harnessCatalog} from '../resources/harness-catalog.js';

if(process.platform!=='darwin') throw new Error('请在装有 Xcode 命令行工具的 macOS 上构建 Connect。');
process.chdir(fileURLToPath(new URL('../',import.meta.url)));
const tmp=mkdtempSync(join(tmpdir(),'idealoom-connect-'));
const app=join(tmp,'IdeaLoom Connect.app'), contents=join(app,'Contents'), res=join(contents,'Resources');
const run=(file,...args)=>execFileSync(file,args,{stdio:'inherit'});
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
try {
  for(const folder of [res,join(contents,'MacOS'),join(res,'marketplace')])mkdirSync(folder,{recursive:true});
  cpSync('connect/Info.plist',join(contents,'Info.plist'));
  cpSync('connect/open-viewer.mjs',join(res,'open-viewer.mjs'));
  cpSync('connect/restore-hooks.mjs',join(res,'restore-hooks.mjs'));
  cpSync('connect/runner.mjs',join(res,'runner.mjs'));
  const sums=readFileSync('dist/SHA256SUMS','utf8');
  for(const name of [...harnessCatalog.adapters.map(a=>a.artifact),'harness-connect.mjs']){
    const path=join('dist',name);
    if(!sums.split('\n').includes(digest(readFileSync(path))+'  '+name))throw new Error('Checksum mismatch '+name);
    if(name===harnessCatalog.adapters.find(a=>a.id==='grok-build').artifact) {
      mkdirSync(join(res,'grok-build'));
      run('/usr/bin/tar','-xzf',path,'-C',join(res,'grok-build'));
    } else if(name===harnessCatalog.adapters.find(a=>a.id==='claude-code').artifact) {
      mkdirSync(join(res,'claude-code'));
      run('/usr/bin/tar','-xzf',path,'-C',join(res,'claude-code'));
    } else if(name.endsWith('.tar.gz'))run('/usr/bin/tar','-xzf',path,'-C',join(res,'marketplace'));
    else cpSync(path,join(res,name));
  }
  const files={};
  for(const file of readdirSync(res,{recursive:true,withFileTypes:true})){
    if(!file.isFile())continue;
    const path=join(file.parentPath,file.name);
    files[path.slice(res.length+1)]=digest(readFileSync(path));
  }
  writeFileSync(join(res,'bundle.json'),JSON.stringify({adapters:harnessCatalog.adapters,files,build:digest(JSON.stringify(files)).slice(0,16)}));
  const icons=join(tmp,'AppIcon.iconset');
  mkdirSync(icons);
  for(const size of [16,32,128,256,512]) for(const scale of [1,2]){
    const pixels=String(size*scale);
    execFileSync('/usr/bin/sips',['-z',pixels,pixels,'assets/IdeaLoom-1024.png','--out',join(icons,`icon_${size}x${size}${scale===2?'@2x':''}.png`)]);
  }
  run('/usr/bin/iconutil','-c','icns',icons,'-o',join(res,'AppIcon.icns'));
  // Status card UI + DeepSeek open/copy helpers. No AX UI automation in the default build.
  for(const arch of ['arm64','x86_64'])run('/usr/bin/swiftc','-target',arch+'-apple-macos13.0','-O',
    'connect/main.swift','connect/ConnectPanel.swift','connect/DeepSeekDraft.swift','-o',join(tmp,arch));
  run('/usr/bin/lipo','-create',join(tmp,'arm64'),join(tmp,'x86_64'),'-output',join(contents,'MacOS','IdeaLoomConnect'));
  run('/usr/bin/codesign','--force','--options','runtime','--sign',process.env.IDEALOOM_SIGN_IDENTITY || '-',app);
  run('/usr/bin/codesign','--verify','--strict',app);
  const zip='connect/release/idealoom-connect-mac.zip';
  run('/usr/bin/ditto','-c','-k','--keepParent',app,zip+'.tmp');
  renameSync(zip+'.tmp',zip);
} finally {rmSync(tmp,{recursive:true,force:true});}
