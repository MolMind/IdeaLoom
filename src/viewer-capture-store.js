import { createHash, randomUUID } from 'node:crypto';
import { constants, closeSync, fstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { normalizeRequestUsage, snapshotLimit, suggestionLevels, validSource, validateSnapshot } from '../public/snapshot.js';

const timestamp = () => new Date().toISOString();
const holdLifetime = 7 * 86_400_000;
const key = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(value);
const topicKey = value => typeof value === 'string' && /^[a-f0-9]{24}$/.test(value);
const text = (value, max) => typeof value === 'string' && value.trim() && value.length <= max;
const list = (value, max, valid) => Array.isArray(value) && value.length <= max && value.every(valid);
const evidenceKey = ({session, turn, from, quote}) => JSON.stringify([session, turn, from, quote]);
const retentionConflict = message => Object.assign(new Error(message), {code: 'RETENTION_CONFLICT'});
const suggestionKey = value => value.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu,'');
const suggestionSettingsSchema = `CREATE TABLE IF NOT EXISTS suggestion_settings (
  directory TEXT PRIMARY KEY, enabled INTEGER NOT NULL, version INTEGER NOT NULL)`;

function settingsFor(db, directory) {
  const row = db.prepare('SELECT enabled,version FROM suggestion_settings WHERE directory=?').get(resolve(directory));
  return row ? {enabled:Boolean(row.enabled),version:row.version} : {enabled:true,version:0};
}

// A settings read never opens the capture queue or touches connections and holds.
export function suggestionSettings(filename, directory, update) {
  if (update) mkdirSync(dirname(filename),{recursive:true,mode:0o700});
  const db = new DatabaseSync(filename,{readOnly:!update});
  try {
    if (!update) return db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='suggestion_settings'").get()
      ? settingsFor(db,directory) : {enabled:true,version:0};
    if (typeof update.enabled !== 'boolean' || !Number.isSafeInteger(update.version) || update.version < 0)
      throw Object.assign(new Error('设置值无效。'), {status:400});
    db.exec('PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE; ' + suggestionSettingsSchema);
    const prior = settingsFor(db,directory);
    if (prior.version !== update.version) throw Object.assign(new Error('设置已更新。'), {status:409});
    db.prepare('INSERT OR REPLACE INTO suggestion_settings VALUES(?,?,?)')
      .run(resolve(directory),Number(update.enabled),prior.version+1);
    db.exec('COMMIT');
    return {enabled:update.enabled,version:prior.version+1};
  } finally { db.close(); }
}

const historySchema = `
    CREATE TABLE IF NOT EXISTS conclusion_history (
      topic TEXT NOT NULL, revision INTEGER NOT NULL, changed TEXT NOT NULL,
      previous TEXT NOT NULL, current TEXT NOT NULL, reason TEXT,
      PRIMARY KEY(topic,revision)
    );
    -- Track the published change inside the writer's transaction, including older connectors.
    CREATE TRIGGER IF NOT EXISTS track_conclusions AFTER UPDATE OF snapshot ON projects
    WHEN json_extract(NEW.snapshot,'$.scope')='topic'
      AND json_extract(NEW.snapshot,'$.revision') > json_extract(OLD.snapshot,'$.revision')
      AND json_extract(NEW.snapshot,'$.topicRemoved') IS NOT 1
      AND (json_extract(OLD.snapshot,'$.canvas.summary') IS NOT json_extract(NEW.snapshot,'$.canvas.summary')
       OR json_extract(OLD.snapshot,'$.canvas.nodes') IS NOT json_extract(NEW.snapshot,'$.canvas.nodes'))
    BEGIN
      INSERT INTO conclusion_history(topic,revision,changed,previous,current)
      VALUES(NEW.id,json_extract(NEW.snapshot,'$.revision'),json_extract(NEW.snapshot,'$.updatedAt'),
        json_object('summary',json_extract(OLD.snapshot,'$.canvas.summary'),'cards',
          json((SELECT json_group_array(json_object('id',value->>'id','title',value->>'title',
            'detail',value->>'detail','confirmation',value->>'confirmation'))
           FROM json_each(OLD.snapshot,'$.canvas.nodes')))),
        json_object('summary',json_extract(NEW.snapshot,'$.canvas.summary'),'cards',
          json((SELECT json_group_array(json_object('id',value->>'id','title',value->>'title',
            'detail',value->>'detail','confirmation',value->>'confirmation'))
           FROM json_each(NEW.snapshot,'$.canvas.nodes')))));
      DELETE FROM conclusion_history WHERE topic=NEW.id AND revision=json_extract(NEW.snapshot,'$.revision') AND previous=current;
    END;
    CREATE TRIGGER IF NOT EXISTS forget_conclusions AFTER UPDATE OF snapshot ON projects
    WHEN json_extract(NEW.snapshot,'$.topicRemoved')=1
    BEGIN DELETE FROM conclusion_history WHERE topic=NEW.id; END;
`;

// Existing connectors can keep writing through their original code. Install only
// the history schema here, without any queue cleanup or connection changes.
export function enableHistory(filename, directory) {
  const db = new DatabaseSync(filename);
  try {
    db.exec('BEGIN IMMEDIATE');
    if (!db.prepare("SELECT 1 FROM projects WHERE directory=? AND json_extract(snapshot,'$.scope')='topic'").get(directory))
      throw new Error('找不到本机主题。');
    db.exec(historySchema);
    db.exec('COMMIT');
  } finally { db.close(); }
}

