import CoreGraphics
import Foundation

/// Axis-aligned centreline. Each corner is rounded inside the clearance
/// reserved by the router. The end tangent is always normal to the card.
struct Connector {
  let points: [CGPoint]
  let path: CGPath
  let bounds: CGRect
  let length: CGFloat
  var start: CGPoint { points[0] }
  var end: CGPoint { points[points.count - 1] }
  var tangent: CGPoint { points[points.count - 2] }

  init(_ vertices: [CGPoint], radius: CGFloat = 14) {
    var p = [CGPoint]()
    for v in vertices where p.last != v {
      if p.count >= 2 {
        let a = p[p.count - 2]
        let b = p[p.count - 1]
        if (v.x == b.x && a.x == b.x) || (v.y == b.y && a.y == b.y) { p.removeLast() }
      }
      p.append(v)
    }
    if p.count < 2 { p.append(vertices.last!) }
    points = p
    let line = CGMutablePath()
    line.move(to: p[0])
    var total: CGFloat = 0
    for i in 1..<p.count {
      let a = p[i - 1]
      let b = p[i]
      let d = hypot(b.x - a.x, b.y - a.y)
      total += d
      if i + 1 == p.count {
        line.addLine(to: b)
        break
      }
      let c = p[i + 1]
      let next = hypot(c.x - b.x, c.y - b.y)
      let r = min(radius, d * 0.48, next * 0.48)
      if r <= 0 {
        line.addLine(to: b)
        continue
      }
      line.addLine(to: CGPoint(x: b.x + (a.x - b.x) * r / d, y: b.y + (a.y - b.y) * r / d))
      line.addQuadCurve(
        to: CGPoint(x: b.x + (c.x - b.x) * r / next, y: b.y + (c.y - b.y) * r / next), control: b)
    }
    path = line
    bounds = line.boundingBoxOfPath.insetBy(dx: -1, dy: -1)
    length = total
  }

  func point(_ t: CGFloat) -> CGPoint {
    var distance = length * t
    for (a, b) in zip(points, points.dropFirst()) {
      let d = hypot(b.x - a.x, b.y - a.y)
      if d > 0 && distance <= d {
        return CGPoint(x: a.x + (b.x - a.x) * distance / d, y: a.y + (b.y - a.y) * distance / d)
      }
      distance -= d
    }
    return end
  }

  // A lightweight preview while dragging. Full routing runs on release.
  static func preview(_ a: CGRect, _ b: CGRect) -> Connector {
    let dir: CGFloat = a.midX <= b.midX ? 1 : -1
    let start = CGPoint(x: a.midX + dir * a.width / 2, y: a.midY)
    let end = CGPoint(x: b.midX - dir * b.width / 2, y: b.midY)
    let mid = (start.x + end.x) / 2
    return Connector([start, CGPoint(x: mid, y: start.y), CGPoint(x: mid, y: end.y), end])
  }
}

private struct RouteQueue {
  struct Entry: Comparable {
    let priority, cost: CGFloat
    let state: Int
    static func < (a: Entry, b: Entry) -> Bool {
      if a.priority != b.priority { return a.priority < b.priority }
      if a.cost != b.cost { return a.cost > b.cost }
      return a.state < b.state
    }
  }
  private var items = [Entry]()
  mutating func push(_ item: Entry) {
    var i = items.count
    items.append(item)
    while i > 0 {
      let parent = (i - 1) / 2
      guard item < items[parent] else { break }
      items[i] = items[parent]
      i = parent
    }
    items[i] = item
  }
  mutating func pop() -> Entry? {
    guard let result = items.first else { return nil }
    let last = items.removeLast()
    if items.isEmpty { return result }
    var i = 0
    while i * 2 + 1 < items.count {
      var child = i * 2 + 1
      if child + 1 < items.count && items[child + 1] < items[child] { child += 1 }
      if last <= items[child] { break }
      items[i] = items[child]
      i = child
    }
    items[i] = last
    return result
  }
}

