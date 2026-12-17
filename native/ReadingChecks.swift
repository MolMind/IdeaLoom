import AppKit

// Additional isolated window checks for displayed graphs and asynchronous layout.
func verifyReadingWindow(
  _ m: Workspace, _ board: Diagram, _ settle: () -> Void, _ snapshot: (String) throws -> Void
) throws {
  guard m.isolated else { throw Problem("Expected an isolated canvas") }
  let readingDemo = Record(
    id: "reading-check", harness: "codex",
    canvas: Graph(
      title: "蓝杉展览 · 预约试行", summary: "",
      nodes: [
        Card(id: "a", type: "问题", title: "怎样缩短周末的入场队伍？", detail: ""),
        Card(id: "b", type: "方案", title: "每半小时分批入场", detail: ""),
        Card(id: "c", type: "决定", title: "周六先试行分时预约", detail: ""),
        Card(id: "d", type: "方案", title: "入口增设检票通道", detail: ""),
        Card(id: "e", type: "依据", title: "九成观众集中在上午到达", detail: ""),
        Card(id: "f", type: "约束", title: "入口宽度只有三米", detail: ""),
      ],
      relations: [
        Edge(from: "b", to: "a", kind: "回应"),
        Edge(from: "b", to: "c", kind: "先试行一周，再根据现场排队时间调整预约名额"),
        Edge(from: "d", to: "a", kind: "回应"),
        Edge(from: "e", to: "b", kind: "支持"),
        Edge(from: "f", to: "d", kind: "约束"),
      ]),
    suggestions: [
      Suggestion(
        id: "s", anchor: "c", title: "为临时到场的观众留两成名额", reason: "保留现场入场的机会", trial: "比较现场排队时间",
        status: "pending", trigger: Source(session: "demo", turn: "1", from: "user", quote: "留一些名额")
      )
    ])
  let old = m.local
  let previous = m.current
  m.local = [readingDemo]
  m.open(readingDemo.id)
  settle()
  let diagram = Routing(m.graph, pins: [:])
  guard board.points == diagram.reading.points, diagram.reading.nodes["s"]?.role == "auxiliary",
    diagram.reading.nodes["c"]?.terminal == true, diagram.reading.nodes["a"]?.entry == true,
    (diagram.text[1]?.lines.count ?? 0) > 1
  else { throw Problem("Semantic layout in native window") }
  try snapshot("reading")
  let shortcut = Graph(
    title: "跨分支", summary: "",
    nodes: (0..<6).map { Card(id: String($0), type: "方向", title: "步骤 \($0)", detail: "") },
    relations: [
      Edge(from: "0", to: "1", kind: "开始"), Edge(from: "1", to: "2", kind: "推进"),
      Edge(from: "2", to: "3", kind: "继续"), Edge(from: "3", to: "4", kind: "结束"),
      Edge(from: "1", to: "5", kind: "分支"), Edge(from: "5", to: "4", kind: "汇合"),
      Edge(from: "0", to: "4", kind: "跨分支"),
    ])
  let routed = Routing(shortcut, pins: [:])
  let preview = Diagram(frame: board.bounds)
  preview.load(shortcut, [:], "cross")
  let original = preview.points
  guard let direct = routed.routes.first(where: { $0.index == 6 }),
    direct.secondary, direct.line.points.count >= 4,
    preview.linkOpacity(direct, focused: false) < 0.6,
    routed.routes.filter({ $0.kind == "main" }).allSatisfy({ !$0.secondary })
  else { throw Problem("Missing secondary obstacle route") }
  preview.selected = "4"
  guard preview.linkOpacity(direct, focused: true) == 1,
    preview.opacity(of: "0") == 1, preview.opacity(of: "1") < 1,
    preview.points == original
  else { throw Problem("Secondary focus moved the canvas") }
  preview.selected = nil
  guard preview.linkOpacity(direct, focused: false) < 0.6, preview.points == original else {
    throw Problem("Secondary deselect")
  }
  print("PASS native branch focus, dimmed shortcuts and stable positions")
  let large = Graph(
    title: "Stress", summary: "",
    nodes: (0..<250).map { Card(id: String($0), type: "方向", title: "步骤 \($0)", detail: "") },
    relations: (1..<250).map { Edge(from: String($0 - 1), to: String($0), kind: "导向") })
  let view = Diagram(frame: CGRect(x: 0, y: 0, width: 1200, height: 800))
  view.load(large, [:], "large")
  let deadline = Date().addingTimeInterval(5)
  while view.points.isEmpty && Date() < deadline {
    RunLoop.main.run(until: Date().addingTimeInterval(0.02))
  }
  guard view.points.count == 250 else { throw Problem("Async layout") }
  view.load(large, [:], "large-again")
  view.load(readingDemo.display, [:], "small")
  m.local = old
  m.open(previous)
  settle()
  guard view.points == diagram.reading.points else {
    throw Problem("Stale layout after topic switch")
  }
  print(
    "PASS native semantic layout, multiline label, suggestion overlay, background layout and topic switch"
  )
}
