import { statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { loomConnection } from './viewer-device.js';
import { foldedSuggestion } from '../public/snapshot.js';

const denied = () => { throw new Error('未连接或未授权读取图谱。'); };
const invalid = () => { throw new Error('检索参数无效。'); };

function active(snapshot) {
  return snapshot?.scope === 'harness' && snapshot.status === 'connected'
    && snapshot.saveMode !== 'manual' && !snapshot.removed;
}

function connection(db, directory, harness) {
  const { id } = loomConnection(harness);
  const row = db.prepare('SELECT snapshot FROM projects WHERE id=? AND directory=?').get(id, directory);
  const value = row && JSON.parse(row.snapshot);
  if (!active(value) || value.harness !== harness || value.id !== id) denied();
  return id;
}

// Grants are directional. Invalidate them even when an older connector disconnects.
export function changeGrant(filename, directory, reader, owner, allow) {
  if (typeof allow !== 'boolean' || reader === owner || ![reader, owner].every(h => ['codex', 'deepseek-harness'].includes(h))) invalid();
  if (!statSync(filename).isFile()) denied();
  const db = new DatabaseSync(filename);
  try {
    db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS recall_grants(reader TEXT, owner TEXT, PRIMARY KEY(reader,owner));
      CREATE TRIGGER IF NOT EXISTS recall_disconnect AFTER UPDATE ON projects
      WHEN OLD.directory != NEW.directory OR json_extract(NEW.snapshot,'$.status') IS NOT 'connected'
        OR json_extract(NEW.snapshot,'$.removed')=1 OR json_extract(NEW.snapshot,'$.saveMode')='manual'
      BEGIN DELETE FROM recall_grants WHERE reader=OLD.id OR owner=OLD.id; END;
      CREATE TRIGGER IF NOT EXISTS recall_delete AFTER DELETE ON projects
      BEGIN DELETE FROM recall_grants WHERE reader=OLD.id OR owner=OLD.id; END;`);
    if (allow) db.prepare('INSERT OR IGNORE INTO recall_grants VALUES (?,?)')
      .run(connection(db, directory, reader), connection(db, directory, owner));
    else db.prepare('DELETE FROM recall_grants WHERE reader=? AND owner=?')
      .run(loomConnection(reader).id, loomConnection(owner).id);
    db.exec('COMMIT');
  } finally { db.close(); }
}

const normalize = s => s.normalize('NFKC').toLowerCase();
function terms(query) {
  const words = normalize(query).match(/[a-z0-9]+(?:[._+#-][a-z0-9]+)*|[\p{Script=Han}]+|[\p{L}\p{N}]+/gu) ?? [];
  const tokens = new Set();
  for (const word of words) {
    if (!/^\p{Script=Han}/u.test(word) || word.length < 3) tokens.add(word);
    else for (let i = 1; i < word.length; i++) tokens.add(word.slice(i - 1, i + 1));
  }
  return [...tokens].filter(x => !['继续','上次','讨论','我们','一下','之前','怎么','那个','the','and'].includes(x));
}

function clean(text) {
  return text.replace(/-----BEGIN [\w ]*PRIVATE KEY-----[\s\S]*?(?:-----END [\w ]*PRIVATE KEY-----|$)|\b(?:sk|ghp|github_pat|xox[baprs])[-_][\w-]{10,}|\bBearer\s+\S+|\b(?:api[_-]?key|password|secret|access[_-]?token)\s*[:=]\s*\S+|(?:[A-Za-z]:[\\/]|~?\/(?:Users|home|private|tmp|var|opt|etc)\/)\S+/gi, '[已隐藏]');
}

export function rankTopics(topics, reader, { query, limit = 3 }) {
  const tokens = terms(query);
  const score = text => {
    const value = normalize(text);
    const words = new Set(value.match(/[a-z0-9]+(?:[._+#-][a-z0-9]+)*/g) ?? []);
    return tokens.reduce((n, token) => {
      const hit = /^[a-z0-9]/.test(token) ? words.has(token) : value.includes(token);
      return n + (hit ? Math.min(token.length, 8) : 0);
    }, 0);
  };
  const ranked = topics.map(topic => {
    const { title, summary, nodes } = topic.canvas;
    const suggestions = (topic.suggestions ?? []).filter(s => s.status !== 'adopted' && !foldedSuggestion(s))
      .map(s => ({id:s.id,title:s.title,detail:s.reason+' '+s.trial,type:'Harness suggestion',
        confirmation:'suggested',suggestion:{harness:s.harness,level:s.level,status:s.status,anchor:s.anchor}}));
    const wantsIdeas = /建议|灵感|推演|suggestion|idea/i.test(query);
    const cards = [...suggestions,...nodes].map((node, index) => ({ node, index, score: score(node.title)*2 + score(node.detail) }))
      .sort((a,b) => b.score - a.score || (wantsIdeas ? Number(!!b.node.suggestion) - Number(!!a.node.suggestion) : 0) || b.index - a.index);
    const weight = score(title)*5 + score(summary ?? '')*2 + (cards[0]?.score ?? 0);
    return {topic, cards, weight};
  }).sort((a,b) => b.weight - a.weight || b.topic.updatedAt.localeCompare(a.topic.updatedAt)
    || a.topic.id.localeCompare(b.topic.id));
  const best = ranked[0];
  if (!best?.weight) return {status:'empty', topics:[], truncated:false};
  const links = t => new Set((t.links ?? []).map(l => l.to));
  const outgoing = links(best.topic);
  const related = t => outgoing.has(t.id) || links(t).has(best.topic.id);
  const rivals = ranked.slice(1).filter(r => r.weight >= best.weight * 0.85 && !related(r.topic));
  if (rivals.length) {
    const candidates = [best, ...rivals];
    return {status:'ambiguous', topics:candidates.slice(0,limit).map(({topic}) =>
      ({id:topic.id, title:clean(topic.canvas.title)})), truncated:candidates.length > limit};
  }
  const matches = [best, ...ranked.slice(1).filter(r => related(r.topic))];
  const selected = matches.slice(0,limit);
  let truncated = matches.length > limit;
  const result = selected.map(({topic, cards}) => {
    if (cards.length > 4) truncated = true;
    const budget = Math.floor(2000 / selected.length / Math.max(1, Math.min(4,cards.length)));
    return {id:topic.id, revision:topic.revision, title:clean(topic.canvas.title), archived:!!topic.archived,
      editable:topic.connection === reader && !topic.archived,
      cards:cards.slice(0,4).map(({node}) => {
        const text = [...clean(node.detail)];
        if (text.length > budget) truncated = true;
        return {id:node.id, title:clean(node.title), type:clean(node.type), confirmation:node.confirmation,
          ...(node.suggestion && {suggestion:node.suggestion}),
          excerpt:text.slice(0,budget).join('')};
      })};
  });
  return {status:'matched', topics:result, truncated};
}

export function recall(filename, directory, harness, request) {
  if (!request || typeof request.query !== 'string' || !request.query.trim() || request.query.length > 256
    || !Number.isInteger(request.limit ?? 3) || (request.limit ?? 3) < 1 || (request.limit ?? 3) > 3
    || request.limit === null
    || ('archived' in request && typeof request.archived !== 'boolean')
    || ('titleContains' in request && (typeof request.titleContains !== 'string' || !request.titleContains.trim() || request.titleContains.length>140))
    || Object.keys(request).some(k => !['query','limit','archived','titleContains'].includes(k))) invalid();
  const db = new DatabaseSync(filename, {readOnly:true});
  try {
    db.exec('PRAGMA query_only=ON; BEGIN');
    const reader = connection(db, directory, harness);
    const allowed = [reader];
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='recall_grants'").get()) {
      for (const {snapshot} of db.prepare(`SELECT snapshot FROM projects JOIN recall_grants ON owner=id
        WHERE reader=? AND directory=?`).all(reader, directory)) {
        const value = JSON.parse(snapshot);
        if (active(value) && value.id === loomConnection(value.harness).id) allowed.push(value.id);
      }
    }
    const topics = db.prepare(`SELECT snapshot FROM projects WHERE directory=?
      AND json_extract(snapshot,'$.scope')='topic' AND COALESCE(json_extract(snapshot,'$.topicRemoved'),0)=0
      AND COALESCE(json_extract(snapshot,'$.archived'),0)=?
      AND json_extract(snapshot,'$.connection') IN (${allowed.map(()=>'?').join(',')})`)
      .all(directory, Number(!!request.archived), ...allowed).map(row => JSON.parse(row.snapshot));
    return rankTopics(request.titleContains ? topics.filter(t=>t.canvas.title.includes(request.titleContains)) : topics, reader, request);
  } finally { db.close(); }
}
