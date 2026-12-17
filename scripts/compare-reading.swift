// This executable is built for the macOS regression suite only.
import AppKit

struct Example: Decodable {
  let record: Record
  let pins: [String: CGPoint]
}
struct Routed: Encodable {
  let index: Int
  let path: [CGPoint]
  let box: CGRect?
  let leader: Bool
  let secondary: Bool
}
struct ResultGraph: Encodable {
  let nodes: [String: ReadingNode]
  let edges: [ReadingEdge?]
  let sizes: [String: CGSize]
  let positions: [String: CGPoint]
  let labels: [CGSize]
  let lines: [[String]]
  let routes: [Routed]
  let cards: [Card]
  init(_ example: Example) throws {
    let graph = try example.record.checked().display
    let plan = Routing(graph, pins: example.pins)
    cards = graph.nodes
    nodes = plan.reading.nodes
    edges = graph.relations.indices.map { plan.reading.edges[$0] }
    sizes = plan.sizes
    positions = plan.reading.points
    labels = graph.relations.indices.map { plan.text[$0]!.size }
    lines = graph.relations.indices.map { plan.text[$0]!.lines }
    routes = plan.routes.map { r in
      return Routed(
        index: r.index, path: r.line.points, box: r.label,
        leader: r.leader != nil, secondary: r.secondary)
    }
  }
}
@main struct Compare {
  static func main() throws {
    let cases = try JSONDecoder().decode(
      [Example].self, from: FileHandle.standardInput.readDataToEndOfFile())
    let data = try JSONEncoder().encode(cases.map { try ResultGraph($0) })
    FileHandle.standardOutput.write(data)
  }
}
