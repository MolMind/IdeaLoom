import CoreGraphics
import Foundation

// Use the web comparator even for ids outside the basic multilingual plane.
func readingLess(_ lhs: String, _ rhs: String) -> Bool {
  lhs.utf16.lexicographicallyPrecedes(rhs.utf16)
}
private struct Vocabulary: Decodable {
  let entryTypes, resultTypes, progressTypes, auxiliaryTypes, auxiliaryKinds, parallelKinds,
    reverseKinds: Set<String>
  static let shared: Vocabulary = {
    guard let url = Bundle.main.url(forResource: "reading-vocabulary", withExtension: "json"),
      let data = try? Data(contentsOf: url),
      let words = try? JSONDecoder().decode(Vocabulary.self, from: data)
    else { preconditionFailure("Missing bundled reading vocabulary") }
    return words
  }()
  static func normalize(_ s: String) -> String {
    s.trimmingCharacters(in: .whitespacesAndNewlines)
      .replacingOccurrences(of: "([a-z])([A-Z])", with: "$1 $2", options: .regularExpression)
      .replacingOccurrences(of: "[_-]+", with: " ", options: .regularExpression)
      .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression).lowercased()
  }
}

struct ReadingNode: Encodable {
  let role: String
  let groupId: String
  let rank: Int
  var entry = false, terminal = false
  var cycleId: String?
  var order: Int?
  var anchorId: String?
  func badge(_ english: Bool) -> String {
    var parts = [String]()
    if entry { parts.append(english ? "Start" : "起点") }
    if cycleId != nil { parts.append(english ? "Cycle" : "循环") }
    switch role {
    case "main": parts.append((english ? "Main " : "主线 ") + String(order ?? 1))
    case "branch": parts.append(english ? "Branch" : "分支")
    case "auxiliary": parts.append(english ? "Support" : "辅助")
    default: parts.append(english ? "Independent" : "独立记录")
    }
    if terminal { parts.append(english ? "Current end" : "当前落点") }
    return parts.joined(separator: " · ")
  }
}
struct ReadingEdge: Encodable {
  let kind: String, readingFrom: String, readingTo: String
}
private struct Arc {
  let index: Int, from: String, to: String, kind: String, id: String
  let auxiliary: Bool, parallel: Bool
  init(_ edge: Edge, _ index: Int, _ words: Vocabulary) {
    self.index = index
    kind = Vocabulary.normalize(edge.kind)
    let reversed = words.reverseKinds.contains(kind)
    from = reversed ? edge.to : edge.from
    to = reversed ? edge.from : edge.to
    id = edge.id ?? ""
    parallel = words.parallelKinds.contains(kind)
    auxiliary = parallel || words.auxiliaryKinds.contains(kind)
  }
  static func less(_ a: Arc, _ b: Arc) -> Bool {
    if a.from != b.from { return readingLess(a.from, b.from) }
    if a.to != b.to { return readingLess(a.to, b.to) }
    if a.kind != b.kind { return readingLess(a.kind, b.kind) }
    return readingLess(a.id, b.id)
  }
}
private struct Component {
  var ids: [String]
  var cyclic: Bool
  var next = Set<Int>(), previous = Set<Int>()
}
// Iterative Kosaraju. No recursion even for a long chain or a single large cycle.
private func components(_ core: [String], _ progress: [Arc]) -> ([Component], [String: Int]) {
  var out = [String: [String]]()
  var incoming = [String: [String]]()
  for e in progress {
    out[e.from, default: []].append(e.to)
    incoming[e.to, default: []].append(e.from)
  }
  var seen = Set<String>()
  var finish = [String]()
  for root in core where !seen.contains(root) {
    var stack = [(root, false)]
    while let (id, leave) = stack.popLast() {
      if leave {
        finish.append(id)
        continue
      }
      if !seen.insert(id).inserted { continue }
      stack.append((id, true))
      for next in (out[id] ?? []).reversed() where !seen.contains(next) {
        stack.append((next, false))
      }
    }
  }
  seen.removeAll()
  var list = [Component]()
  for root in finish.reversed() where seen.insert(root).inserted {
    var stack = [root]
    var members = [String]()
    while let id = stack.popLast() {
      members.append(id)
      for next in incoming[id] ?? [] where seen.insert(next).inserted { stack.append(next) }
    }
    list.append(
      Component(
        ids: members.sorted(by: readingLess),
        cyclic: members.count > 1 || out[root]?.contains(root) == true))
  }
  list.sort { readingLess($0.ids[0], $1.ids[0]) }
  var owner = [String: Int]()
  for (i, c) in list.enumerated() { for id in c.ids { owner[id] = i } }
  for e in progress {
    let a = owner[e.from]!
    let b = owner[e.to]!
    if a != b {
      list[a].next.insert(b)
      list[b].previous.insert(a)
    }
  }
  return (list, owner)
}

