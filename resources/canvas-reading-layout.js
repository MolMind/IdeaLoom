// Pure reading layout: only exact type/kind vocabulary carries semantics. Titles,
// descriptions and Harness coordinates are deliberately not evidence of intent.
// Geometry prioritises a readable spine, not crossing minimisation. Pinned cards
// may break columns/bands; mutually overlapping pins cannot be repaired here.
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const sorted = values => [...values].sort(compare);
const normalize = value => typeof value === 'string'
  ? value.trim().replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').toLowerCase() : '';
const vocabulary = entries => new Set(entries.flatMap(entry => entry.split('|').map(normalize)));
const entryTypes = vocabulary(['problem|问题|当前问题|核心问题|问题定义|待解决问题', 'question|疑问', 'goal|目标', 'requirement|需求']);
const resultTypes = vocabulary(['decision|决定|判断与决定', 'implementation|实现', 'verification|验证|待验证', 'validation|校验', 'conclusion|结论', 'finding|发现']);
const progressTypes = vocabulary(['proposal|方案|候选方案|建议方案|实施方案', 'suggestion|建议', 'alternative|备选方案', 'action|行动|执行计划', 'task|任务', 'direction|方向', 'option|选项', 'insight|洞见', '候选标准|判断标准|待决定']);
const auxiliaryTypes = vocabulary(['evidence|依据|证据|证据标准|证据标准建议', 'constraint|约束|限制条件', 'risk|风险|风险提示', 'reference|参考|参考资料', 'context|背景|现状|前提', 'note|记录|笔记|备注|补充说明', 'assumption|假设', 'principle|原则', 'trade-off|权衡', 'status|状态', '验证建议|反例|不推荐理由|助手不推荐']);
const auxiliaryKinds = vocabulary(['supports|支持', 'evidence for|提供依据|为其提供依据', 'constrains|约束', 'contradicts|相矛盾', 'explains|解释', 'relates to|相关', 'shares status rule with|共用状态规则', 'does not establish|不足以证明', 'same|同一问题', 'reuse|可借用', 'related host connection verification|关联宿主连接验证']);
const parallelKinds = vocabulary(['alternative to|另一方案']);
const reverseKinds = vocabulary(['addresses|回应', 'resolves|解决', 'responds', 'implements|实现', 'reports implementation of|报告实现', 'verifies|验证', 'reports verification of|报告验证', 'tests|检验', 'checks|检查', 'depends on|依赖', 'requires|需要', 'derived from|源自', 'follows|后续于', 'derived|分化自']);
const forwardKinds = vocabulary(['leads to|导向', 'motivates|促成', 'delivers|交付', 'selects|选择', 'refines|细化', 'confirms|确认', 'updates|更新', 'retains|保留', 'supersedes|取代', 'rejects|否决', 'defers|暂缓', 'fallback to|回退至', 'rollback condition|回退条件', 'rejected alternative|已否决备选', 'records not implemented|记录尚未实现', 'part of|属于', 'combine|可组合']);
// The macOS build serializes this same normalized vocabulary as a bundle resource.
export function readingVocabulary() {
  return Object.fromEntries(Object.entries({entryTypes, resultTypes, progressTypes, auxiliaryTypes,
    auxiliaryKinds, parallelKinds, reverseKinds, forwardKinds}).map(([key, terms]) => [key, [...terms]]));
}
const endpoint = value => typeof value === 'string' ? value : value?.nodeId;
const dimension = (value, fallback) => Number.isFinite(value) && value > 0 ? value : fallback;
const point = value => value && Number.isFinite(value.x) && Number.isFinite(value.y);
const get = (values, key) => values instanceof Map ? values.get(key) : values?.[key];
const rolePriority = { main: 0, independent: 1, branch: 2, auxiliary: 3 };
function avoidObstacles(position, size, occupied) {
  const p = { ...position }, clearance = 24;
  const obstacles = occupied.filter(other => p.x < other.x + other.width + clearance && p.x + size.width + clearance > other.x)
    .sort((a, b) => a.y - b.y || compare(a.id, b.id));
  for (const other of obstacles) if (p.y < other.y + other.height + clearance && p.y + size.height + clearance > other.y) p.y = other.y + other.height + clearance;
  return p;
}

