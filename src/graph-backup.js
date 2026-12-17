import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { validateSnapshot } from '../public/snapshot.js';
import { openCaptureStore } from './viewer-capture-store.js';

const digest = records => createHash('sha256').update(JSON.stringify(records)).digest('hex');

// Export one consistent view of the published graph. Do not copy prompts, holds,
// execution state, access grants, or the live database's machine-specific paths.
export function backupGraph(filename, directory, target) {
  const db = new DatabaseSync(filename, { readOnly:true });
  try {
    db.exec('BEGIN');
    const records = db.prepare('SELECT snapshot FROM projects WHERE directory=? ORDER BY id')
      .all(directory).map(({snapshot}) => validateSnapshot(JSON.parse(snapshot)));
    if (!records.length) throw new Error('没有可备份的图谱。');
    const history = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='conclusion_history'").get()
      ? db.prepare('SELECT h.* FROM conclusion_history h JOIN projects p ON p.id=h.topic WHERE p.directory=? ORDER BY h.topic,h.revision').all(directory) : [];
    const settings = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='suggestion_settings'").get()
      && db.prepare('SELECT enabled FROM suggestion_settings WHERE directory=?').get(directory);
    const suggestionsEnabled = settings?.enabled !== 0;
    const backup = { format:'idealoom-graph-v3', records, history, suggestionsEnabled,
      sha256:digest([records,history,suggestionsEnabled]) };
    writeFileSync(target, JSON.stringify(backup), {flag:'wx',mode:0o600});
    return {records:records.length, sha256:backup.sha256};
  } finally { db.close(); }
}

export function restoreGraph(file, root) {
  const {format,records,history=[],suggestionsEnabled,sha256} = JSON.parse(readFileSync(file,'utf8'));
  const valid = format==='idealoom-graph-v1' ? history.length===0 && sha256===digest(records)
    : format==='idealoom-graph-v2' ? sha256===digest([records,history])
    : format==='idealoom-graph-v3' && typeof suggestionsEnabled === 'boolean' && sha256===digest([records,history,suggestionsEnabled]);
  if (!valid || !Array.isArray(history) || !Array.isArray(records) || !records.length)
    throw new Error('备份格式或摘要无效。');
  const ids = new Set();
  for (const record of records) {
    validateSnapshot(record);
    if (ids.has(record.id)) throw new Error('重复的图谱标识。');
    ids.add(record.id);
    if (record.scope !== 'topic') record.status = 'disconnected';
    delete record.tokenUsage; // No billing ledger or historical connection is reactivated.
  }
  // Only create a brand new isolated directory. Never restore into a live profile.
  mkdirSync(root,{mode:0o700});
  const directory = join(root,'graph');
  const filename = join(root,'private','capture.sqlite');
  const store = openCaptureStore(filename);
  try {
    const db = new DatabaseSync(filename);
    try {
      db.exec('BEGIN IMMEDIATE');
      if (format==='idealoom-graph-v3') db.prepare('INSERT INTO suggestion_settings VALUES(?,?,0)')
        .run(directory,Number(suggestionsEnabled));
      const put = db.prepare('INSERT INTO projects(id,directory,snapshot) VALUES(?,?,?)');
      const enqueue = db.prepare('INSERT INTO pending_snapshots(id) VALUES(?)');
      for (const record of records) {
        put.run(record.id,directory,JSON.stringify(record));
        enqueue.run(record.id);
      }
      const insert = db.prepare('INSERT INTO conclusion_history(topic,revision,changed,previous,current,reason) VALUES(?,?,?,?,?,?)');
      for (const row of history) {
        if (!ids.has(row.topic)) throw new Error('历史指向未知主题。');
        insert.run(row.topic,row.revision,row.changed,row.previous,row.current,row.reason);
      }
      db.exec('COMMIT');
    } finally { db.close(); }
    store.flush(directory);
    for (const record of records) {
      const name = (record.scope ? 'loom-' : 'workspace-') + record.id + '.json';
      if (digest(JSON.parse(readFileSync(join(directory,name),'utf8'))) !== digest(record))
        throw new Error('恢复后快照核对失败。');
    }
    return {records:records.length, verified:true};
  } finally { store.close(); }
}