private struct Stages {
  let order: [Int], ranks: [Int]
  let hasIn: Set<Int>, hasOut: Set<Int>
  // A parallel merge is accepted only if the quotient DAG still has a topological order.
  init?(_ list: [Component], _ stage: [Int]) {
    var degree = [Int](repeating: 0, count: list.count)
    var ranks = degree
    var next = [Int: Set<Int>]()
    var hasIn = Set<Int>()
    for i in list.indices {
      for j in list[i].next {
        let a = stage[i]
        let b = stage[j]
        if a == b { return nil }
        if next[a, default: []].insert(b).inserted {
          degree[b] += 1
          hasIn.insert(b)
        }
      }
    }
    let unique = Set(stage)
    var queue = unique.filter { degree[$0] == 0 }.sorted()
    var i = 0
    while i < queue.count {
      let a = queue[i]
      i += 1
      for b in next[a] ?? [] {
        ranks[b] = max(ranks[b], ranks[a] + 1)
        degree[b] -= 1
        if degree[b] == 0 { queue.append(b) }
      }
    }
    guard queue.count == unique.count else { return nil }
    self.order = queue
    self.ranks = ranks
    self.hasIn = hasIn
    self.hasOut = Set(next.keys)
  }
}

// Store predecessor indices, not an ever-growing copy of each path.
private func spine(
  _ list: [Component], _ topology: [Int], _ types: [String: String], _ words: Vocabulary
) -> [String] {
  var parent = [Int?](repeating: nil, count: list.count)
  var boundary = [Int](repeating: 0, count: list.count)
  var score = boundary
  func path(_ tip: Int) -> [Int] {
    var result = [Int]()
    var cursor: Int? = tip
    while let i = cursor {
      result.append(i)
      cursor = parent[i]
    }
    return result.reversed()
  }
  func better(_ a: Int, _ b: Int) -> Bool {
    if boundary[a] != boundary[b] { return boundary[a] > boundary[b] }
    if score[a] != score[b] { return score[a] > score[b] }
    return path(a).lexicographicallyPrecedes(path(b))
  }
  var best: Int?
  for i in topology {
    let c = list[i]
    parent[i] = c.previous.min(by: better)
    if let p = parent[i] {
      boundary[i] = boundary[p]
      score[i] = score[p]
    }
    let names = c.ids.map { types[$0]! }
    score[i] += 1000 + names.filter { words.progressTypes.contains($0) }.count
    if c.previous.isEmpty && names.contains(where: words.entryTypes.contains) { boundary[i] += 2 }
    if c.next.isEmpty {
      if names.contains(where: words.resultTypes.contains) { boundary[i] += 1 }
      if best == nil || better(i, best!) { best = i }
    }
  }
  func preference(_ id: String) -> Int {
    (words.entryTypes.contains(types[id]!) ? 4 : 0)
      + (words.resultTypes.contains(types[id]!) ? 2 : 0)
  }
  guard let best else { return [] }
  return path(best).map { i in
    list[i].ids.min { a, b in
      let x = preference(a)
      let y = preference(b)
      return x == y ? readingLess(a, b) : x > y
    }!
  }
}

struct Reading {
  var points = [String: CGPoint]()
  var nodes = [String: ReadingNode]()
  var edges = [Int: ReadingEdge]()
  var order: [String: Int] { nodes.compactMapValues(\.order) }