// Iterative Kosaraju avoids call-stack limits on long chains and large cycles.
function stronglyConnected(ids, out, incoming) {
  const seen = new Set(), finish = [];
  for (const root of ids) {
    if (seen.has(root)) continue;
    seen.add(root);
    const stack = [[root, 0]];
    while (stack.length) {
      const frame = stack[stack.length - 1], next = out.get(frame[0]);
      if (frame[1] < next.length) {
        const id = next[frame[1]++];
        if (!seen.has(id)) { seen.add(id); stack.push([id, 0]); }
      } else { finish.push(frame[0]); stack.pop(); }
    }
  }
  seen.clear();
  const components = [];
  for (const root of finish.reverse()) {
    if (seen.has(root)) continue;
    const members = [], stack = [root];
    seen.add(root);
    while (stack.length) {
      const id = stack.pop();
      members.push(id);
      for (const next of incoming.get(id)) if (!seen.has(next)) { seen.add(next); stack.push(next); }
    }
    components.push(members.sort(compare));
  }
  return components.sort((a, b) => compare(a[0], b[0]));
}

/**
 * Return fresh Maps, never mutate nodes, links, sizes or options.
 * sizes: Map<nodeId,{width,height}>; labels: Map<originalLink|linkId,{width,height}>.
 * positions are top-left CSS pixels. rank is longest-path depth in the SCC DAG,
 * not a claim about chronology; SCC members share rank. A spine contains one
 * representative per selected SCC; other cycle members occupy branch lanes.
 * Missing endpoints are ignored. Parallel edges retain distinct metadata keys.
 * IDs must be unique strings (as in the graph schema); malformed nodes are skipped.
 */
