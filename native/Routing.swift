import AppKit
import CoreText

struct EdgeText {
  let lines: [String]
  let size: CGSize
  init(_ value: String) {
    guard !value.isEmpty else {
      lines = []
      size = .zero
      return
    }
    let attributes: [NSAttributedString.Key: Any] = [
      .font: NSFont.systemFont(ofSize: 11, weight: .semibold)
    ]
    var rows = [String]()
    var maxWidth: CGFloat = 0
    let paragraphs = value.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(
      of: "\r", with: "\n")
    for paragraph in paragraphs.components(separatedBy: "\n") {
      if paragraph.isEmpty {
        rows.append("")
        continue
      }
      let string = paragraph as NSString
      let setter = CTTypesetterCreateWithAttributedString(
        NSAttributedString(string: paragraph, attributes: attributes))
      var offset = 0
      while offset < string.length {
        var length = CTTypesetterSuggestLineBreak(setter, offset, 188)
        if length == 0 { length = string.rangeOfComposedCharacterSequence(at: offset).length }
        let row = string.substring(with: NSRange(location: offset, length: length))
        rows.append(row)
        maxWidth = max(maxWidth, (row as NSString).size(withAttributes: attributes).width)
        offset += length
      }
    }
    lines = rows
    size = CGSize(width: ceil(maxWidth) + 12, height: CGFloat(rows.count * 16 + 8))
  }
}

// Keep card and label obstacles in world space. Zoom never rebuilds routes.
private struct LabelSpace {
  private var columns = [Int: [CGRect]]()
  private var union = CGRect.null
  private func column(_ x: CGFloat) -> Int { Int(floor(max(-1e12, min(1e12, x)) / 256)) }
  mutating func add(_ r: CGRect) {
    for i in column(r.minX)...column(r.maxX) { columns[i, default: []].append(r) }
    union = union.union(r)
  }
  func intersects(_ r: CGRect) -> Bool {
    for i in column(r.minX - 6)...column(r.maxX + 6) {
      for b in columns[i] ?? []
      where r.minX < b.maxX + 6 && r.maxX + 6 > b.minX && r.minY < b.maxY + 6 && r.maxY + 6 > b.minY
      { return true }
    }
    return false
  }
  func place(_ size: CGSize, _ points: [CGPoint]) -> CGRect {
    let w = size.width
    let h = size.height
    var best = CGRect.null
    var distance = CGFloat.infinity
    var index = Int.max
    func consider(_ x: CGFloat, _ y: CGFloat, _ i: Int) {
      let d = hypot(x + w / 2 - points[i].x, y + h / 2 - points[i].y)
      if d > distance
        || (d == distance
          && (i > index || (i == index && (y > best.minY || (y == best.minY && x >= best.minX)))))
      {
        return
      }
      let r = CGRect(x: x, y: y, width: w, height: h)
      if !intersects(r) {
        best = r
        distance = d
        index = i
      }
    }
    for (i, p) in points.enumerated() {
      consider(p.x - w / 2, p.y - h / 2, i)
      if distance == 0 { return best }
    }
    let directions: [(CGFloat, CGFloat)] = [
      (0, -1), (0, 1), (-1, 0), (1, 0), (-1, -1), (1, -1), (-1, 1), (1, 1),
    ]
    for radius: CGFloat in [12, 24, 40, 64, 96, 144, 208, 304, 448, 640, 960] {
      if radius > distance + 1 { break }
      for (i, p) in points.enumerated() {
        for (dx, dy) in directions {
          consider(p.x - w / 2 + dx * radius, p.y - h / 2 + dy * radius, i)
        }
      }
    }
    // Project onto obstacle boundaries. Only blockers within the best radius
    // can improve it. The outside of the union is always available as fallback.
    for (i, p) in points.enumerated() {
      let x = p.x - w / 2
      let y = p.y - h / 2
      consider(union.minX - 6 - w, y, i)
      consider(union.maxX + 6, y, i)
      consider(x, union.minY - 6 - h, i)
      consider(x, union.maxY + 6, i)
      let first = column(x - distance - 7)
      let last = column(x + w + distance + 7)
      let keys = last - first > columns.count ? Array(columns.keys) : Array(first...last)
      for k in keys {
        for box in columns[k] ?? [] {
          consider(box.minX - 6 - w, y, i)
          consider(box.maxX + 6, y, i)
          consider(x, box.minY - 6 - h, i)
          consider(x, box.maxY + 6, i)
        }
      }
    }
    return best
  }
}

struct EdgeRoute {
  let index: Int, kind: String
  let line: Connector
  let secondary: Bool
  var label: CGRect?
  var leader: CGPoint?
  var bounds: CGRect { line.bounds.union(label ?? .null) }
  var priority: Int {
    if secondary { return -1 }
    switch kind {
    case "main": return 4
    case "feedback": return 3
    case "branch": return 2
    case "auxiliary": return 0
    default: return 1
    }
  }
}