  init(
    _ graph: Graph, sizes: [String: CGSize] = [:], labels: [Int: CGSize] = [:],
    pins: [String: CGPoint] = [:]
  ) {
    let words = Vocabulary.shared
    let real = graph.nodes.filter { graph.proposalAnchors[$0.id] == nil }
    let types = Dictionary(
      uniqueKeysWithValues: real.map { ($0.id, Vocabulary.normalize($0.type)) })
    let ids = types.keys.sorted(by: readingLess)
    var neighbors = [String: Set<String>]()
    var arcs = [Arc]()
    for (index, e) in graph.relations.enumerated() {
      guard types[e.from] != nil, types[e.to] != nil else {
        if graph.proposalAnchors[e.to] == e.from {
          edges[index] = ReadingEdge(kind: "auxiliary", readingFrom: e.from, readingTo: e.to)
        }
        continue
      }
      neighbors[e.from, default: []].insert(e.to)
      neighbors[e.to, default: []].insert(e.from)
      arcs.append(Arc(e, index, words))
    }
    let byOrigin = Dictionary(grouping: arcs, by: { $0.from })
    var seen = Set<String>()
    let proposals = Dictionary(
      grouping: graph.proposalAnchors.keys, by: { graph.proposalAnchors[$0]! })
    var placement = Placement(sizes: sizes, labels: labels)
    for root in ids where seen.insert(root).inserted {
      var members = [root]
      var i = 0
      while i < members.count {
        for n in neighbors[members[i]] ?? [] where seen.insert(n).inserted { members.append(n) }
        i += 1
      }
      members.sort(by: readingLess)
      let links = members.flatMap { byOrigin[$0] ?? [] }.sorted(by: Arc.less)
      let allAux = members.allSatisfy { words.auxiliaryTypes.contains(types[$0]!) }
      let core = members.filter { allAux || !words.auxiliaryTypes.contains(types[$0]!) }
      let coreSet = Set(core)
      let progress = links.filter {
        coreSet.contains($0.from) && coreSet.contains($0.to) && !$0.parallel
          && (allAux || !$0.auxiliary)
      }
      let independent = (members.count == 1 && links.isEmpty) || (!allAux && progress.isEmpty)
      let (list, owner) = components(core, progress)
      var stages = Array(list.indices)
      var dag = Stages(list, stages)!
      let main = independent ? [] : spine(list, dag.order, types, words)
      let order = Dictionary(uniqueKeysWithValues: main.enumerated().map { ($1, $0 + 1) })
      for edge in links where edge.parallel {
        guard let i = owner[edge.from], let j = owner[edge.to], stages[i] != stages[j] else {
          continue
        }
        let merged = stages.map { $0 == stages[j] ? stages[i] : $0 }
        if let trial = Stages(list, merged) {
          dag = trial
          stages = merged
        }
      }
      let group = "group:" + root
      for (index, c) in list.enumerated() {
        let stage = stages[index]
        let boundary = !independent && !c.cyclic
        for id in c.ids {
          let role = independent ? "independent" : order[id] == nil ? "branch" : "main"
          nodes[id] = ReadingNode(
            role: role, groupId: group, rank: dag.ranks[stage],
            entry: boundary && !dag.hasIn.contains(stage),
            terminal: boundary && !dag.hasOut.contains(stage),
            cycleId: c.cyclic ? "cycle:" + c.ids[0] : nil, order: order[id])
        }
      }
      // Sorted multi-source BFS settles nearest-anchor ties by stable ID.
      var frontier = core
      i = 0
      while i < frontier.count {
        let node = nodes[frontier[i]]!
        let anchor = node.anchorId ?? frontier[i]
        for n in neighbors[frontier[i]] ?? [] where nodes[n] == nil {
          nodes[n] = ReadingNode(
            role: "auxiliary", groupId: group, rank: node.rank, anchorId: anchor)
          frontier.append(n)
        }
        i += 1
      }
      let advancing = Set(progress.map(\.index))
      for e in links {
        let a = nodes[e.from]!
        let b = nodes[e.to]!
        let role: String
        if !advancing.contains(e.index) {
          role =
            (e.auxiliary || a.role == "auxiliary" || b.role == "auxiliary") ? "auxiliary" : "cross"
        } else if let cycle = a.cycleId, cycle == b.cycleId {
          role = readingLess(e.from, e.to) ? "branch" : "feedback"
        } else if let first = a.order, b.order == first + 1 {
          role = "main"
        } else {
          role = "branch"
        }
        edges[e.index] = ReadingEdge(kind: role, readingFrom: e.from, readingTo: e.to)
      }
      // Pending ideas share space with their anchor but never vote on the spine or ranks.
      var cards = members
      for id in members {
        for proposal in (proposals[id] ?? []).sorted(by: readingLess) {
          nodes[proposal] = ReadingNode(
            role: "auxiliary", groupId: group,
            rank: nodes[id]!.rank, anchorId: id)
          cards.append(proposal)
        }
      }
      placement.group(cards, links, nodes)
    }
    points = placement.finish(pins, nodes)
  }
}