export function arrangeReadingGraph(nodes, links, sizes = new Map(), { labels = new Map(), pinnedIds = new Set() } = {}) {
  // Place proposals after solving the real graph. This also protects single-card
  // and all-auxiliary groups from accidentally turning a suggestion into a spine.
  const ideas = (nodes ?? []).filter(n => n?.suggestion);
  if (ideas.length) {
    const real = nodes.filter(n => !n?.suggestion);
    const result = arrangeReadingGraph(real,links,sizes,{labels,pinnedIds});
    const measure = id => {
      const size = get(sizes,id);
      return {width:dimension(size?.width,260),height:dimension(size?.height,140)};
    };
    const occupied = [...result.positions].map(([id,p]) => ({id,...p,...measure(id)}));
    const fixed = n => pinnedIds.has(n.id) && point(n.position);
    ideas.sort((a,b) => Number(fixed(b))-Number(fixed(a)) || compare(a.id,b.id));
    for (const n of ideas) {
      const anchorId = n.suggestion.anchor;
      const parent = result.positions.get(anchorId), meta = result.nodeMeta.get(anchorId);
      if (!parent || !meta) continue;
      const size = measure(n.id), parentSize = measure(anchorId);
      const x = parent.x + (parentSize.width - size.width)/2;
      const below = avoidObstacles({x,y:parent.y+parentSize.height+92},size,occupied);
      const above = {x,y:parent.y-size.height-92};
      const freeAbove = avoidObstacles(above,size,occupied).y === above.y;
      const pos = fixed(n) ? {...n.position} : freeAbove && below.y > parent.y+parentSize.height+92 ? above : below;
      occupied.push({id:n.id,...pos,...size});
      result.positions.set(n.id,pos);
      result.nodeMeta.set(n.id,{role:'auxiliary',groupId:meta.groupId,rank:meta.rank,anchorId,entry:false,terminal:false});
    }
    for (const link of links) if (link.suggestion) result.edgeMeta.set(link,{kind:'auxiliary',
      readingFrom:endpoint(link.from), readingTo:endpoint(link.to),reason:'Unconfirmed Harness suggestion'});
    return result;
  }
  const byId = new Map();
  // Valid graph IDs are unique. Sorting also makes all downstream ties explicit.
  for (const node of nodes ?? []) if (node && typeof node.id === 'string') byId.set(node.id, node);
  const ids = sorted(byId.keys()), positions = new Map(), nodeMeta = new Map(), edgeMeta = new Map(), groups = [];
  const type = new Map(ids.map(id => [id, normalize(byId.get(id).type)]));
  const dimensions = new Map(ids.map(id => {
    const measured = get(sizes, id) ?? byId.get(id).dimensions;
    return [id, { width: dimension(measured?.width, 260), height: dimension(measured?.height, 140) }];
  }));
  const neighbors = new Map(ids.map(id => [id, new Set()]));
  const edges = [];
  for (const link of links ?? []) {
    const from = endpoint(link?.from), to = endpoint(link?.to);
    if (!byId.has(from) || !byId.has(to)) continue;
    const kind = normalize(link.kind), reverse = reverseKinds.has(kind);
    const parallel = parallelKinds.has(kind), auxiliary = auxiliaryKinds.has(kind) || parallel;
    const readingFrom = reverse ? to : from, readingTo = reverse ? from : to;
    edges.push({ link, from, to, readingFrom, readingTo, reverse, auxiliary, parallel,
      reason: parallel ? 'Exact relationship kind denotes parallel alternatives, not progression.'
        : auxiliary ? 'Exact relationship kind denotes supporting/contextual structure, not progression.'
        : reverse ? 'Exact relationship kind reverses reading order; original endpoints remain unchanged.'
          : forwardKinds.has(kind) ? 'Exact relationship kind supplies forward reading order.'
            : 'Unknown relationship: structural from→to inference only, not a business fact.' });
    neighbors.get(from).add(to); neighbors.get(to).add(from);
  }
  edges.sort((a, b) => compare(a.readingFrom, b.readingFrom) || compare(a.readingTo, b.readingTo)
    || compare(normalize(a.link.kind), normalize(b.link.kind)) || compare(String(a.link.id ?? ''), String(b.link.id ?? '')));
  const visited = new Set();
  let groupTop = 80;
  for (const root of ids) {
    if (visited.has(root)) continue;
    const members = [], queue = [root]; visited.add(root);
    for (let i = 0; i < queue.length; i++) {
      const id = queue[i]; members.push(id);
      for (const next of sorted(neighbors.get(id))) if (!visited.has(next)) { visited.add(next); queue.push(next); }
    }
    members.sort(compare);
    const memberSet = new Set(members), groupId = `group:${root}`;
    const groupEdges = edges.filter(edge => memberSet.has(edge.from));
    const isolated = members.length === 1 && groupEdges.length === 0;
    const allAuxiliary = members.every(id => auxiliaryTypes.has(type.get(id)));
    const core = members.filter(id => allAuxiliary || !auxiliaryTypes.has(type.get(id)));
    const coreSet = new Set(core);
    // In all-auxiliary graphs, degrade explicitly to structure, rather than
    // invent a semantic main story. Otherwise support edges never extend it.
    const progress = groupEdges.filter(edge => coreSet.has(edge.readingFrom) && coreSet.has(edge.readingTo)
      && !edge.parallel && (allAuxiliary || !edge.auxiliary));
    const noProgress = !isolated && !allAuxiliary && progress.length === 0;
    const outSets = new Map(core.map(id => [id, new Set()])), inSets = new Map(core.map(id => [id, new Set()]));
    for (const edge of progress) {
      outSets.get(edge.readingFrom).add(edge.readingTo); inSets.get(edge.readingTo).add(edge.readingFrom);
    }
    const out = new Map(core.map(id => [id, sorted(outSets.get(id))]));
    const incoming = new Map(core.map(id => [id, sorted(inSets.get(id))]));
    const sccs = stronglyConnected(core, out, incoming);
    const componentOf = new Map();
    const components = sccs.map((nodeIds, index) => {
      for (const id of nodeIds) componentOf.set(id, index);
      return { nodeIds, key: nodeIds[0], next: new Set(), prev: new Set(), rank: 0,
        cyclic: nodeIds.length > 1 || outSets.get(nodeIds[0]).has(nodeIds[0]) };
    });
    for (const edge of progress) {
      const a = componentOf.get(edge.readingFrom), b = componentOf.get(edge.readingTo);
      if (a !== b) { components[a].next.add(b); components[b].prev.add(a); }
    }
    const degree = components.map(component => component.prev.size);
    const ready = components.map((_, i) => i).filter(i => degree[i] === 0), topology = [];
    while (ready.length) {
      ready.sort((a, b) => compare(components[b].key, components[a].key));
      const index = ready.pop(), component = components[index]; topology.push(index);
      for (const next of component.next) {
        components[next].rank = Math.max(components[next].rank, component.rank + 1);
        if (--degree[next] === 0) ready.push(next);
      }
    }
    // Parallel alternatives share a stage only when contracting their stages
    // keeps the progression DAG acyclic. Contradictory declarations retain
    // structural ranks instead of flattening a real forward path into one rank.
    const stageRanks = stageOf => {
      const stageIds = sorted(new Set(stageOf));
      const next = new Map(stageIds.map(id => [id, new Set()]));
      const indegree = new Map(stageIds.map(id => [id, 0]));
      for (let i = 0; i < components.length; i++) for (const j of components[i].next) {
        const a = stageOf[i], b = stageOf[j];
        if (a === b) return null;
        if (!next.get(a).has(b)) { next.get(a).add(b); indegree.set(b, indegree.get(b) + 1); }
      }
      const queue = stageIds.filter(id => indegree.get(id) === 0);
      const ranks = new Map(stageIds.map(id => [id, 0]));
      for (let i = 0; i < queue.length; i++) for (const nextId of next.get(queue[i])) {
        ranks.set(nextId, Math.max(ranks.get(nextId), ranks.get(queue[i]) + 1));
        indegree.set(nextId, indegree.get(nextId) - 1);
        if (indegree.get(nextId) === 0) queue.push(nextId);
      }
      return queue.length === stageIds.length ? ranks : null;
    };
    let stages = components.map((_, i) => i);
    for (const edge of groupEdges) if (edge.parallel && coreSet.has(edge.from) && coreSet.has(edge.to)) {
      const a = stages[componentOf.get(edge.from)], b = stages[componentOf.get(edge.to)];
      if (a === b) continue;
      const candidate = stages.map(stage => stage === b ? a : stage);
      const ranks = stageRanks(candidate);
      if (ranks) {
        stages = candidate;
        components.forEach((component, index) => { component.rank = ranks.get(stages[index]); });
      }
    }
    const stagesWithIncoming = new Set(), stagesWithOutgoing = new Set();
    components.forEach((component, index) => {
      for (const next of component.next) { stagesWithOutgoing.add(stages[index]); stagesWithIncoming.add(stages[next]); }
    });
    const representative = component => [...component.nodeIds].sort((a, b) => {
      const score = id => (entryTypes.has(type.get(id)) ? 4 : 0) + (resultTypes.has(type.get(id)) ? 2 : 0);
      return score(b) - score(a) || compare(a, b);
    })[0];
    // Explicit heuristic for complete source→sink paths: first prefer an exact
    // entry-type source (+2) and result-type sink (+1), then stage coverage and
    // known progression candidates, then stable ID paths. A large SCC counts as
    // ONE stage, so cyclic detail does not automatically displace real progress.
    // These boundary hints select a display spine, never assert cyclic entry/exit.
    const best = new Map();
    const better = (a, b) => !b || a.boundaryScore > b.boundaryScore
      || (a.boundaryScore === b.boundaryScore && (a.score > b.score || (a.score === b.score && compare(a.key, b.key) < 0)));
    for (const index of topology) {
      const c = components[index];
      const weight = 1000 + c.nodeIds.filter(id => progressTypes.has(type.get(id))).length;
      let chosen;
      if (!c.prev.size) chosen = { boundaryScore: 0, score: 0, path: [], key: '' };
      for (const previous of c.prev) if (better(best.get(previous), chosen)) chosen = best.get(previous);
      const path = [...chosen.path, index];
      best.set(index, { path, key: path.map(i => components[i].key).join('\u0000'), score: chosen.score + weight,
        boundaryScore: chosen.boundaryScore + (!c.prev.size && c.nodeIds.some(id => entryTypes.has(type.get(id))) ? 2 : 0)
          + (!c.next.size && c.nodeIds.some(id => resultTypes.has(type.get(id))) ? 1 : 0) });
    }
    let spine;
    for (const index of topology) if (!components[index].next.size && better(best.get(index), spine)) spine = best.get(index);
    const spineIds = isolated || noProgress ? [] : (spine?.path ?? []).map(i => representative(components[i]));
    const spineSet = new Set(spineIds), spineOrder = new Map(spineIds.map((id, i) => [id, i]));
    const entryIds = [], terminalIds = [], cycleIds = [];
    for (const c of components) {
      const cycleId = c.cyclic ? `cycle:${c.key}` : undefined;
      if (cycleId) cycleIds.push(cycleId);
      for (const id of c.nodeIds) {
        const stage = stages[componentOf.get(id)];
        const entry = !isolated && !noProgress && !c.cyclic && !stagesWithIncoming.has(stage);
        const terminal = !isolated && !noProgress && !c.cyclic && !stagesWithOutgoing.has(stage);
        if (entry) entryIds.push(id); if (terminal) terminalIds.push(id);
        nodeMeta.set(id, { role: isolated || noProgress ? 'independent' : spineSet.has(id) ? 'main' : 'branch',
          rank: c.rank, groupId, entry, terminal, ...(cycleId ? { cycleId } : {}),
          ...(spineSet.has(id) ? { order: spineOrder.get(id) + 1 } : {}),
          reason: isolated ? 'Isolated card: independent, with no invented entry or terminal.'
            : noProgress ? 'No progression relationships: supporting/parallel structure only; no invented spine, entry or terminal.'
              : allAuxiliary ? 'All nodes are auxiliary types: structural fallback only, not semantic progression.'
              : `${spineSet.has(id) ? 'Selected deterministic weighted source-to-sink spine' : 'Structural branch outside the selected spine'}; ${entryTypes.has(type.get(id)) ? 'exact entry type preference' : resultTypes.has(type.get(id)) ? 'exact result type preference' : progressTypes.has(type.get(id)) ? 'exact progression candidate type' : 'structural inference only'}${cycleId ? '; SCC cycle has no invented internal entry/terminal' : ''}.` });
      }
    }
    // Multi-source breadth-first attachment: support chains inherit their nearest
    // core anchor, never add ranks, and ties are settled by anchor ID, not input.
    const attachment = new Map(core.map(id => [id, { distance: 0, anchor: id }]));
    const frontier = [...core];
    for (let i = 0; i < frontier.length; i++) {
      const id = frontier[i], current = attachment.get(id);
      for (const next of sorted(neighbors.get(id))) {
        if (coreSet.has(next)) continue;
        const candidate = { distance: current.distance + 1, anchor: current.anchor }, old = attachment.get(next);
        if (!old || candidate.distance < old.distance || (candidate.distance === old.distance && compare(candidate.anchor, old.anchor) < 0)) {
          attachment.set(next, candidate); frontier.push(next);
        }
      }
    }
    for (const id of members) if (!coreSet.has(id)) {
      const anchorId = attachment.get(id).anchor;
      nodeMeta.set(id, { role: 'auxiliary', rank: nodeMeta.get(anchorId).rank, groupId, entry: false, terminal: false,
        anchorId, reason: 'Exact auxiliary type; nearest structural core anchor, same reading stage, excluded from spine scoring.' });
    }
    const progressSet = new Set(progress);
    for (const edge of groupEdges) {
      const a = nodeMeta.get(edge.readingFrom), b = nodeMeta.get(edge.readingTo);
      let kind, reason = edge.reason;
      if (isolated) kind = 'cross';
      else if (!progressSet.has(edge)) kind = edge.auxiliary || a.role === 'auxiliary' || b.role === 'auxiliary' ? 'auxiliary' : 'cross';
      else if (a.cycleId && a.cycleId === b.cycleId) {
        // Only cyclic SCC edges can be feedback. The display ordering inside a
        // cycle is arbitrary, not a claim that the business process backtracks.
        kind = compare(edge.readingFrom, edge.readingTo) >= 0 ? 'feedback' : 'branch';
        reason += ' Within a cyclic SCC; feedback denotes a structural loop only.';
      } else if (spineSet.has(edge.readingFrom) && spineSet.has(edge.readingTo)
        && spineOrder.get(edge.readingTo) === spineOrder.get(edge.readingFrom) + 1) kind = 'main';
      else kind = 'branch';
      edgeMeta.set(edge.link, { kind, readingFrom: edge.readingFrom, readingTo: edge.readingTo, reason });
    }
    groups.push({ id: groupId, nodeIds: members, spineIds, entryIds: entryIds.sort(compare), terminalIds: terminalIds.sort(compare), cycleIds: cycleIds.sort(compare) });

    // Each stage reserves its widest actual card; each crossed inter-stage gap
    // reserves a whole measured label. This is intentionally conservative for
    // long labels, and is not a promise of noncrossing or label-label routing.
    const maxRank = Math.max(0, ...members.map(id => nodeMeta.get(id).rank));
    const widths = Array(maxRank + 1).fill(0), gaps = Array(maxRank).fill(96);
    let labelHeight = 0;
    for (const id of members) {
      const rank = nodeMeta.get(id).rank;
      widths[rank] = Math.max(widths[rank], dimensions.get(id).width);
    }
    for (const edge of groupEdges) {
      const measured = get(labels, edge.link) ?? get(labels, edge.link.id);
      const width = dimension(measured?.width, 0), height = dimension(measured?.height, 0);
      labelHeight = Math.max(labelHeight, height);
      const a = nodeMeta.get(edge.readingFrom).rank, b = nodeMeta.get(edge.readingTo).rank;
      if (a === b) widths[a] = Math.max(widths[a], width + 48);
      for (let rank = Math.min(a, b); rank < Math.max(a, b); rank++) gaps[rank] = Math.max(gaps[rank], width + 48);
    }
    const columns = [80];
    for (let rank = 1; rank <= maxRank; rank++) columns[rank] = columns[rank - 1] + widths[rank - 1] + gaps[rank - 1];
    const maxHeight = Math.max(...members.map(id => dimensions.get(id).height));
    const laneStep = maxHeight + labelHeight + 64;
    const desired = new Map(), laneCounts = new Map();
    for (const id of core) {
      const meta = nodeMeta.get(id), size = dimensions.get(id);
      let lane = 0;
      if (meta.role === 'branch') {
        const ordinal = (laneCounts.get(meta.rank) ?? 0) + 1; laneCounts.set(meta.rank, ordinal);
        lane = Math.ceil(ordinal / 2) * (ordinal % 2 ? 1 : -1);
      }
      desired.set(id, { x: columns[meta.rank] + (widths[meta.rank] - size.width) / 2, y: lane * laneStep - size.height / 2 });
    }
    const auxCounts = new Map();
    for (const id of members) if (!coreSet.has(id)) {
      const meta = nodeMeta.get(id), anchor = desired.get(meta.anchorId), size = dimensions.get(id);
      const ordinal = (auxCounts.get(meta.anchorId) ?? 0) + 1; auxCounts.set(meta.anchorId, ordinal);
      const lane = Math.ceil(ordinal / 2) * (ordinal % 2 ? -1 : 1);
      desired.set(id, { x: columns[meta.rank] + (widths[meta.rank] - size.width) / 2,
        y: anchor.y + dimensions.get(meta.anchorId).height / 2 + lane * laneStep - size.height / 2 });
    }
    const minimum = Math.min(...members.map(id => desired.get(id).y));
    for (const id of members) {
      const p = desired.get(id);
      positions.set(id, { x: p.x, y: p.y - minimum + groupTop });
    }
    // Resolve local lane conflicts before reserving the next topic's band, so
    // dense support bundles cannot leak into another component's default area.
    const localOccupied = [];
    for (const id of [...members].sort((a, b) => rolePriority[nodeMeta.get(a).role] - rolePriority[nodeMeta.get(b).role]
      || nodeMeta.get(a).rank - nodeMeta.get(b).rank || compare(a, b))) {
      const p = avoidObstacles(positions.get(id), dimensions.get(id), localOccupied);
      positions.set(id, p); localOccupied.push({ id, ...p, ...dimensions.get(id) });
    }
    groupTop = Math.max(...members.map(id => positions.get(id).y + dimensions.get(id).height)) + 160;
  }
  // Pins are obstacles from every component, including components laid out later.
  // Deterministic interval jumping resolves collisions in bounded O(n²) tests:
  // a card only moves down past an obstacle's bottom, never oscillates. It can
  // degrade an ideal band near manual overrides but never moves a pinned card.
  const occupied = [], automaticPositions = new Map(positions);
  const rectangle = (id, p) => ({ id, ...p, ...dimensions.get(id) });
  for (const id of ids) if (pinnedIds.has(id) && point(byId.get(id).position)) {
    const p = byId.get(id).position;
    positions.set(id, { x: p.x, y: p.y }); occupied.push(rectangle(id, p));
  }
  const movable = ids.filter(id => !(pinnedIds.has(id) && point(byId.get(id).position)))
    .sort((a, b) => rolePriority[nodeMeta.get(a).role] - rolePriority[nodeMeta.get(b).role]
      || compare(nodeMeta.get(a).groupId, nodeMeta.get(b).groupId) || nodeMeta.get(a).rank - nodeMeta.get(b).rank || compare(a, b));
  for (const id of movable) {
    const preferred = { ...positions.get(id) }, anchorId = nodeMeta.get(id).anchorId;
    if (anchorId) {
      // Attachments follow a manually displaced anchor, not its obsolete column.
      const previous = automaticPositions.get(anchorId), current = positions.get(anchorId);
      preferred.x += current.x - previous.x; preferred.y += current.y - previous.y;
    }
    const p = avoidObstacles(preferred, dimensions.get(id), occupied);
    positions.set(id, p); occupied.push(rectangle(id, p));
  }
  // Map iteration order, as well as its values, is stable under input reversal.
  return { positions: new Map(ids.map(id => [id, positions.get(id)])),
    nodeMeta: new Map(ids.map(id => [id, nodeMeta.get(id)])), edgeMeta, groups };
}
