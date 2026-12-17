import CoreGraphics
import Foundation

/// A display column can use slack between a node's earliest stage and its
/// successors. This never changes ReadingNode.rank or the direction of an edge.
struct BranchLayout {
  struct Link {
    let a, b: Int
    let label: CGSize
  }

  let ids: [String]
  let sizes: [CGSize]
  let links: [Link]
  let main: [Bool]
  let fixed: [Bool]
  let stages: [Int]
  let attached: [[Int]]
  let core: [Int]
  private var incoming, outgoing, neighbors: [[Int]]
  private var column, row: [Int]
  private let width: Int
  private var side: [Int]
  private var loads: [[Int]]

  init(
    ids: [String], nodes: [String: ReadingNode], sizes: [CGSize], links: [Link],
    parallel: Set<Int>
  ) {
    self.ids = ids
    self.sizes = sizes
    self.links = links
    let index = Dictionary(uniqueKeysWithValues: ids.enumerated().map { ($1, $0) })
    let meta = ids.map { nodes[$0]! }
    main = meta.map { $0.role == "main" }
    fixed = meta.indices.map {
      meta[$0].role != "branch" || meta[$0].cycleId != nil || parallel.contains($0)
    }
    stages = meta.map(\.rank)
    // Very wide fan-outs otherwise collapse hundreds of leaves into a
    // single column. Open extra columns only for movable descendants.
    let rankCount = (stages.max() ?? 0) + 1
    let movable = fixed.filter { !$0 }.count
    width = max(rankCount, Int(ceil(sqrt(Double(movable) * 0.8))))
    column = stages
    row = Array(repeating: 0, count: ids.count)
    side = row
    loads = Array(repeating: Array(repeating: 0, count: width), count: 2)
    var extras = [[Int]](repeating: [], count: ids.count)
    core = meta.indices.filter { meta[$0].anchorId == nil }
    for i in meta.indices {
      if let a = meta[i].anchorId, let parent = index[a] { extras[parent].append(i) }
    }
    // A suggestion can itself be anchored to an evidence card.
    for i in core {
      extras[i] = extras[i].flatMap { [$0] + extras[$0] }
    }
    attached = extras
    incoming = [[Int]](repeating: [], count: ids.count)
    outgoing = incoming
    neighbors = incoming
    for link in links {
      let a = link.a
      let b = link.b
      neighbors[a].append(b)
      neighbors[b].append(a)
      if stages[a] < stages[b] {
        incoming[b].append(a)
        outgoing[a].append(b)
      }
    }
  }

  private func limits(_ i: Int) -> ClosedRange<Int> {
    if fixed[i] { return stages[i]...stages[i] }
    let earliest = incoming[i].reduce(stages[i]) { max($0, column[$1] + 1) }
    let latest = outgoing[i].reduce(width - 1) { min($0, column[$1] - 1) }
    return earliest...latest
  }

  // Pull short paths towards their joins. Keep a small set of candidates
  // even when the graph spans thousands of columns.
  private mutating func distribute() {
    var population = [Int](repeating: 0, count: width)
    for i in core { population[column[i]] += 1 + attached[i].count }
    let order = core.filter { !fixed[$0] }.sorted {
      stages[$0] == stages[$1] ? $0 < $1 : stages[$0] > stages[$1]
    }
    for pass in 0..<4 {
      for i in (pass.isMultiple(of: 2) ? order : order.reversed()) {
        let range = limits(i)
        if range.lowerBound == range.upperBound { continue }
        let x = column[i]
        population[x] -= 1 + attached[i].count
        let target = neighbors[i].reduce(0) { $0 + column[$1] } / max(1, neighbors[i].count)
        let candidates =
          range.upperBound - range.lowerBound <= 16
          ? Array(range)
          : [
            x, range.lowerBound, range.upperBound,
            min(range.upperBound, max(range.lowerBound, target)),
            range.lowerBound + i % range.count,
          ]
        func cost(_ c: Int) -> Int {
          let length = neighbors[i].reduce(0) { $0 + abs(column[$1] - c) }
          return 5 * length + 7 * population[c] + abs(c - stages[i])
        }
        column[i] = candidates.min { cost($0) < cost($1) }!
        population[column[i]] += 1 + attached[i].count
      }
    }
  }