/// Coordinate-compressed rectilinear search. No bitmap or dense |X| × |Y|
/// allocation. Only cells touched by a search acquire distance entries.
struct EdgeRouter {
  private let xs, ys: [CGFloat]
  private let ix, iy: [CGFloat: Int]
  private let clearance: CGFloat
  private var obstacles = [Tile: [CGRect]]()
  private var used = Set<Int>()
  private var occupiedPorts = Set<Int>()
  private var lanes = Set<Int>()
  private var blocked = [Int: Bool]()
  private struct Tile: Hashable {
    let x, y: Int
    init(x: Int, y: Int) {
      self.x = x
      self.y = y
    }
    init(_ p: CGPoint) {
      x = Int(floor(max(-1e12, min(1e12, p.x)) / 256))
      y = Int(floor(max(-1e12, min(1e12, p.y)) / 256))
    }
  }
  private struct Port {
    let cell, axis: Int
    let tip: CGPoint
    let bias: CGFloat
  }

  init(_ boxes: [String: CGRect], degrees: [String: Int], clearance: CGFloat = 22) {
    self.clearance = clearance
    var x = Set<CGFloat>()
    var y = Set<CGFloat>()
    for (id, r) in boxes {
      let expanded = r.insetBy(dx: -clearance, dy: -clearance)
      let first = Tile(expanded.origin)
      let last = Tile(CGPoint(x: expanded.maxX, y: expanded.maxY))
      for a in first.x...last.x {
        for b in first.y...last.y {
          let key = Tile(x: a, y: b)
          obstacles[key, default: []].append(expanded.insetBy(dx: 0.001, dy: 0.001))
        }
      }
      x.formUnion([r.minX - clearance, r.midX, r.maxX + clearance])
      y.formUnion([r.minY - clearance, r.midY, r.maxY + clearance])
      if degrees[id, default: 0] > 1 {
        x.formUnion([r.midX - 32, r.midX + 32])
        y.formUnion([r.midY - 22, r.midY + 22])
      }
    }
    xs = x.sorted()
    ys = y.sorted()
    ix = Dictionary(uniqueKeysWithValues: xs.enumerated().map { ($1, $0) })
    iy = Dictionary(uniqueKeysWithValues: ys.enumerated().map { ($1, $0) })
  }

  private func point(_ cell: Int) -> CGPoint {
    CGPoint(x: xs[cell % xs.count], y: ys[cell / xs.count])
  }

  // Adjacent grid vertices cannot span an entire card: every obstacle has
  // both of its boundary coordinates on the grid.
  private func obstructed(_ p: CGPoint) -> Bool {
    obstacles[Tile(p)]?.contains(where: { $0.contains(p) }) == true
  }
  private func ports(_ r: CGRect, extra: Bool) -> [Port] {
    var result = [Port]()
    func add(_ x: CGFloat, _ y: CGFloat, _ dx: CGFloat, _ dy: CGFloat, _ bias: CGFloat) {
      let tip = CGPoint(x: x, y: y)
      let q = CGPoint(x: x + dx * clearance, y: y + dy * clearance)
      guard !obstructed(q), let col = ix[q.x], let row = iy[q.y] else { return }
      result.append(Port(cell: row * xs.count + col, axis: dx == 0 ? 1 : 0, tip: tip, bias: bias))
    }
    for k: CGFloat in extra ? [0, -1, 1] : [0] {
      let bias: CGFloat = k == 0 ? 0 : 32
      add(r.minX, r.midY + k * 22, -1, 0, bias)
      add(r.maxX, r.midY + k * 22, 1, 0, bias)
      add(r.midX + k * 32, r.minY, 0, -1, bias)
      add(r.midX + k * 32, r.maxY, 0, 1, bias)
    }
    return result
  }