struct Routing {
  let sizes: [String: CGSize]
  let text: [Int: EdgeText]
  let reading: Reading
  private let links: [Edge]
  private let sorted: [Int]
  private let degrees: [String: Int]
  private(set) var routes = [EdgeRoute]()
  private(set) var area = CGRect.null

  init(_ graph: Graph, pins: [String: CGPoint]) {
    var sizes = [String: CGSize]()
    let attributes: [NSAttributedString.Key: Any] = [
      .font: NSFont.systemFont(ofSize: 16, weight: .semibold)
    ]
    for card in graph.nodes {
      let height = (card.title as NSString).boundingRect(
        with: CGSize(width: 206, height: 500),
        options: [.usesLineFragmentOrigin, .usesFontLeading], attributes: attributes
      ).height
      sizes[card.id] = CGSize(width: 238, height: max(114, 64 + ceil(height * 1.18)))
    }
    self.sizes = sizes
    let links = graph.relations
    self.links = links
    var cache = [String: EdgeText]()
    var text = [Int: EdgeText]()
    for (i, link) in links.enumerated() {
      if cache[link.kind] == nil { cache[link.kind] = EdgeText(link.kind) }
      text[i] = cache[link.kind]
    }
    self.text = text
    reading = Reading(graph, sizes: sizes, labels: text.mapValues(\.size), pins: pins)
    let pairs = links.map { $0.from + "\u{0}" + $0.to }
    let keys = links.indices.map { pairs[$0] + "\u{0}" + (links[$0].id ?? links[$0].kind) }
    let sorted = links.indices.sorted { readingLess(keys[$0], keys[$1]) }
    self.sorted = sorted
    var degree = [String: Int]()
    for link in links {
      degree[link.from, default: 0] += 1
      degree[link.to, default: 0] += 1
    }
    self.degrees = degree
    route(reading.points)
  }

  mutating func route(_ positions: [String: CGPoint]) {
    area = .null
    routes.removeAll(keepingCapacity: true)
    var space = LabelSpace()
    var boxes = [String: CGRect]()
    for (id, p) in positions {
      let box = CGRect(origin: p, size: sizes[id]!)
      boxes[id] = box
      space.add(box)
      area = area.union(box)
    }
    var router = EdgeRouter(boxes, degrees: degrees)
    var narrow: EdgeRouter?
    let order = sorted.compactMap { i -> (Int, CGFloat)? in
      guard let a = boxes[links[i].from], let b = boxes[links[i].to] else { return nil }
      let distance = abs(a.midX - b.midX) + abs(a.midY - b.midY)
      return (i, reading.edges[i]?.kind == "main" ? -1 : distance)
    }.sorted { $0.1 < $1.1 }
    // A closest-first forest keeps an unbroken primary route to each
    // branch. Extra links between already connected paths are secondary.
    var parent = [String: String]()
    func root(_ id: String) -> String {
      var node = id
      while let next = parent[node] {
        parent[node] = parent[next] ?? next
        node = next
      }
      return node
    }
    for (i, _) in order {
      let edge = links[i]
      let a = boxes[edge.from]!
      let b = boxes[edge.to]!
      let kind = reading.edges[i]?.kind ?? "cross"
      let multiA = degrees[edge.from, default: 0] > 1
      let multiB = degrees[edge.to, default: 0] > 1
      func routeLine(_ router: inout EdgeRouter) -> Connector? {
        router.connect(
          a, b, multiA: multiA, multiB: multiB, loop: edge.from == edge.to,
          feedback: kind == "feedback")
      }
      var path = routeLine(&router)
      if path == nil {
        // Manual pins may leave less than two normal clearances.
        if narrow == nil { narrow = EdgeRouter(boxes, degrees: degrees, clearance: 2) }
        path = routeLine(&narrow!)
      }
      let line = path ?? Connector.preview(a, b)
      let first = root(edge.from)
      let last = root(edge.to)
      let cyclic =
        reading.nodes[edge.from]?.cycleId != nil
        && reading.nodes[edge.from]?.cycleId == reading.nodes[edge.to]?.cycleId
      let secondary = kind == "cross" || (kind == "branch" && first == last && !cyclic)
      if first != last && (kind == "branch" || kind == "main") { parent[first] = last }
      var route = EdgeRoute(index: i, kind: kind, line: line, secondary: secondary)
      if let size = text[i]?.size, size.width > 0 {
        let anchors: [CGFloat] = [0.5, 0.4, 0.6, 0.25, 0.75, 0.15, 0.85]
        let points = anchors.map(line.point)
        let box = space.place(size, points)
        route.label = box
        space.add(box)
        func distance(_ point: CGPoint) -> CGFloat { hypot(point.x - box.midX, point.y - box.midY) }
        if let nearest = points.min(by: { distance($0) < distance($1) }), distance(nearest) > 40 {
          route.leader = nearest
        }
      }
      area = area.union(route.bounds)
      routes.append(route)
    }
    routes.sort { $0.priority < $1.priority }
  }
}