  // Cut at the main path. Assign an entire connected branch to one side
  // using its actual footprint, including any dependent cards.
  private mutating func assignSides() {
    var visited = Set<Int>()
    var groups = [[Int]]()
    for i in core where !main[i] && visited.insert(i).inserted {
      var group = [i]
      var j = 0
      while j < group.count {
        for v in neighbors[group[j]] where !main[v] && visited.insert(v).inserted {
          group.append(v)
        }
        j += 1
      }
      groups.append(group)
    }
    groups.sort { $0.count == $1.count ? $0[0] < $1[0] : $0.count > $1.count }
    for group in groups {
      var count = [Int: Int]()
      for i in group { count[column[i], default: 0] += 1 + attached[i].count }
      let cost = loads.map { load in count.reduce(0) { $0 + load[$1.key] * $1.value } }
      let band = cost[0] <= cost[1] ? 0 : 1
      for i in group { side[i] = band == 0 ? -1 : 1 }
      for (x, n) in count { loads[band][x] += n }
    }
    // A main-line annotation occupies the inner slot, never the far side of
    // all existing branches. Keep its direction stable on equal loads.
    var occupied = Array(repeating: Array(repeating: 0, count: width), count: 2)
    for i in core where main[i] {
      let x = column[i]
      for a in attached[i] {
        let band = loads[0][x] < loads[1][x] ? 0 : 1
        occupied[band][x] += 1
        loads[band][x] += 1
        row[a] = (band == 0 ? -1 : 1) * occupied[band][x]
        column[a] = x
      }
    }
    // Nodes closest to a split or join take the inner lanes first.
    for group in groups {
      let first = group.filter { i in neighbors[i].contains { main[$0] } }
      var queue = first.isEmpty ? [group[0]] : first
      var placed = Set(queue)
      var k = 0
      while k < queue.count {
        let i = queue[k]
        let x = column[i]
        let band = side[i] < 0 ? 0 : 1
        row[i] = side[i] * (occupied[band][x] + 1)
        occupied[band][x] += 1 + attached[i].count
        for v in neighbors[i] where !main[v] && placed.insert(v).inserted { queue.append(v) }
        k += 1
      }
    }
  }

  private mutating func align() {
    let branches = core.filter { !main[$0] }
    if branches.isEmpty { return }
    let lanes = Dictionary(grouping: branches) { column[$0] * 2 + (side[$0] > 0 ? 1 : 0) }
    let keys = lanes.keys.sorted()
    // Alternating barycentre sweeps also work on large fan-outs.
    for pass in 0..<4 {
      for key in (pass.isMultiple(of: 2) ? keys : keys.reversed()) {
        let group = lanes[key]!
        if group.count < 2 { continue }
        var next = group.map { abs(row[$0]) }.min()!
        var values = [(Int, Double)]()
        for i in group {
          let sum = neighbors[i].reduce(0) { $0 + abs(row[$1]) }
          values.append((i, Double(sum) / Double(max(1, neighbors[i].count))))
        }
        values.sort { $0.1 == $1.1 ? $0.0 < $1.0 : $0.1 < $1.1 }
        for (i, _) in values {
          row[i] = side[i] * next
          next += attached[i].count + 1
        }
      }
    }
    // Bounded local search. Test free slots and adjacent swaps against the
    // actual links, rather than evaluating permutations of a whole layer.
    guard ids.count <= 72, links.count <= 120 else { return }
    let height = max(loads[0].max()!, loads[1].max()!)
    let incident = Dictionary(grouping: links.flatMap { [($0.a, $0), ($0.b, $0)] }, by: { $0.0 })
      .mapValues { $0.map { $0.1 } }
    for pass in 0..<5 {
      var changed = false
      for i in (pass.isMultiple(of: 2) ? branches : branches.reversed()) {
        let x = column[i]
        let y = row[i]
        let sign = side[i]
        var best = (x, y)
        let local = incident[i] ?? []
        var cost = score(local) + occupancy(i)
        for c in limits(i) {
          let others = ids.indices.filter { $0 != i && column[$0] == c && row[$0] * sign > 0 }
          let maxRow = height + 1
          for slot in 1...maxRow {
            if others.contains(where: { j in
              let start = abs(row[j])
              return slot <= start + attached[j].count && start <= slot + attached[i].count
            }) {
              continue
            }
            column[i] = c
            row[i] = sign * slot
            let trial = score(local) + occupancy(i)
            if trial < cost {
              cost = trial
              best = (c, row[i])
            }
          }
        }
        column[i] = best.0
        row[i] = best.1
        if best != (x, y) { changed = true }
        let range = limits(i)
        for j in branches
        where i != j && side[j] == sign && attached[i].count == attached[j].count
          && abs(column[j] - column[i]) <= 3
          && range.contains(column[j]) && limits(j).contains(column[i])
        {
          let both = local + (incident[j] ?? [])
          let old = score(both) + occupancy(i) + occupancy(j)
          row.swapAt(i, j)
          column.swapAt(i, j)
          if score(both) + occupancy(i) + occupancy(j) < old {
            changed = true
          } else {
            row.swapAt(i, j)
            column.swapAt(i, j)
          }
        }
      }
      if !changed { break }
    }
  }

