export const snapshotFormat = 'idealoom-canvas';
export const snapshotFile = /^(?:workspace|loom)-([a-f0-9]{24})\.json$/;
export const snapshotLimit = 2_000_000;

const text = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const key = value => typeof value === 'string' && /^[a-z0-9_-]{1,80}$/i.test(value);
const timestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const point = value => value && [value.x, value.y].every(n => Number.isInteger(n) && Math.abs(n) <= 1_000_000);
// Capture-layer progress is separate from knowledge publish success.
const statuses = ['configured', 'capturing', 'captured', 'connected', 'organize_failed', 'error', 'disconnected'];
const confirmations = ['confirmed', 'suggested'];

export function validSource(value) {
  return value && key(value.session) && key(value.turn) && ['user', 'assistant'].includes(value.from) && text(value.quote, 500);
}

export const suggestionLevels = ['supplement','explore','create'];
export const suggestionDormancy = 30 * 86_400_000;
export function foldedSuggestion(item, now = Date.now()) {
  return item.status === 'dismissed' || now - Date.parse(item.updatedAt) >= suggestionDormancy;
}

function validSuggestions(topic) {
  if (topic.suggestions === undefined) return true;
  if (topic.scope !== 'topic' || !topic.canvas) return false;
  const ids = new Set(topic.canvas.nodes.map(n => n.id));
  return unique(topic.suggestions, 160, s => s && key(s.id) && key(s.anchor)
    && s.harness === topic.harness && suggestionLevels.includes(s.level)
    && text(s.title,80) && text(s.reason,300) && text(s.trial,300)
    && timestamp(s.createdAt) && timestamp(s.updatedAt) && validSource(s.trigger)
    && ['pending','discussing','adopted','dismissed'].includes(s.status)
    && (s.status === 'pending' ? s.response === undefined : validSource(s.response) && s.response.from === 'user')
    && (s.status === 'adopted' ? ids.has(s.id) : ids.has(s.anchor) && !ids.has(s.id))
    && Array.isArray(s.basis) && s.basis.length >= (s.level === 'create' ? 2 : 1) && s.basis.length <= 5
    && s.basis.every(r => r && /^[a-f0-9]{24}$/.test(r.topic) && key(r.node) && Number.isSafeInteger(r.revision) && r.revision > 0)
    && s.basis.some(r => r.topic === topic.id && r.node === s.anchor)
    && new Set(s.basis.map(r => r.topic + '/' + r.node)).size === s.basis.length);
}

function unique(items, max, valid) {
  return Array.isArray(items) && items.length <= max && items.every(valid)
    && new Set(items.map(item => item.id)).size === items.length;
}

export function validateCanvas(canvas) {
  const validNode = node => node && key(node.id) && text(node.type, 60) && text(node.title, 140)
    && text(node.detail, 2000) && point(node.position) && confirmations.includes(node.confirmation)
    && validSource(node.source) && (node.evidence === undefined || (Array.isArray(node.evidence)
      && node.evidence.length <= 8 && node.evidence.every(validSource)))
    && (node.confirmation !== 'confirmed' || node.source.from === 'user');
  const nodes = canvas?.nodes;
  if (!text(canvas?.title, 140) || !text(canvas.summary, 500) || !unique(nodes, 160, validNode)) {
    throw new Error('画布标题、卡片或来源格式无效。');
  }
  const ids = new Set(nodes.map(node => node.id));
  if (!unique(canvas.relations, 320, link => link && key(link.id) && text(link.kind, 60)
    && ids.has(link.from) && ids.has(link.to) && link.from !== link.to)) {
    throw new Error('画布连线无效。');
  }
  return canvas;
}

// All adapters normalize input to include cached input. Cache counters are a
// subset, never an extra charge added to total. Missing/invalid usage stays null.
export function normalizeRequestUsage(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { inputTokens, outputTokens } = value;
  const cachedInputTokens = value.cachedInputTokens ?? 0;
  if (![inputTokens, outputTokens, cachedInputTokens].every(n => Number.isSafeInteger(n) && n >= 0)
    || cachedInputTokens > inputTokens || !Number.isSafeInteger(inputTokens + outputTokens)
    || (value.totalTokens !== undefined && value.totalTokens !== inputTokens + outputTokens)) return null;
  return { inputTokens, outputTokens, cachedInputTokens, totalTokens: inputTokens + outputTokens };
}

export function validateTokenUsage(value) {
  if (value?.scope !== 'idealoom' || !normalizeRequestUsage(value)
    || !Number.isSafeInteger(value.totalTokens) || !Number.isSafeInteger(value.cachedInputTokens)
    || ![value.requests, value.unknownRequests].every(n => Number.isSafeInteger(n) && n >= 0)
    || !Number.isSafeInteger(value.requests + value.unknownRequests) || value.requests + value.unknownRequests < 1
    || !timestamp(value.since) || !timestamp(value.updatedAt)
    || (value.requests === 0 && (value.totalTokens !== 0 || value.inputTokens !== 0 || value.outputTokens !== 0 || value.cachedInputTokens !== 0))) {
    throw new Error('Token 用量统计格式无效。');
  }
  return value;
}

export function validateSnapshot(value) {
  if (value?.format !== snapshotFormat || value.version !== 1 || !/^[a-f0-9]{24}$/.test(value.id ?? '')
    || !text(value.project, 140) || !key(value.harness) ||
    (value.device !== undefined && (!key(value.device?.id) || !text(value.device.name, 140))) || !statuses.includes(value.status)
    || !timestamp(value.updatedAt) || (value.canvasUpdatedAt !== undefined && !timestamp(value.canvasUpdatedAt)) || !Number.isSafeInteger(value.revision) || value.revision < 0
    || (value.revision === 0) !== (value.canvas === null)
    || (value.saveMode !== undefined && !['manual', 'automatic'].includes(value.saveMode))
    || (value.removed !== undefined && typeof value.removed !== 'boolean')
    || (value.archived !== undefined && typeof value.archived !== 'boolean')
    || (value.pinned !== undefined && typeof value.pinned !== 'boolean') || (value.archived && value.pinned)
    || (value.scope !== undefined && !['harness', 'topic'].includes(value.scope))
    || (value.scope === 'harness' && value.revision !== 0)
    || (value.scope === 'topic' && (!value.revision || !/^[a-f0-9]{24}$/.test(value.connection ?? '')
      || !Array.isArray(value.links) || value.links.length > 24
      || new Set(value.links.map(link => link?.to)).size !== value.links.length
      || !value.links.every(link => link && /^[a-f0-9]{24}$/.test(link.to)
        && link.to !== value.id && text(link.kind, 60))))) {
    throw new Error('图谱快照格式无效。');
  }
  if (value.tokenUsage !== undefined) {
    if (value.scope === 'topic') throw new Error('主题不能重复计入连接用量。');
    validateTokenUsage(value.tokenUsage);
  }
  if (value.revision > 0) validateCanvas(value.canvas);
  if (!validSuggestions(value)) throw new Error('灵感建议或依据格式无效。');
  return value;
}