  mutating func connect(
    _ a: CGRect, _ b: CGRect, multiA: Bool, multiB: Bool,
    loop: Bool, feedback: Bool
  ) -> Connector? {
    var starts = ports(a, extra: multiA)
    var ends = ports(b, extra: multiB)
    if loop {
      // Self-loops enter and exit at separate ports on the same free side.
      for horizontal in [true, false] {
        for first in starts where first.axis == (horizontal ? 0 : 1) && first.bias > 0 {
          let p = point(first.cell)
          for last in ends where first.cell != last.cell && last.bias > 0 && last.axis == first.axis
          {
            let q = point(last.cell)
            if (horizontal ? p.x == q.x : p.y == q.y)
              && !obstructed(CGPoint(x: (p.x + q.x) / 2, y: (p.y + q.y) / 2))
              && !occupiedPorts.contains(first.cell * 2 + first.axis)
            {
              occupiedPorts.insert(first.cell * 2 + first.axis)
              occupiedPorts.insert(last.cell * 2 + last.axis)
              return Connector([first.tip, p, q, last.tip], radius: min(12, clearance / 2))
            }
          }
        }
      }
      starts = starts.filter { $0.bias > 0 }
      ends = ends.filter { $0.bias == 0 }
    }
    guard !starts.isEmpty && !ends.isEmpty else { return nil }
    let destinations = Dictionary(grouping: ends, by: \.cell)
    var queue = RouteQueue()
    var cost = [Int: CGFloat]()
    var parent = [Int: Int]()
    var best = CGFloat.infinity
    var final = -1
    var end = CGPoint.zero
    let stride = xs.count
    let size = xs.count * ys.count
    let bend: CGFloat = 38
    func penalty(_ port: Port) -> CGFloat {
      var c = port.bias + (occupiedPorts.contains(port.cell * 2 + port.axis) ? 180 : 0)
      if feedback && port.axis == 1 { c += 80 }
      return c
    }
    func enqueue(_ state: Int, _ value: CGFloat, _ previous: Int) {
      if value >= cost[state, default: .infinity] { return }
      let p = point(state / 2)
      let h =
        max(0, abs(b.midX - p.x) - b.width / 2 - clearance)
        + max(0, abs(b.midY - p.y) - b.height / 2 - clearance)
      if value + h >= best { return }
      cost[state] = value
      parent[state] = previous
      queue.push(.init(priority: value + h, cost: value, state: state))
    }
    for (i, s) in starts.enumerated() { enqueue(2 * s.cell + s.axis, penalty(s), -i - 1) }
    while let item = queue.pop() {
      if item.priority >= best { break }
      let state = item.state
      let cell = state / 2
      let axis = state % 2
      if cost[state] != item.cost { continue }
      if let targets = destinations[cell] {
        for target in targets {
          let v = item.cost + penalty(target) + (target.axis == axis ? 0 : bend)
          if v < best {
            best = v
            final = state
            end = target.tip
          }
        }
      }
      let p = point(cell)
      for (next, dir) in [(cell - 1, 0), (cell + 1, 0), (cell - stride, 1), (cell + stride, 1)] {
        if next < 0 || next >= size || (dir == 0 && next / stride != cell / stride) { continue }
        let q = point(next)
        let segment = 2 * min(cell, next) + dir
        let length = abs(p.x - q.x) + abs(p.y - q.y)
        var v = item.cost + length + (dir == axis ? 0 : bend)
        if used.contains(segment) { v += length * 2.5 + 14 }
        if lanes.contains(next * 2 + 1 - dir) { v += 100 }
        if v >= best || v >= cost[2 * next + dir, default: .infinity] { continue }
        if let blocked = blocked[segment] {
          if blocked { continue }
        } else {
          let hit = obstructed(CGPoint(x: (p.x + q.x) / 2, y: (p.y + q.y) / 2))
          blocked[segment] = hit
          if hit { continue }
        }
        enqueue(2 * next + dir, v, state)
      }
    }
    guard final >= 0 else { return nil }
    var result = [end]
    var state = final
    while state >= 0 {
      let cell = state / 2
      result.append(point(cell))
      let prev = parent[state]!
      if prev >= 0 {
        let dir = state % 2
        used.insert(2 * min(cell, prev / 2) + dir)
        lanes.insert(2 * cell + dir)
        lanes.insert(2 * (prev / 2) + dir)
      }
      state = prev
    }
    let source = starts[-state - 1]
    result.append(source.tip)
    occupiedPorts.insert(2 * source.cell + source.axis)
    occupiedPorts.insert(2 * (final / 2) + (end.x == point(final / 2).x ? 1 : 0))
    return Connector(result.reversed(), radius: min(14, clearance * 0.7))
  }
}