  private func occupancy(_ i: Int) -> Int {
    let x = column[i]
    let y = row[i]
    let outer = abs(y) + attached[i].count
    var total = 3 * outer * outer
    for link in links {
      let a = link.a
      let b = link.b
      if i == a || i == b || x < min(column[a], column[b]) || x > max(column[a], column[b]) {
        continue
      }
      let dx = column[b] - column[a]
      let dy = row[b] - row[a]
      for lane in 0...attached[i].count {
        let v = y + side[i] * lane
        if v >= min(row[a], row[b]) && v <= max(row[a], row[b])
          && abs(dx * (v - row[a]) - dy * (x - column[a])) * 3 <= max(abs(dx), abs(dy))
        {
          total += 14
        }
      }
    }
    return total
  }

  private func score(_ local: [Link]) -> Int {
    func turn(_ a: Int, _ b: Int, _ c: Int) -> Int {
      (column[b] - column[a]) * (row[c] - row[a]) - (row[b] - row[a]) * (column[c] - column[a])
    }
    var total = 0
    for e in local {
      let a = e.a
      let b = e.b
      let dx = abs(column[a] - column[b])
      let dy = abs(row[a] - row[b])
      let leaf = neighbors[a].count == 1 || neighbors[b].count == 1
      total += dx * (leaf ? 65 : 28) + dy * 15 + (dy == 0 ? 0 : 12)
      for f in links {
        let c = f.a
        let d = f.b
        if a == c || b == d || a == d || b == c { continue }
        if max(column[a], column[b]) <= min(column[c], column[d])
          || max(column[c], column[d]) <= min(column[a], column[b])
        {
          continue
        }
        if turn(a, b, c) * turn(a, b, d) < 0 && turn(c, d, a) * turn(c, d, b) < 0 { total += 40 }
      }
      if dx > 1 || dy > 1 {
        for j in core
        where j != a && j != b && column[j] >= min(column[a], column[b])
          && column[j] <= max(column[a], column[b]) && row[j] >= min(row[a], row[b])
          && row[j] <= max(row[a], row[b])
        {
          if abs(turn(a, b, j)) * 3 <= max(dx, dy) { total += 14 }
        }
      }
    }
    return total
  }

  mutating func positions() -> [CGPoint] {
    distribute()
    assignSides()
    align()
    for i in core where !main[i] {
      for (j, a) in attached[i].enumerated() {
        row[a] = row[i] + side[i] * (j + 1)
        column[a] = column[i]
      }
    }
    // Prefer an unused slot beside a branch over extending the whole
    // diagram by one row just for its annotation.
    var occupied = Set(ids.indices.map { row[$0] * width + column[$0] })
    for i in core where !main[i] && attached[i].count == 1 {
      let a = attached[i][0]
      let target = column[i] + 1
      if target < width && !occupied.contains(row[i] * width + target)
        && !neighbors[i].contains(where: { column[$0] > column[i] && row[$0] == row[i] })
      {
        occupied.remove(row[a] * width + column[a])
        row[a] = row[i]
        column[a] = target
        occupied.insert(row[a] * width + column[a])
      }
    }
    var widths = [CGFloat](repeating: 0, count: width)
    var heights = [Int: CGFloat]()
    for i in ids.indices {
      widths[column[i]] = max(widths[column[i]], sizes[i].width)
      heights[row[i]] = max(heights[row[i]] ?? 0, sizes[i].height)
    }
    // Reserve space only where a label can actually occur. A long shortcut
    // must not make every intervening column wider.
    var gaps = [CGFloat](repeating: 96, count: width)
    var traffic = [Int](repeating: 0, count: width + 1)
    for e in links {
      let l = min(column[e.a], column[e.b])
      let r = max(column[e.a], column[e.b])
      traffic[l] += 1
      traffic[r] -= 1
      if r == l + 1 {
        gaps[l] = max(gaps[l], main[e.a] && main[e.b] ? 120 : 96, min(184, e.label.width + 32))
      }
    }
    var x = [CGFloat](repeating: 80, count: width)
    var density = 0
    for i in 1..<width {
      density += traffic[i - 1]
      if widths[i - 1] == 0 {
        x[i] = x[i - 1]
        continue
      }
      x[i] = x[i - 1] + widths[i - 1] + gaps[i - 1] + CGFloat(min(5, max(0, density - 3)) * 8)
    }
    var y = [Int: CGFloat]()
    var bottom: CGFloat = 0
    for lane in heights.keys.sorted() {
      let h = heights[lane]!
      y[lane] = bottom + h / 2
      bottom += h + (lane == -1 || lane == 0 ? 76 : 56)
    }
    return ids.indices.map { i in
      CGPoint(
        x: x[column[i]] + (widths[column[i]] - sizes[i].width) / 2,
        y: y[row[i]]! - sizes[i].height / 2)
    }
  }
}