export function openCaptureStore(filename) {
  mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    PRAGMA secure_delete = ON;
    ` + suggestionSettingsSchema + `;
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY, directory TEXT NOT NULL, snapshot TEXT NOT NULL
    );
    ${historySchema}
    CREATE TABLE IF NOT EXISTS turns (
      project TEXT NOT NULL, session TEXT NOT NULL, turn TEXT NOT NULL,
      prompt TEXT, answer TEXT, model TEXT,
      updated INTEGER NOT NULL, ready INTEGER NOT NULL DEFAULT 0, claim TEXT,
      lease INTEGER NOT NULL DEFAULT 0, completed INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (project, session, turn)
    );
    CREATE INDEX IF NOT EXISTS turn_queue ON turns(project, completed, updated);
    CREATE TABLE IF NOT EXISTS pending_snapshots (id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS retention_holds (
      connection TEXT NOT NULL, session TEXT NOT NULL, id TEXT NOT NULL, payload TEXT NOT NULL,
      expires INTEGER NOT NULL, PRIMARY KEY (connection, session, id)
    );
    CREATE INDEX IF NOT EXISTS retention_expiry ON retention_holds(expires);
    -- Embedded older adapters also open this database. Protect the canvas even
    -- when a pre-archive runtime tries to replace the entire snapshot.
    CREATE TRIGGER IF NOT EXISTS preserve_archived_canvas BEFORE UPDATE OF snapshot ON projects
    WHEN json_extract(OLD.snapshot,'$.archived') = 1 AND (
      json_type(NEW.snapshot,'$.archived') IS NULL OR
      json_remove(json_extract(OLD.snapshot,'$.canvas'),'$.title') IS NOT json_remove(json_extract(NEW.snapshot,'$.canvas'),'$.title') OR
      (json_extract(OLD.snapshot,'$.canvas.title') IS NOT json_extract(NEW.snapshot,'$.canvas.title') AND
       json_extract(NEW.snapshot,'$.topicTitle') IS NOT json_extract(NEW.snapshot,'$.canvas.title')))
    BEGIN SELECT RAISE(ABORT, '已归档主题被冻结。'); END;
    CREATE TRIGGER IF NOT EXISTS preserve_archived_links BEFORE UPDATE OF snapshot ON projects
    WHEN json_extract(OLD.snapshot,'$.links') IS NOT json_extract(NEW.snapshot,'$.links') AND EXISTS (
      SELECT 1 FROM json_each(OLD.snapshot,'$.links') old_link
      JOIN projects target ON target.id = json_extract(old_link.value,'$.to')
      WHERE COALESCE(json_extract(target.snapshot,'$.topicRemoved'),0) = 0
      AND (json_extract(OLD.snapshot,'$.archived') = 1 OR json_extract(target.snapshot,'$.archived') = 1)
      AND NOT EXISTS (SELECT 1 FROM json_each(NEW.snapshot,'$.links') new_link
        WHERE json_extract(new_link.value,'$.to') = target.id AND
        json_extract(new_link.value,'$.kind') = json_extract(old_link.value,'$.kind')))
    BEGIN SELECT RAISE(ABORT, '已归档主题的概览关联仅可新增。'); END;
    CREATE TABLE IF NOT EXISTS published_batches (
      connection TEXT NOT NULL, hash TEXT NOT NULL, topic_ids TEXT NOT NULL, PRIMARY KEY (connection, hash)
    );
    CREATE INDEX IF NOT EXISTS snapshot_scope ON projects(json_extract(snapshot, '$.scope'));
    CREATE TABLE IF NOT EXISTS usage_requests (
      connection TEXT NOT NULL, request TEXT NOT NULL, known INTEGER NOT NULL,
      input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, cached_input_tokens INTEGER NOT NULL,
      created TEXT NOT NULL, updated TEXT NOT NULL, PRIMARY KEY (connection, request)
    );
  `);
  db.prepare('DELETE FROM retention_holds WHERE expires <= ?').run(Date.now());

  function transaction(action) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function state(id) {
    const row = db.prepare('SELECT directory, snapshot FROM projects WHERE id = ?').get(id);
    return row && { directory: row.directory, snapshot: JSON.parse(row.snapshot) };
  }

  function update(id, snapshot) {
    validateSnapshot(snapshot);
    const data = JSON.stringify(snapshot);
    if (Buffer.byteLength(data) > snapshotLimit) throw new Error('画布超过本机快照大小上限。');
    db.prepare('UPDATE projects SET snapshot = ? WHERE id = ?').run(data, id);
  }

  function clear(project, claim) {
    db.prepare(`UPDATE turns SET completed = 1, claim = NULL, prompt = NULL, answer = NULL, model = NULL
      WHERE project = ? AND claim = ?`).run(project, claim);
  }

  function markPending(id) {
    db.prepare('INSERT OR IGNORE INTO pending_snapshots VALUES (?)').run(id);
  }

  // Capture progress must not wait on organize/publish success.
  function advanceHarnessCapture(project, next) {
    const record = state(project);
    // Topic snapshots never carry connection progress; missing scope is legacy harness.
    if (!record || record.snapshot.scope === 'topic') return;
    const snapshot = record.snapshot;
    if (snapshot.saveMode === 'manual' || snapshot.status === 'disconnected') return;
    const status = snapshot.status;
    if (next === 'capturing') {
      if (!['configured', 'organize_failed', 'error'].includes(status)) return;
    } else if (next === 'captured') {
      if (status === 'connected' || status === 'captured') return;
      if (!['configured', 'capturing', 'organize_failed', 'error'].includes(status)) return;
    } else if (next === 'organize_failed') {
      if (!['capturing', 'captured', 'connected', 'organize_failed'].includes(status)) return;
    } else return;
    update(project, { ...snapshot, status: next, updatedAt: timestamp() });
    markPending(project);
  }

  function put(snapshot, directory) {
    validateSnapshot(snapshot);
    const json = JSON.stringify(snapshot);
    if (Buffer.byteLength(json) >= snapshotLimit) throw new Error('画布超过本机快照大小上限。');
    db.prepare(`INSERT INTO projects VALUES (?, ?, ?) ON CONFLICT(id)
      DO UPDATE SET directory = excluded.directory, snapshot = excluded.snapshot`).run(snapshot.id, directory, json);
    markPending(snapshot.id);
  }

  function writeSnapshot(id) {
    const row = state(id);
    if (!row) return;
    const target = join(row.directory, `${row.snapshot.scope ? 'loom' : 'workspace'}-${id}.json`);
    const temporary = join(row.directory, `.${id}-${randomUUID()}.tmp`);
    mkdirSync(row.directory, { recursive: true, mode: 0o700 });
    try {
      writeFileSync(temporary, JSON.stringify(row.snapshot) + '\n', { flag: 'wx', mode: 0o600 });
      renameSync(temporary, target);
    } finally {
      rmSync(temporary, { force: true });
    }
  }

  function topics(directory) {
    return db.prepare(`SELECT snapshot FROM projects WHERE directory = ? AND (json_extract(snapshot, '$.scope') = 'topic'
      OR (json_extract(snapshot, '$.scope') IS NULL AND (json_extract(snapshot, '$.archived') = 1 OR json_type(snapshot, '$.links') = 'array')))`)
      .all(directory).map(row => JSON.parse(row.snapshot)).filter(snapshot => !snapshot.topicRemoved);
  }

  function canReference(reader, owner, directory) {
    if (reader === owner) return true;
    if (!owner || !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='recall_grants'").get()) return false;
    if (!db.prepare('SELECT 1 FROM recall_grants WHERE reader=? AND owner=?').get(reader,owner)) return false;
    return [reader,owner].every(id => {
      const record = state(id);
      return record?.directory === directory && record.snapshot.scope === 'harness' && record.snapshot.status === 'connected'
        && record.snapshot.saveMode !== 'manual' && !record.snapshot.removed;
    });
  }

  function sessionHolds(connection, session) {
    if (!key(session)) throw new Error('会话标识无效。');
    db.prepare('DELETE FROM retention_holds WHERE expires <= ?').run(Date.now());
    // All holds have the same lifetime. For equal cue matches, prefer the
    // most recent substantive update over the arbitrary hash of an event.
    return db.prepare('SELECT payload FROM retention_holds WHERE connection = ? AND session = ? ORDER BY expires DESC, rowid DESC')
      .all(connection, session).map(row => JSON.parse(row.payload));
  }

  const holdRevision = holds => createHash('sha256').update(JSON.stringify(holds)).digest('hex');

  function changeRetention(connection, directory, turn, changes, job) {
    const { session, holds = [], clearHolds = [] } = turn;
    if (!key(session) || !key(turn.turn) || (job && (job.session !== session || job.turn !== turn.turn))) {
      throw new Error('留存计划需要对应的真实轮次。');
    }
    const existing = sessionHolds(connection, session);
    if ((changes.length || holds.length || clearHolds.length) && turn.holdRevision !== undefined
      && turn.holdRevision !== holdRevision(existing)) throw retentionConflict('暂候已更新，请重新读取。');
    if (!list(holds, 12, h => h && key(h.id) && text(h.clue, 500) && text(h.gap, 500)
      && list(h.cues, 12, cue => text(cue, 100)) && list(h.topicIds, 8, topicKey)
      && list(h.evidence, 8, validSource) && h.evidence.length)
      || !list(clearHolds, 24, key) || new Set([...holds.map(h => h.id), ...clearHolds]).size !== holds.length + clearHolds.length) {
      throw new Error('暂候变更无效。');
    }
    const known = new Set(existing.flatMap(h => h.evidence.map(evidenceKey)));
    let loaded = false;
    function verify(source) {
      if (!validSource(source)) throw new Error('引用格式无效。');
      if (source.session === session && source.turn === turn.turn) {
        if (job && !(source.from === 'user' ? job.prompt : job.answer)?.includes(source.quote)) throw new Error('本轮引文无法核验。');
        return;
      }
      if (!known.has(evidenceKey(source)) && !loaded) {
        for (const t of topics(directory)) {
          if (t.archived) continue;
          for (const node of t.canvas.nodes) for (const s of [node.source, ...(node.evidence ?? [])]) known.add(evidenceKey(s));
        }
        loaded = true;
      }
      if (!known.has(evidenceKey(source))) throw new Error('跨轮证据需要来自已保留的卡片或本会话暂候。');
    }
    for (const change of changes) for (const node of change.canvas?.nodes ?? []) {
      for (const s of node.evidence ?? []) verify(s);
    }
    const old = new Map(existing.map(h => [h.id, h]));
    for (const id of clearHolds) {
      if (!old.has(id)) throw retentionConflict('暂候不存在或已经到期，请重新读取。');
      db.prepare('DELETE FROM retention_holds WHERE connection = ? AND session = ? AND id = ?').run(connection, session, id);
    }
    for (const h of holds) {
      if (h.topicIds.some(id => {
        const t = state(id);
        return t?.directory !== directory || !t.snapshot.canvas || t.snapshot.topicRemoved;
      })) throw retentionConflict('暂候关联的主题无效。');
      h.evidence.forEach(verify);
      const evidence = h.evidence.map(({session, turn, from, quote}) => ({session, turn, from, quote}));
      const item = { id: h.id, clue: h.clue, gap: h.gap, cues: [...new Set(h.cues)], topicIds: [...new Set(h.topicIds)], evidence };
      const prior = old.get(h.id);
      const payload = JSON.stringify(item);
      if (prior && payload === JSON.stringify(prior)) continue;
      const thisTurn = evidence.filter(s => s.session === session && s.turn === turn.turn);
      if (!thisTurn.length) throw new Error('暂候需有本轮新增的依据。');
      // Repeating an old statement in another turn is not substantive progress.
      if (prior && prior.gap === item.gap && prior.clue === item.clue
        && thisTurn.every(s => prior.evidence.some(p => p.from === s.from && p.quote === s.quote))) continue;
      db.prepare(`INSERT INTO retention_holds VALUES (?, ?, ?, ?, ?) ON CONFLICT(connection, session, id)
        DO UPDATE SET payload=excluded.payload, expires=excluded.expires`).run(connection, session, item.id, payload, Date.now() + holdLifetime);
    }
  }

  function addOverviewLink(connection, directory, {from, to, kind}) {
    if (!topicKey(from) || !topicKey(to) || from === to || !text(kind, 60)) throw new Error('概览关联格式无效。');
    const source = state(from), target = state(to);
    if ([source, target].some(t => t?.directory !== directory || !t.snapshot.canvas || t.snapshot.topicRemoved)) {
      throw new Error('概览关联需要同一图谱的两个主题。');
    }
    if (!source.snapshot.archived && source.snapshot.connection !== connection) throw new Error('只能从可写主题或已归档主题新增概览关联。');
    const links = source.snapshot.links ?? [];
    const prior = links.find(l => l.to === to);
    if (prior?.kind === kind) return source.snapshot;
    if (prior) throw Object.assign(new Error('概览关联已存在，不能替换其含义。'), {code: 'OVERVIEW_CONFLICT'});
    if (links.length >= 24) throw new Error('主题概览关联已达上限。');
    const next = {...source.snapshot, links: [...links, {to, kind}],
      revision: source.snapshot.revision + 1, updatedAt: timestamp()};
    put(next, directory);
    return next;
  }

  function topicError(status, message, topic) {
    return Object.assign(new Error(message), { status, topic });
  }

  function editTopic(id, directory, baseRevision, action, title) {
    if (!/^[a-f0-9]{24}$/.test(id) || !Number.isSafeInteger(baseRevision) || baseRevision < 1) {
      throw topicError(400, '主题 ID 或修订格式无效。');
    }
    if (!['rename', 'remove', 'archive', 'unarchive', 'pin', 'unpin'].includes(action)) throw topicError(400, '不支持此主题操作。');
    if (action === 'rename' && !text(title, 140)) {
      throw topicError(400, '主题标题需为 1 至 140 字符。');
    }
    return transaction(() => {
      let current = state(id);
      // Older viewers can have display-only snapshots. Adopt only the exact local,
      // regular snapshot, never a symlink or a database record from another graph.
      if (!current) {
        for (const prefix of ['workspace', 'loom']) {
          let fd;
          try {
            fd = openSync(join(directory, `${prefix}-${id}.json`), constants.O_RDONLY | constants.O_NOFOLLOW);
            const stat = fstatSync(fd);
            if (!stat.isFile() || stat.size > snapshotLimit) throw topicError(400, '主题快照无效。');
            const snapshot = validateSnapshot(JSON.parse(readFileSync(fd, 'utf8')));
            if (snapshot.id !== id) throw topicError(400, '主题快照无效。');
            put(snapshot, directory);
            current = state(id);
            break;
          } catch (error) {
            if (error.code !== 'ENOENT') throw topicError(400, '主题快照无效。');
          } finally { if (fd !== undefined) closeSync(fd); }
        }
      }
      if (!current || resolve(current.directory) !== resolve(directory) || !current.snapshot.canvas
        || current.snapshot.scope === 'harness' || current.snapshot.topicRemoved) {
        throw topicError(404, '主题不存在或不属于当前图谱。');
      }
      const previous = current.snapshot;
      if (previous.revision !== baseRevision) throw topicError(409, '修订已更新，请重新读取后重试。', previous);
      const now = timestamp();
      const next = { ...previous, revision: previous.revision + 1, updatedAt: now };
      if (action === 'remove') next.topicRemoved = true;
      if (action === 'rename') {
        next.topicTitle = title.trim();
        next.canvas = { ...previous.canvas, title: next.topicTitle };
        if (previous.scope === 'topic') next.project = next.topicTitle;
        next.canvasUpdatedAt = now;
      }
      if (action === 'archive' || action === 'unarchive') {
        next.archived = action === 'archive';
        if (next.archived) next.pinned = false;
      }
      if (action === 'pin' || action === 'unpin') {
        if (previous.archived && action === 'pin') throw topicError(409, '请先将主题移出归档。', previous);
        next.pinned = action === 'pin';
      }
      put(next, current.directory);
      if (action === 'remove') {
        // Do not leave routing plans with links they can no longer publish.
        for (const topic of topics(current.directory)) {
          const links = (topic.links ?? []).filter(link => link.to !== id);
          if (links.length !== (topic.links?.length ?? 0)) put({ ...topic, links,
            revision: topic.revision + 1, updatedAt: now }, current.directory);
        }
      }
      return next;
    });
  }

  // Only the owner may publish. Cross-topic references point at real cards,
  // never at model output from a previous round or a stale, revoked preview.
  function proposalBasis(topic, proposal, directory, context) {
    const refs = [];
    if (!list(proposal.basis,5,r => r && key(r.node) && (r.topic === null || topicKey(r.topic)))) return;
    for (const ref of proposal.basis) {
      const local = ref.topic === null;
      const record = local ? {directory,snapshot:topic} : state(ref.topic);
      const target = record?.snapshot;
      if (record?.directory !== directory || target?.scope !== 'topic' || target.archived || target.topicRemoved
        || !canReference(topic.connection,target.connection,directory)
        || (!local && (context.changing.has(ref.topic) || target.revision !== ref.revision))
        || !target.canvas.nodes.some(n => n.id === ref.node)
        || refs.some(r => r.topic === target.id && r.node === ref.node)) return;
      refs.push({topic:target.id,node:ref.node,revision:target.revision});
    }
    if (refs.length < (proposal.level === 'create' ? 2 : 1)
      || ![proposal.anchor,proposal.trigger].every(id => refs.some(r => r.topic === topic.id && r.node === id))) return;
    return refs;
  }

  function applySuggestions(topic, previous, change, directory, context) {
    const {canvas,updatedAt:now} = topic;
    const cards = new Map(canvas.nodes.map(n => [n.id,n]));
    const saved = (previous?.suggestions ?? []).filter(s => s.status === 'adopted'
      ? cards.has(s.id) : cards.has(s.anchor) && !cards.has(s.id));
    const {turn,job} = context || {};
    for (const update of turn && Array.isArray(change.responses) ? change.responses : []) {
      const idea = saved.find(s => s.id === update?.id);
      if (!idea || !['pending','discussing'].includes(idea.status) || !text(update.quote,500)
        || (job && !job.prompt.includes(update.quote)) || !['adopt','discuss','dismiss'].includes(update.action)) continue;
      const response = {session:turn.session,turn:turn.turn,from:'user',quote:update.quote};
      if (update.action === 'adopt') {
        const parent = cards.get(idea.anchor);
        const chinese = /\p{Script=Han}/u.test(canvas.title + idea.title);
        const edgeId = 'adopt_' + idea.id;
        if (topic.canvas.nodes.length >= 160 || topic.canvas.relations.length >= 320 || topic.canvas.relations.some(r => r.id === edgeId))
          throw new Error('画布已满，无法记录建议采纳。');
        const node = {id:idea.id, type:chinese ? '决定' : 'Decision', title:idea.title,
          detail:response.quote + '\n' + (chinese ? '已采纳，效果待验证。' : 'Adopted. Outcome unverified. ') + idea.trial,
          position:{x:Math.min(1_000_000,parent.position.x+340),y:parent.position.y},
          confirmation:'confirmed',source:response,evidence:[idea.trigger]};
        topic.canvas = {...topic.canvas,nodes:[...topic.canvas.nodes,node],relations:[...topic.canvas.relations,
          {id:edgeId,from:idea.anchor,to:idea.id,kind:chinese ? '选择' : 'selects'}]};
        cards.set(node.id,node);
      }
      Object.assign(idea,{status:{adopt:'adopted',discuss:'discussing',dismiss:'dismissed'}[update.action],
        response,updatedAt:now});
    }
    const used = new Set();
    for (const p of context?.remaining && Array.isArray(change.proposals) ? change.proposals : []) {
      if (!context.remaining || saved.length >= 160) break;
      if (!p || !text(p.title,80) || !text(p.reason,300) || !text(p.trial,300)
        || !suggestionLevels.includes(p.level) || used.has(p.anchor)) continue;
      const card = cards.get(p.trigger);
      const old = previous?.canvas.nodes.find(n => n.id === p.trigger);
      const trigger = card?.source;
      if (!validSource(trigger) || trigger.session !== turn.session || trigger.turn !== turn.turn
        || (job && !(trigger.from === 'user' ? job.prompt : job.answer)?.includes(trigger.quote))
        || (old && old.title === card.title && old.detail === card.detail && old.confirmation === card.confirmation)) continue;
      const title = suggestionKey(p.title), trial = suggestionKey(p.trial);
      if (!title || !trial || [...cards.values()].some(n => suggestionKey(n.title) === title)
        || saved.some(s => suggestionKey(s.title) === title || suggestionKey(s.trial) === trial)) continue;
      const basis = proposalBasis(topic,p,directory,context);
      if (!basis) continue;
      const idea = {id:'idea_'+randomUUID().replaceAll('-',''),anchor:p.anchor,harness:topic.harness,level:p.level,
        title:p.title.trim(),reason:p.reason.trim(),trial:p.trial.trim(),status:'pending',createdAt:now,updatedAt:now,
        trigger:{session:trigger.session,turn:trigger.turn,from:trigger.from,quote:trigger.quote},basis};
      if (Buffer.byteLength(JSON.stringify({...topic,suggestions:[...saved,idea]})) >= snapshotLimit) continue;
      saved.push(idea);
      used.add(p.anchor);
      context.remaining--;
    }
    if (saved.length) topic.suggestions = saved;
  }

  function publishTopic(connection, directory, change, context) {
    let { id, baseRevision, canvas, links = [], reason } = change;
    const record = id === null ? undefined : state(id);
    const previous = record?.snapshot;
    if (previous?.topicRemoved) throw retentionConflict('主题已移除。');
    if (id !== null && (record?.directory !== directory || previous?.connection !== connection.id)) throw new Error('只能更新此 Harness 的主题。');
    if (previous?.archived) throw retentionConflict('已归档主题被冻结，仅可新增图谱概览关联。');
    if (baseRevision !== (previous?.revision ?? 0)) throw retentionConflict('修订已更新，请重新读取后合并。');
    const topicId = previous?.id ?? randomUUID().replaceAll('-', '').slice(0, 24);
    if (!canvas?.nodes?.length && !previous) throw new Error('新主题需要有可保留的卡片。');
    if (!Array.isArray(links) || links.some(link => {
      const target = state(link?.to ?? '');
      return target?.directory !== directory || !target.snapshot.canvas || target.snapshot.topicRemoved;
    })) throw new Error('主题关联需要指向同一图谱的现有主题。');
    for (const old of previous?.links ?? []) {
      if (state(old.to)?.snapshot.archived && !links.some(l => l.to === old.to && l.kind === old.kind)) {
        throw retentionConflict('已归档主题的概览关联仅可新增。');
      }
    }
    if (previous?.topicTitle) canvas = { ...canvas, title: previous.topicTitle };
    const now = timestamp();
    const snapshot = { ...connection, ...(previous?.topicTitle && { topicTitle: previous.topicTitle }), id: topicId, scope: 'topic', connection: connection.id, status: 'connected',
      project: canvas?.title, canvas, links, revision: baseRevision + 1, updatedAt: now, canvasUpdatedAt: now };
    if (previous?.pinned) snapshot.pinned = true;
    applySuggestions(snapshot,previous,change,directory,context);
    // Topic snapshots inherit connection metadata, but usage belongs to the
    // connection only; copying it onto every topic would multiply consumption.
    delete snapshot.tokenUsage;
    put(snapshot, directory);
    if (typeof reason === 'string' && previous) {
      db.prepare('UPDATE conclusion_history SET reason=? WHERE topic=? AND revision=?')
        .run(reason.slice(0,500),snapshot.id,snapshot.revision);
    }
    return snapshot;
  }

  function disconnect(id, directory, removed = false) {
    return transaction(() => {
      const current = state(id);
      if (!current || (directory && (resolve(current.directory) !== resolve(directory)
        || current.snapshot.scope === 'topic'))) return;
      // A global receipt hides legacy project receipts for the same Harness in the UI.
      // Remove them together, so a hidden old collector cannot reappear or keep receiving turns.
      const targets = removed ? db.prepare('SELECT snapshot FROM projects WHERE directory = ?')
        .all(current.directory).map(row => JSON.parse(row.snapshot)).filter(snapshot => snapshot.scope !== 'topic'
          && snapshot.harness === current.snapshot.harness
          && (snapshot.device?.id ?? 'local') === (current.snapshot.device?.id ?? 'local')) : [current.snapshot];
      const now = timestamp();
      for (const target of targets) {
        db.prepare('DELETE FROM retention_holds WHERE connection = ?').run(target.id);
        put({ ...target, status: 'disconnected', updatedAt: now, ...(removed && { removed: true }) }, current.directory);
        db.prepare(`UPDATE turns SET completed = 1, claim = NULL, prompt = NULL, answer = NULL, model = NULL
          WHERE project = ? AND completed = 0`).run(target.id);
      }
      return { directory: current.directory, snapshot: state(id).snapshot, removedIds: targets.map(target => target.id) };
    });
  }

  return {
    attach(initial, directory, revalidate = false, resumeAt = undefined) {
      return transaction(() => {
        const current = state(initial.id);
        if (current && current.directory !== directory) throw new Error('请沿用此 Harness 初次接入时的展示目录。');
        // Registration is not proof that the host's automatic trigger has run.
        const previous = current?.snapshot;
        if (resumeAt !== undefined && (!previous?.removed || previous.status !== 'disconnected'
          || previous.saveMode !== 'automatic' || previous.updatedAt !== resumeAt
          || previous.scope !== 'harness' || previous.harness !== initial.harness)) {
          throw new Error('连接状态已变化，请重试。');
        }
        const keepCapture = !revalidate && previous?.saveMode !== 'manual'
          && ['captured', 'connected', 'organize_failed'].includes(previous?.status);
        const snapshot = { ...initial, ...(previous?.tokenUsage && { tokenUsage: previous.tokenUsage }),
          saveMode: 'automatic', status: keepCapture ? previous.status : 'configured', updatedAt: timestamp() };
        put(snapshot, directory);
        return { directory, snapshot };
      });
    },
    graph(id, topic, session) {
      const record = state(id);
      if (!record) throw new Error('请先全局接入此 Harness。');
      if (topic === undefined) {
        const holds = session === undefined ? undefined : sessionHolds(id, session);
        const index = topics(record.directory).map(value => {
          if (value.archived) return {id: value.id, title: value.canvas.title, archived: true, editable: false};
          if (session !== undefined && !canReference(id,value.connection,record.directory))
            return {id:value.id,title:value.canvas.title,editable:false};
          const entry = { id: value.id, harness: value.harness, editable: value.connection === id, title: value.canvas.title,
            summary: value.canvas.summary, revision: value.revision, links: value.links ?? [], updatedAt: value.updatedAt };
          if (session !== undefined) {
            const nodes = [...value.canvas.nodes].reverse().sort((a,b) => Number(b.source.session === session) - Number(a.source.session === session));
            entry.cards = nodes.slice(0, 6).map(({id, title, type, detail, position, confirmation, source, evidence}) =>
              ({id, title, type, detail: detail.slice(0, 200), position, confirmation, source, ...(evidence && {evidence})}));
            const visible = new Set(entry.cards.map(card => card.id));
            entry.relations = value.canvas.relations.filter(link => visible.has(link.from) && visible.has(link.to));
            if (entry.editable && value.suggestions?.length) {
              entry.suggestions = value.suggestions.filter(s => s.status !== 'adopted').reverse()
                .map(({id,anchor,title,trial,status,trigger,response}) =>
                  ({id,anchor,title,trial,status,sameSession: (response ?? trigger).session === session}));
            }
          }
          return entry;
        });
        return {...record, topics: index, ...(holds && {holds, holdRevision: holdRevision(holds),
          suggestionSettings:settingsFor(db,record.directory)})};
      }
      const target = state(topic);
      if (!target?.snapshot.canvas || target.snapshot.topicRemoved || target.directory !== record.directory) throw new Error('找不到指定主题。');
      return target;
    },
    recordUsage(id, event) {
      if (!event || typeof event !== 'object' || Array.isArray(event)
        || typeof event.requestId !== 'string' || !/^[a-zA-Z0-9:._-]{1,200}$/.test(event.requestId)
        || !Object.hasOwn(event, 'usage')) throw new Error('用量回执格式无效。');
      const usage = event.usage === null ? null : normalizeRequestUsage(event.usage);
      if (event.usage !== null && !usage) throw new Error('用量计数必须是完整的非负安全整数。');
      const request = createHash('sha256').update(event.requestId).digest('hex');
      return transaction(() => {
        const current = state(id);
        if (!current || current.snapshot.scope === 'topic') throw new Error('请先接入对应 Harness，再记录整理用量。');
        const prior = db.prepare('SELECT * FROM usage_requests WHERE connection = ? AND request = ?').get(id, request);
        if (prior?.known) {
          if (usage && (prior.input_tokens !== usage.inputTokens || prior.output_tokens !== usage.outputTokens
            || prior.cached_input_tokens !== usage.cachedInputTokens)) throw new Error('同一请求的完整用量回执不一致。');
          return { ...current, recorded: false };
        }
        if (prior && !usage) return { ...current, recorded: false };
        const now = timestamp();
        db.prepare(`INSERT INTO usage_requests VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(connection, request) DO UPDATE SET known = excluded.known,
          input_tokens = excluded.input_tokens, output_tokens = excluded.output_tokens,
          cached_input_tokens = excluded.cached_input_tokens, updated = excluded.updated`)
          .run(id, request, usage ? 1 : 0, usage?.inputTokens ?? 0, usage?.outputTokens ?? 0,
            usage?.cachedInputTokens ?? 0, now, now);
        const sums = db.prepare(`SELECT SUM(input_tokens) AS inputTokens, SUM(output_tokens) AS outputTokens,
          SUM(cached_input_tokens) AS cachedInputTokens, SUM(known) AS requests,
          SUM(1 - known) AS unknownRequests, MIN(created) AS since, MAX(updated) AS updatedAt
          FROM usage_requests WHERE connection = ?`).get(id);
        const tokenUsage = { scope: 'idealoom', ...sums, totalTokens: sums.inputTokens + sums.outputTokens };
        // Billing metadata must neither verify a connection, resurrect a removed
        // collector, nor change the generation timestamp checked by the adapter.
        const snapshot = { ...current.snapshot, tokenUsage };
        put(snapshot, current.directory);
        return { directory: current.directory, snapshot, recorded: true };
      });
    },
    detach(id) { return disconnect(id); },
    removeConnection(id, directory) { return disconnect(id, directory, true); },
    editTopic,
    renameTopic(id, directory, title, baseRevision) { return editTopic(id, directory, baseRevision, 'rename', title); },
    removeTopic(id, directory, baseRevision) { return editTopic(id, directory, baseRevision, 'remove'); },
    publishGraph(id, changes, claim, retention) {
      return transaction(() => {
        const current = state(id);
        if (!current || current.snapshot.scope !== 'harness' || current.snapshot.status === 'disconnected') {
          throw new Error('请先全局接入此 Harness。');
        }
        if (current.snapshot.saveMode === 'manual') throw new Error('请先完成此 Harness 的自动保存配置并重新接入。');
        const job = claim && db.prepare('SELECT session, turn, prompt, answer FROM turns WHERE project = ? AND claim = ? AND completed = 0').get(id, claim);
        if (claim && !job) return;
        if (!Array.isArray(changes) || changes.length > 4) throw new Error('一次最多更新四个主题。');
        const overview = retention?.overviewLinks ?? [];
        if (!list(overview, 24, l => l && typeof l === 'object')) throw new Error('概览关联格式无效。');
        const hasEvent = retention && (Object.hasOwn(retention, 'session') || Object.hasOwn(retention, 'turn'));
        if (hasEvent && (!key(retention.session) || !key(retention.turn))) throw new Error('留存事件标识无效。');
        if (hasEvent && job && (retention.session !== job.session || retention.turn !== job.turn)) {
          throw new Error('留存计划与领取的轮次不匹配。');
        }
        if (!hasEvent && (retention?.holds || retention?.clearHolds)) throw new Error('暂候需要会话和轮次标识。');
        const batch = hasEvent ? 'turn:' + createHash('sha256').update(JSON.stringify([retention.session, retention.turn])).digest('hex')
          : !claim && (changes.length || overview.length) ? createHash('sha256').update(JSON.stringify(overview.length ? [changes, overview] : changes)).digest('hex') : null;
        const replay = batch && db.prepare('SELECT topic_ids FROM published_batches WHERE connection = ? AND hash = ?').get(id, batch);
        if (replay) {
          if (claim) clear(id, claim);
          return { ...current, topics: JSON.parse(replay.topic_ids).map(topic => state(topic)?.snapshot).filter(topic => topic && !topic.topicRemoved) };
        }
        if (hasEvent) changeRetention(id, current.directory, retention, changes, job);
        const settings = settingsFor(db,current.directory);
        const context = hasEvent && {turn:retention,job,
          remaining:settings.enabled && retention.suggestionVersion === settings.version ? 2 : 0,
          changing:new Set(changes.map(c => c.id))};
        const written = new Set(changes.map(change => publishTopic(current.snapshot, current.directory, change,context).id));
        for (const link of overview) written.add(addOverviewLink(id, current.directory, link).id);
        const topics = [...written].map(topic => state(topic).snapshot);
        if (batch) db.prepare('INSERT INTO published_batches VALUES (?, ?, ?)').run(id, batch, JSON.stringify(topics.map(topic => topic.id)));
        // Queue-backed adapters can only be verified by their claimed native turn.
        const queued = ['codex', 'grok-build'].includes(current.snapshot.harness);
        const status = claim || !queued ? 'connected' : current.snapshot.status;
        const snapshot = { ...current.snapshot, status, updatedAt: timestamp() };
        put(snapshot, current.directory);
        if (claim) clear(id, claim);
        return { directory: current.directory, snapshot, topics };
      });
    },
    flush(directory) {
      for (const { id } of db.prepare('SELECT id FROM pending_snapshots').all()) {
        transaction(() => {
          if (directory && resolve(state(id)?.directory ?? '') !== resolve(directory)) return;
          writeSnapshot(id);
          db.prepare('DELETE FROM pending_snapshots WHERE id = ?').run(id);
        });
      }
    },
    external(action, initial, directory, payload) {
      return transaction(() => {
        const record = state(initial.id);
        const current = record?.snapshot;
        if (action !== 'attach' && !current) throw new Error('请先接入此项目。');
        if (action === 'read') return record;
        const next = { ...(current ?? initial), device: initial.device,
          ...(action === 'attach' && { removed: false }),
          status: action === 'detach' ? 'disconnected' : 'connected', updatedAt: timestamp() };
        if (action === 'publish') {
          if (current.topicRemoved) throw new Error('主题已移除。');
          if (current.archived) throw new Error('已归档主题被冻结。');
          if (current.status !== 'connected') throw new Error('此项目已断开，请先重新接入。');
          if (payload?.baseRevision !== current.revision) throw new Error('修订已更新，请重新读取后合并。');
          if (!payload.canvas) throw new Error('发布文件缺少画布。');
          Object.assign(next, { canvas: current.topicTitle ? { ...payload.canvas, title: current.topicTitle } : payload.canvas, revision: current.revision + 1, canvasUpdatedAt: next.updatedAt });
        }
        if (current) update(initial.id, next);
        else {
          validateSnapshot(next);
          db.prepare('INSERT INTO projects VALUES (?, ?, ?)').run(initial.id, directory, JSON.stringify(next));
        }
        return { directory: record?.directory ?? directory, snapshot: next };
      });
    },
    configure(directory, initial, enabled) {
      transaction(() => {
        const snapshot = state(initial.id)?.snapshot ?? initial;
        const next = { ...snapshot, ...(initial.device && { device: initial.device }), ...(enabled && { removed: false }), status: enabled ? 'configured' : 'disconnected', updatedAt: timestamp() };
        db.prepare(`INSERT INTO projects VALUES (?, ?, ?) ON CONFLICT(id)
          DO UPDATE SET directory = excluded.directory, snapshot = excluded.snapshot`)
          .run(initial.id, directory, JSON.stringify(next));
        if (!enabled) db.prepare(`UPDATE turns SET completed = 1, claim = NULL, prompt = NULL, answer = NULL, model = NULL
          WHERE project = ? AND completed = 0`).run(initial.id);
      });
    },
    publish(id) {
      transaction(() => writeSnapshot(id));
    },
    remember(project, session, turn, prompt) {
      transaction(() => {
        const snapshot = state(project)?.snapshot;
        if (snapshot?.status === 'disconnected' || snapshot?.saveMode === 'manual') return;
        const now = Date.now();
        db.prepare('DELETE FROM turns WHERE project = ? AND completed = 0 AND updated < ? AND lease < ?')
          .run(project, now - 7 * 86_400_000, now);
        db.prepare(`INSERT OR IGNORE INTO turns (project, session, turn, prompt, updated)
          VALUES (?, ?, ?, ?, ?)`).run(project, session, turn, prompt, now);
        // Fast capture path: mark progress without waiting for organize.
        advanceHarnessCapture(project, 'capturing');
      });
    },
    ready(project, session, turn, answer, model) {
      return transaction(() => {
        const changed = db.prepare(`UPDATE turns SET answer = ?, model = ?, ready = 1
          WHERE project = ? AND session = ? AND turn = ? AND completed = 0 AND ready = 0`)
          .run(answer, model, project, session, turn).changes > 0;
        if (changed) advanceHarnessCapture(project, 'captured');
        return changed;
      });
    },
    // Claude Code Stop events carry session_id but no prompt/turn id. Keep one
    // open turn per session and complete the latest unmatched prompt.
    rememberOpen(project, session, prompt) {
      return transaction(() => {
        const snapshot = state(project)?.snapshot;
        if (snapshot?.status === 'disconnected' || snapshot?.saveMode === 'manual') return;
        const now = Date.now();
        db.prepare('DELETE FROM turns WHERE project = ? AND completed = 0 AND updated < ? AND lease < ?')
          .run(project, now - 7 * 86_400_000, now);
        db.prepare(`UPDATE turns SET completed = 1, prompt = NULL, answer = NULL
          WHERE project = ? AND session = ? AND completed = 0 AND ready = 0`).run(project, session);
        const turn = randomUUID();
        db.prepare(`INSERT INTO turns (project, session, turn, prompt, updated)
          VALUES (?, ?, ?, ?, ?)`).run(project, session, turn, prompt, now);
        advanceHarnessCapture(project, 'capturing');
        return turn;
      });
    },
    readyOpen(project, session, answer, model) {
      return transaction(() => {
        const row = db.prepare(`SELECT turn FROM turns
          WHERE project = ? AND session = ? AND completed = 0 AND ready = 0
          ORDER BY updated DESC, rowid DESC LIMIT 1`).get(project, session);
        if (!row) return false;
        const changed = db.prepare(`UPDATE turns SET answer = ?, model = ?, ready = 1
          WHERE project = ? AND session = ? AND turn = ? AND completed = 0 AND ready = 0`)
          .run(answer, model, project, session, row.turn).changes > 0;
        if (changed) advanceHarnessCapture(project, 'captured');
        return changed;
      });
    },
    cancelOpen(project, session) {
      return transaction(() => {
        db.prepare(`UPDATE turns SET completed = 1, prompt = NULL, answer = NULL
          WHERE project = ? AND session = ? AND completed = 0 AND ready = 0`).run(project, session);
        return true;
      });
    },
    // Desktop sends the response and the completion separately. Either may
    // arrive first. Only ready=1 can be claimed, 2 awaits a late response.
    desktopTurn(project, session, turn, event, answer) {
      return transaction(() => {
        const where = 'WHERE project=? AND session=? AND turn=? AND completed=0 AND ready IN (0,2)';
        if (event === 'cancel') {
          db.prepare('UPDATE turns SET completed=1, prompt=NULL, answer=NULL ' + where).run(project, session, turn);
          return false;
        }
        let ready = false;
        if (event === 'response' && answer) {
          ready = db.prepare('UPDATE turns SET answer=?, ready=CASE WHEN ready=2 THEN 1 ELSE 0 END ' + where + ' RETURNING ready')
            .get(answer, project, session, turn)?.ready === 1;
        } else if (event === 'completed') {
          ready = db.prepare('UPDATE turns SET ready=CASE WHEN answer IS NULL THEN 2 ELSE 1 END ' + where + ' RETURNING ready')
            .get(project, session, turn)?.ready === 1;
        }
        if (ready) advanceHarnessCapture(project, 'captured');
        return ready;
      });
    },
    claim(project, claim) {
      return transaction(() => {
        const current = state(project)?.snapshot;
        if (!current || current.status === 'disconnected' || current.saveMode === 'manual') return;
        const now = Date.now();
        const job = db.prepare(`UPDATE turns SET claim = ?, lease = ? WHERE rowid = (
          SELECT rowid FROM turns WHERE project = ? AND ready = 1 AND completed = 0 AND lease <= ?
          AND NOT EXISTS (SELECT 1 FROM turns WHERE project = ? AND claim IS NOT NULL AND lease > ? AND completed = 0)
          ORDER BY updated, rowid LIMIT 1)
          RETURNING session, turn, prompt, answer, model`).get(claim, now + 360_000, project, now, project, now);
        if (job) return { job, current };
      });
    },
    finish(project, claim, canvas) {
      return transaction(() => {
        const row = db.prepare('SELECT 1 FROM turns WHERE project = ? AND claim = ? AND completed = 0').get(project, claim);
        if (!row) return false;
        const { snapshot } = state(project);
        const now = timestamp();
        const next = { ...snapshot, status: 'connected', updatedAt: now };
        if (canvas && !snapshot.topicRemoved && !snapshot.archived) Object.assign(next, { revision: snapshot.revision + 1,
          canvas: snapshot.topicTitle ? { ...canvas, title: snapshot.topicTitle } : canvas, canvasUpdatedAt: now });
        update(project, next);
        clear(project, claim);
        return true;
      });
    },
    fail(project, claim) {
      transaction(() => {
        const row = db.prepare('SELECT 1 FROM turns WHERE project = ? AND claim = ? AND completed = 0').get(project, claim);
        if (!row) return;
        // Organize failed after capture: keep connection proof, surface organize_failed.
        advanceHarnessCapture(project, 'organize_failed');
        clear(project, claim);
      });
    },
    close() { db.close(); },
  };
}