// Index occupied rectangles by column, then jump down past every blocking interval.
private struct Obstacles {
  private var buckets = [Int: [CGRect]]()
  private func column(_ x: CGFloat) -> Int { Int(floor(max(-1e12, min(1e12, x)) / 320)) }
  mutating func add(_ box: CGRect) {
    for key in column(box.minX)...column(box.maxX) { buckets[key, default: []].append(box) }
  }
  func clear(_ rect: CGRect) -> CGRect {
    let gap: CGFloat = 24
    var items = [CGRect]()
    for key in column(rect.minX - gap)...column(rect.maxX + gap) {
      for other in buckets[key] ?? []
      where rect.minX < other.maxX + gap && rect.maxX + gap > other.minX
        && rect.minY < other.maxY + gap
      { items.append(other) }
    }
    var r = rect
    for other in items.sorted(by: { $0.minY < $1.minY }) {
      if r.maxY + gap <= other.minY { break }
      r.origin.y = max(r.minY, other.maxY + gap)
    }
    return r
  }
}
private struct Placement {
  let sizes: [String: CGSize], labels: [Int: CGSize]
  private var automatic = [String: CGPoint]()
  private var top: CGFloat = 80
  init(sizes: [String: CGSize], labels: [Int: CGSize]) {
    self.sizes = sizes
    self.labels = labels
  }
  private func size(_ id: String) -> CGSize { sizes[id] ?? CGSize(width: 260, height: 140) }
  private func before(_ a: String, _ b: String, _ nodes: [String: ReadingNode]) -> Bool {
    let x = nodes[a]!
    let y = nodes[b]!
    if x.role != y.role {
      let priority = ["main": 0, "independent": 1, "branch": 2, "auxiliary": 3]
      return priority[x.role]! < priority[y.role]!
    }
    if x.groupId != y.groupId { return readingLess(x.groupId, y.groupId) }
    return x.rank == y.rank ? readingLess(a, b) : x.rank < y.rank
  }
  mutating func group(_ members: [String], _ links: [Arc], _ nodes: [String: ReadingNode]) {
    let index = Dictionary(uniqueKeysWithValues: members.enumerated().map { ($1, $0) })
    var parallel = Set<Int>()
    var edges = [BranchLayout.Link]()
    for e in links {
      guard nodes[e.from]!.anchorId == nil && nodes[e.to]!.anchorId == nil else { continue }
      let a = index[e.from]!
      let b = index[e.to]!
      if e.parallel {
        parallel.insert(a)
        parallel.insert(b)
      }
      edges.append(.init(a: a, b: b, label: labels[e.index] ?? .zero))
    }
    var layout = BranchLayout(
      ids: members, nodes: nodes, sizes: members.map(size),
      links: edges, parallel: parallel)
    let points = layout.positions()
    var next = top
    for (id, point) in zip(members, points) {
      let origin = CGPoint(x: point.x, y: point.y + top)
      automatic[id] = origin
      next = max(next, origin.y + size(id).height + 160)
    }
    top = next
  }

  func finish(_ pins: [String: CGPoint], _ nodes: [String: ReadingNode]) -> [String: CGPoint] {
    if pins.isEmpty { return automatic }
    var result = automatic
    var occupied = Obstacles()
    for (id, point) in pins where result[id] != nil {
      result[id] = point
      occupied.add(CGRect(origin: point, size: size(id)))
    }
    for id in automatic.keys.sorted(by: { before($0, $1, nodes) }) where pins[id] == nil {
      var p = automatic[id]!
      if let parent = nodes[id]?.anchorId {
        p.x += result[parent]!.x - automatic[parent]!.x
        p.y += result[parent]!.y - automatic[parent]!.y
      }
      let box = occupied.clear(CGRect(origin: p, size: size(id)))
      result[id] = box.origin
      occupied.add(box)
    }
    return result
  }
}
