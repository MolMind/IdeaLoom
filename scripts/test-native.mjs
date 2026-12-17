import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { backupGraph } from '../src/graph-backup.js';

const root = mkdtempSync(join(tmpdir(),'idealoom-native-test-'));
try {
  const filename = join(root,'capture.sqlite');
  const db = new DatabaseSync(filename);
  const topic = 'a'.repeat(24);
  const time = new Date().toISOString();
  const card = {id:'trial',type:'方案',title:'分时预约',detail:'测试 ] "引文" 与 \\ 路径',
    position:{x:88,y:128},confirmation:'confirmed',source:{session:'example',turn:'1',from:'user',quote:'分时预约'}};
  const record = {format:'idealoom-canvas',version:1,id:topic,project:'测试',harness:'deepseek-harness',
    status:'connected',scope:'topic',connection:'b'.repeat(24),revision:2,updatedAt:time,links:[],
    canvas:{title:'隔离测试',summary:'改为预约',nodes:[card],relations:[]}};
  db.exec('CREATE TABLE projects(directory TEXT,id TEXT,snapshot TEXT); CREATE TABLE conclusion_history(topic TEXT,revision INTEGER,changed TEXT,previous TEXT,current TEXT,reason TEXT)');
  db.prepare('INSERT INTO projects VALUES(?,?,?)').run(root,topic,JSON.stringify(record));
  db.prepare('INSERT INTO conclusion_history VALUES(?,?,?,?,?,?)').run(topic,2,time,'{"summary":"旧版"}','{"summary":"新版"}','试行');
  db.close();
  const backup = join(root,'legacy.json');
  backupGraph(filename,root,backup);
  execFileSync(process.argv[2] ?? 'native/release/IdeaLoom.app/Contents/MacOS/IdeaLoom',
    ['--self-test','--fixture',backup,...process.argv.slice(3)], {stdio:'inherit',timeout:60000});
} finally {
  rmSync(root,{recursive:true,force:true});
}
