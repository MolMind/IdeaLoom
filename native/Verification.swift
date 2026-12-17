import AppKit

private func require(_ ok: Bool, _ name: String) throws {
  guard ok else { throw Problem(name) }
}
private func diagram(_ view: NSView) -> Diagram? {
  if let board = view as? Diagram { return board }
  for child in view.subviews { if let board = diagram(child) { return board } }
  return nil
}

func verify(_ m: Workspace, _ window: NSWindow, _ root: URL) throws {
  guard m.isolated, let view = window.contentView, let board = diagram(view),
    board.points.count == 6,
    board.bounds.width > 200
  else { throw Problem("Native window or diagram missing") }
  let fm = FileManager.default
  defer { m.clipboard.releaseGlobally() }
  try require(
    fm.isExecutableFile(
      atPath: Bundle.main.bundlePath
        + "/Contents/Helpers/Adapter.app/Contents/MacOS/IdeaLoomConnect"), "adapter")
  func settle() {
    RunLoop.main.run(until: Date().addingTimeInterval(0.16))
    view.layoutSubtreeIfNeeded()
    window.displayIfNeeded()
    RunLoop.main.run(until: Date().addingTimeInterval(0.08))
    window.displayIfNeeded()
  }
  func snapshot(_ name: String) throws {
    guard CommandLine.arguments.contains("--preview") else { return }
    guard let bitmap = view.bitmapImageRepForCachingDisplay(in: view.bounds) else {
      throw Problem("bitmap")
    }
    view.cacheDisplay(in: view.bounds, to: bitmap)
    try bitmap.representation(using: .png, properties: [:])?.write(
      to: URL(fileURLWithPath: "artifacts/idealoom-native-\(name).png"))
  }
  let expected =
    [
      "grid-dots", "file-text", "search", "schema", "layout-sidebar-left-expand",
      "layout-sidebar-left-collapse", "settings", "toggle-right", "toggle-left", "minus",
      "percentage", "plus", "scan-position", "plug-connected", "x", "folder-open", "folder", "pin",
      "archive", "copy", "dots", "pencil", "chevron-up", "chevron-down", "layers-intersect",
      "idealoom", "power",
    ] + clients.map { $0.3 }
  try require(expected.allSatisfy { Glyph.sources[$0] != nil }, "website icons")
  try require(
    clients.allSatisfy { m.setupPrompt($0.0).contains("IdeaLoom Mac App") }
      && m.setupPrompt("").contains("harness-quick-start.txt"), "desktop setup requests")
  guard let fileMenu = NSApp.mainMenu?.items.first(where: { $0.submenu?.title == "文件" })?.submenu
  else { throw Problem("missing file menu") }
  try require(
    fileMenu.items.allSatisfy { !["n", "o", "e"].contains($0.keyEquivalent) },
    "no manual menu shortcuts")
  let plan = Reading(m.graph)
  try require(
    plan.order == ["a": 1, "f": 2, "b": 3, "d": 4] && plan.points["g"]?.y == plan.points["c"]?.y,
    "reading layout")
  try require(board.bounds.size == view.bounds.size, "full-window board")
  settle()
  try require(
    ["a", "b", "c", "d", "f", "g"].allSatisfy(board.isVisible), "initial fit within the window")
  try snapshot("preview")
  let startFrame = window.frame
  // Hit-test the real chrome. A synthetic first click during launch can
  // be consumed by AppKit window activation or enter the drag tracking loop.
  func titleDoubleClick() throws {
    let p = view.convert(NSPoint(x: view.bounds.midX, y: view.bounds.maxY - 14), to: nil)
    guard let parent = view.superview,
      let chrome = view.hitTest(parent.convert(p, from: nil)) as? TitleChromeView
    else {
      throw Problem("title strip hit test")
    }
    chrome.mouseDown(
      with: NSEvent.mouseEvent(
        with: .leftMouseDown, location: p, modifierFlags: [],
        timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
        context: nil, eventNumber: 1, clickCount: 2, pressure: 1)!)
    settle()
  }
  try titleDoubleClick()
  try require(
    window.isZoomed || window.frame != startFrame,
    "title double-click zooms \(startFrame) -> \(window.frame), screen \(String(describing:window.screen?.visibleFrame))"
  )
  try titleDoubleClick()
  try require(
    !window.isZoomed && abs(window.frame.width - startFrame.width) < 2
      && abs(window.frame.height - startFrame.height) < 2, "title double-click restores")
  let startSize = board.bounds.size
  let startOffset = board.offset
  let startScale = board.scale
  func click(_ x: CGFloat, _ y: CGFloat, count: Int = 1) {
    let p = board.convert(CGPoint(x: x, y: y), to: nil)
    for kind in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
      window.sendEvent(
        NSEvent.mouseEvent(
          with: kind, location: p, modifierFlags: [],
          timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
          context: nil, eventNumber: 1, clickCount: count, pressure: 1)!)
    }
    settle()
  }
  click(46, 60)
  try require(m.showTopics, "workspace toggle")
  click(238, 203)
  try snapshot("topics")
  try require(m.menu?.record.id == "sample", "sample actions")
  click(159, 249)
  try require(m.panel == .rename && m.editing?.id == "sample", "rename menu item")
  m.panel = nil
  settle()
  click(124, 203)
  click(124, 203, count: 2)
  try require(m.panel == .rename, "double click")
  m.panel = nil
  settle()
  m.showTopics = false
  m.select("b")
  settle()
  try require(
    ["b", "d", "f"].allSatisfy { board.opacity(of: $0) == 1 }
      && ["a", "c", "g"].allSatisfy { board.opacity(of: $0) == 0.32 },
    "only direct neighbors remain opaque")
  try require(
    board.edges.map { board.opacity(of: $0) } == [0.18, 0.18, 0.18, 1, 1],
    "foreground edges and dimmed links")
  try snapshot("focus")
  m.expanded = true
  settle()
  try snapshot("details")
  try require(
    board.bounds.size == startSize && board.offset == startOffset && board.scale == startScale,
    "overlay moved canvas: \(startOffset) @ \(startScale) → \(board.offset) @ \(board.scale)")
  m.expanded = false
  settle()
  let dimmedPoint = board.points["g"]!
  click(
    board.offset.x + (dimmedPoint.x + 80) * board.scale,
    board.offset.y + (dimmedPoint.y + 50) * board.scale)
  try require(
    m.selected == "g" && board.opacity(of: "b") == 0.32 && board.opacity(of: "c") == 1,
    "click through on a dimmed card: \(String(describing:m.selected)) at \(board.offset)")
  click(startSize.width - 40, 180)
  try require(
    m.selected == nil && board.opacity(of: "b") == 1
      && board.edges.allSatisfy { board.opacity(of: $0) == 1 },
    "deselect restores cards and edges")
  click(132, 60)
  try require(m.showSearch, "open search")
  m.query = "入场"
  settle()
  try snapshot("search")
  m.showSearch = false
  m.select(nil)
  settle()
  click(135, startSize.height - 46)
  try require(m.panel == .connections, "connection button")
  try snapshot("connections")
  if CommandLine.arguments.contains("--check-beam") {
    settle()
    try snapshot("beam")
  }
  click(startSize.width / 2 - 139, startSize.height / 2 - 101)
  try require(m.clipboard.string(forType: .string) == m.setupPrompt("codex"), "host prompt copy")
  m.paused = true
  let beforeApproval = m.published
  m.published = [
    Record(
      id: "hook-test", harness: "codex", status: "configured", scope: "harness",
      saveMode: "automatic")
  ]
  m.codexApproval = .review
  settle()
  try require(
    m.codexHint?.contains("设置 → 钩子") == true && m.connectionState("codex") == "review" && m.actionLabel("codex") == "前往授权",
    "Codex review instructions")
  try snapshot("codex-review")
  m.codexApproval = .approved
  settle()
  try require(
    m.connectionState("codex") == "approved" && m.status(m.connection("codex")) == "已连接"
      && m.codexHint?.contains("审核") != true, "approval is shown before first capture")
  try snapshot("codex-approved")
  m.pluginVersions["codex"] = PluginVersion(
    installed: "0.1.7", target: "0.1.9", status: "older", changes: ["store", "snapshot"])
  settle()
  m.pluginVersions["codex"]?.active = true
  try require(m.connectionState("codex") == "approved" && m.actionLabel("codex") == nil,
    "maintenance has no separate action")
  let enrolled = Workspace.enrolled(m.pluginVersions, saved: nil, excluded: nil)
  try require(enrolled.managed == ["codex"], "recognize existing automatic connections")
  let off = Workspace.enrolled(m.pluginVersions, saved: [], excluded: nil)
  try require(off.managed.isEmpty && off.excluded == ["codex"], "preserve explicit opt out")
  try require(m.nextMaintenance() == nil, "paused maintenance")
  let domain = "cn.molmind.idealoom.tests." + UUID().uuidString
  let prefs = UserDefaults(suiteName: domain)!
  defer { prefs.removePersistentDomain(forName: domain) }
  prefs.set(["codex", "unsupported"],forKey:"managedAdapters")
  MaintenanceService.record(.busy,"codex",defaults:prefs)
  try require(MaintenanceService.pending(prefs) == ["codex"], "agent resumes a deferred upgrade")
  MaintenanceService.record(.updated,"codex",defaults:prefs)
  try require(MaintenanceService.pending(prefs).isEmpty, "agent skips completed work")
  m.paused = false
  m.setManaged("codex", true)
  try require(m.nextMaintenance() == "codex", "startup checks enrolled plugin")
  m.maintenance["codex"] = .busy
  m.retryAfter["codex"] = Date().addingTimeInterval(30)
  try require(m.nextMaintenance() == nil && m.actionLabel("codex") == nil, "queue backoff")
  m.retryAfter["codex"] = .distantPast
  try require(m.nextMaintenance() == "codex", "resume after idle")
  m.setManaged("codex", false)
  settle()
  try snapshot("update")
  m.paused = true
  m.selectHost("codex")
  try require(m.panel == .usage && m.requestedConnection == nil, "approved client not reinstalled")
  for stage in ["capturing", "captured"] {
    m.published[0].status = stage
    try require(
      m.connectionState("codex") == "approved" && m.codexHint?.contains("新开会话") != true,
      "approved connection survives the first capture")
  }
  m.published[0].status = "error"
  try require(
    m.hostButtonState("codex") == "approved" && m.codexHint?.contains("上次整理失败") == true
      && m.connectionState("codex") == "error",
    "failed extraction retains connection and diagnostic")
  m.selectHost("codex")
  try require(
    m.panel == .usage && m.requestedConnection == nil, "failure does not trigger reinstallation")
  m.published[0].status = "organize_failed"
  try require(m.connectionState("codex") == "organize_failed", "approval must not obscure failures")
  m.published[0].status = "connected"
  try require(
    m.connectionState("codex") == "connected" && m.codexHint == nil, "real receipt takes precedence"
  )
  m.pluginVersions["codex"] = PluginVersion(
    installed: "0.2.0", target: "0.1.9", status: "newer", changes: [])
  try require(m.pluginVersions["codex"]?.canUpdate == false, "no downgrade")
  m.pluginVersions = [:]
  m.codexApproval = .disabled
  try require(m.connectionState("codex") == "disabled", "disabled hook supersedes stale receipt")
  m.codexApproval = .unknown
  m.published = beforeApproval
  m.paused = false
  m.panel = nil
  settle()
  click(startSize.width - 46, 60)
  try require(m.panel == .settings, "settings")
  settle()
  try snapshot("settings")
  // Settings gained a login row; centered sheet shifts earlier toggles toward the top by ~26pt.
  let row = startSize.height / 2 + 10 - 130
  click(startSize.width / 2 + 204, row)
  try require(!m.grid && !board.grid, "grid setting")
  click(startSize.width / 2 + 204, row)
  try require(m.grid && board.grid, "grid reset")
  click(startSize.width / 2 + 204, row + 52)
  try require(m.autoExpand, "expand details setting")
  click(startSize.width / 2 + 204, row + 52)
  click(startSize.width / 2 + 204, row + 104)
  try require(m.hideArchived, "archive filter setting")
  click(startSize.width / 2 + 204, row + 104)
  m.english = true
  settle()
  try require(m.t("显示画布点阵") == "Show dot grid", "translation")
  try snapshot("english")
  m.english = false
  settle()
  m.panel = nil
  settle()
  click(startSize.width - 100, 60)
  let expectedSite =
    CommandLine.arguments.contains("--preview-docs")
    ? "http://127.0.0.1:4190/ideaLoom/" : "https://molmind.cn/ideaLoom/"
  try require(
    m.requestedDocumentation?.absoluteString == expectedSite + "docs?lang=zh#overview"
      && m.panel == nil && m.setupPrompt("codex").contains(expectedSite + "harness-codex.txt"),
    "open web documentation")
  m.english = true
  m.openDocumentation()
  try require(
    m.requestedDocumentation?.absoluteString == expectedSite + "docs?lang=en#overview"
      && m.setupPrompt("deepseek-harness").contains(expectedSite + "en/harness-deepseek.txt"),
    "English documentation")
  m.english = false
  try verifyDocumentation(m)
  try verifyCodexMonitor(root)
  try verifyReadingWindow(m, board, settle, snapshot)
  window.setContentSize(CGSize(width: 900, height: 580))
  settle()
  try require(board.bounds.size == view.bounds.size && board.bounds.width == 900, "small window")
  try require(abs(board.scale - m.scale) < 0.001, "zoom label after resize")
  try snapshot("compact")
  window.setContentSize(startSize)
  settle()
  print(
    "PASS website icons, board coverage, floating topic list, details, search, connections and resize"
  )
  board.zoom(0.6, at: board.middle)
  let remembered = board.offset
  let rememberedScale = board.scale
  m.open("")
  settle()
  m.open("sample")
  settle()
  try require(
    abs(board.offset.x - remembered.x) < 0.01 && abs(board.offset.y - remembered.y) < 0.01
      && board.scale == rememberedScale, "restore camera")
  board.center("a")
  func event(_ type: NSEvent.EventType, _ dx: CGFloat = 0) -> NSEvent {
    let p = CGPoint(x: board.middle.x + dx, y: board.middle.y - 14)
    return NSEvent.mouseEvent(
      with: type, location: board.convert(p, to: nil), modifierFlags: [], timestamp: 0,
      windowNumber: window.windowNumber, context: nil, eventNumber: 1, clickCount: 1, pressure: 1)!
  }
  board.mouseDown(with: event(.leftMouseDown))
  board.mouseUp(with: event(.leftMouseUp))
  try require(m.card?.source?.turn == "1", "click and evidence")
  let old = board.points["a"]
  board.mouseDown(with: event(.leftMouseDown))
  board.mouseDragged(with: event(.leftMouseDragged, 32))
  board.mouseUp(with: event(.leftMouseUp, 32))
  try require(
    old != m.points["a"] && m.points.count == 1 && m.points["a"] == board.points["a"]
      && board.points.count == 6, "drag")
  print("PASS native window, zoom, click, source and drag")
  let file = root.appendingPathComponent("fixture.md")
  let phrase = "隔离样例验证89142"
  let bytes = Data((phrase + "\n\n第二段").utf8)
  try bytes.write(to: file)
  let batch = try ImportBatch.read(file)
  _ = try m.library.insert(batch)
  m.local = try m.library.all()
  m.open(batch.records[0].id)
  m.query = phrase
  try require(
    m.hits.first?.node == "1" && m.graph.nodes.count == 2 && m.graph.relations.count == 1, "search")
  let db = root.appendingPathComponent("Library/Application Support/IdeaLoom")
  let library = try Library(db, isolated: true)
  try require(try library.insert(batch) == 0, "duplicate")
  try require(try library.value(m.current, raw: true) == bytes, "source")
  try require(try library.value("sample-web") != nil, "persist layout")
  try require(
    try Data(contentsOf: db.appendingPathComponent("Library.sqlite")).range(of: Data(phrase.utf8))
      == nil, "plaintext")
  let json = root.appendingPathComponent("backup.json")
  let archive = try Archive(library.all())
  try JSONEncoder().encode(archive).write(to: json)
  let restored = try ImportBatch.read(json)
  try require(restored.records.first?.canvas?.nodes.count == 2, "restore")
  try Data(
    String(decoding: Data(contentsOf: json), as: UTF8.self).replacingOccurrences(
      of: archive.sha256, with: "invalid"
    ).utf8
  ).write(to: json)
  if (try? ImportBatch.read(json)) != nil { throw Problem("corrupt archive") }
  try library.remove(m.current, rawOnly: true)
  try require(
    try library.value(m.current, raw: true) == nil && library.all().count == 1, "raw deletion")
  try library.remove(m.current)
  try require(try library.all().isEmpty, "delete")
  try require(try library.insert(restored) == 1, "restore graph")
  print("PASS import, search, duplicate, storage, layout, deletion, archive and integrity")
  for name in ["IdeaLoom", ".idealoom"] {
    try fm.createDirectory(at: root.appendingPathComponent(name), withIntermediateDirectories: true)
  }
  let reader = SnapshotReader()
  let status = root.appendingPathComponent(".idealoom/dsh-native-status.json")
  try Data(#"{"stage":"verified-native-publish","topicsChanged":[]}"#.utf8).write(to: status)
  let empty = try reader.scan(root)
  try require(empty.0.isEmpty && empty.1?.topicsChanged?.count == 0, "zero changes")
  let id = String(repeating: "a", count: 24)
  let snapshot = root.appendingPathComponent("IdeaLoom/loom-" + id + ".json")
  try JSONEncoder().encode(Record(id: id, harness: "deepseek-harness", canvas: example.canvas))
    .write(to: snapshot)
  try Data(#"{"stage":"failed"}"#.utf8).write(to: status)
  let result = try reader.scan(root)
  try require(result.0.first?.id == id && result.1?.stage == "failed", "snapshot")
  try Data("{".utf8).write(to: snapshot)
  let partial = try reader.scan(root)
  try require(partial.0.count == 1 && partial.2 == 1, "partial write")
  try fm.removeItem(at: snapshot)
  try require(try reader.scan(root).0.isEmpty, "stale snapshot")
  if let index = CommandLine.arguments.firstIndex(of: "--fixture"),
    index + 1 < CommandLine.arguments.count
  {
    let path = URL(fileURLWithPath: CommandLine.arguments[index + 1])
    let legacy = try ImportBatch.read(path)
    let r = legacy.records.first
    try require(
      r?.history?.first?.reason == "试行" && r?.canvas?.nodes.first?.position?.x == 88
        && r?.status == nil, "migration")
    try require(
      try library.insert(legacy) == 1 && library.insert(legacy) == 0, "migration deduplication")
    var corrupt = try Data(contentsOf: path)
    guard let range = corrupt.range(of: Data("试行".utf8)) else { throw Problem("fixture") }
    corrupt.replaceSubrange(range, with: Data("损坏".utf8))
    try corrupt.write(to: json)
    if (try? ImportBatch.read(json)) != nil { throw Problem("invalid legacy checksum") }
    let receipt = Receipt(
      stage: "verified-native-publish", pending: 0, updatedAt: nil,
      topicsChanged: [Receipt.Revision(id: id, revision: 2)])
    try require(
      receipt.report([]).contains("0 / 1") && receipt.report(legacy.records).contains("1 / 1"),
      "receipt readback")
    let backup = try JSONSerialization.jsonObject(with: Data(contentsOf: path)) as! [String: Any]
    let source = (backup["records"] as! [[String: Any]])[0]
    try JSONSerialization.data(withJSONObject: source).write(to: snapshot)
    func mutation(_ a: String, _ v: Int) throws {
      let result = try Publisher.run(
        home: root, request: ["action": a, "id": id, "revision": v, "title": "测试改名"])
      try require(result["revision"] as? Int == v + 1, "publisher edit " + a)
    }
    try mutation("rename", 2)
    if (try? mutation("pin", 2)) != nil { throw Problem("stale revision accepted") }
    try mutation("pin", 3)
    try mutation("archive", 4)
    let changed = try reader.scan(root).0.first
    try require(
      changed?.pinned == false && changed?.archived == true && changed?.title == "测试改名",
      "publisher archive")
    try mutation("unarchive", 5)
    try mutation("remove", 6)
    try require(try reader.scan(root).0.first?.visible == false, "publisher removal")
    let settings = try Publisher.run(home: root, request: ["action": "settings"])
    try require(settings["enabled"] as? Bool == true, "default setting")
    _ = try Publisher.run(
      home: root, request: ["action": "settings", "version": 0, "enabled": false])
    let disabled = try Publisher.run(home: root, request: ["action": "settings"])
    try require(disabled["enabled"] as? Bool == false, "saved setting")
    m.change(.rename, m.demo, title: "新示例")
    m.change(.pin, m.demo)
    try require(m.topicRows.first?.title == "新示例", "sample rename and pin")
    m.change(.archive, m.demo)
    try require(m.demo.archived == true && m.demo.pinned == false, "sample archive")
    m.hideArchived = true
    try require(!m.visibleTopics.contains { $0.id == "sample" }, "hidden archived")
    m.change(.unarchive, m.demo)
    try require(m.visibleTopics.contains { $0.id == "sample" }, "restored sample")
    m.change(.remove, m.demo)
    try require(!m.demo.visible && !m.topics.contains { $0.id == "sample" }, "removed sample")
    print("PASS demo actions, publisher revisions, conflicts, archive, removal, shared suggestions")
    print("PASS v3 JS exporter, revision history, position, checksum, deduplication and readback")
  }
  print("PASS simulated receipt, empty publish, failure, partial write and removal")
}

private func verifyDocumentation(_ m: Workspace) throws {
  guard let app = NSApp.delegate as? Desktop else { throw Problem("app delegate") }
  for (id, _, _, route) in clients {
    let url = URL(string: "idealoom-desktop://connect/" + route)!
    app.application(NSApp, open: [url])
    RunLoop.main.run(until: Date().addingTimeInterval(0.05))
    try require(m.requestedConnection == id && m.panel == .connections, "route to " + id)
    m.panel = nil
    m.requestedConnection = nil
  }
  for url in [
    "idealoom://connect/codex", "idealoom-desktop://connect/unknown",
    "idealoom-desktop://connect/deepseek?cmd=x", "idealoom-desktop://connect/codex/extra",
  ] {
    try require(Workspace.requestedHost(URL(string: url)!) == nil, "reject unrecognized action")
  }
  let saved = m.published
  defer { m.published = saved }
  m.published = [
    Record(id: "private-id", harness: "codex", status: "connected", scope: "harness"),
    Record(id: "hidden", harness: "deepseek-harness", status: "configured", scope: "harness"),
    Record(
      id: "hidden", harness: "grok-build", status: "connected", scope: "harness", saveMode: "manual"
    ),
    Record(
      id: "hidden", harness: "claude-code", status: "connected", scope: "harness", removed: true),
  ]
  m.selectHost("codex")
  try require(
    m.panel == .usage && m.requestedConnection == nil, "verified connection is not reinstalled")
  m.panel = nil
  let snapshot = m.desktopStatus()
  let server = try DocumentationStatus(port: .any) { snapshot }
  let deadline = Date().addingTimeInterval(3)
  while server.port == nil && Date() < deadline {
    RunLoop.main.run(until: Date().addingTimeInterval(0.02))
  }
  guard let port = server.port else { throw Problem("loopback bind") }
  func request(
    _ args: [String] = [], path: String = "/v1/status", origin: String = "https://molmind.cn"
  ) throws -> String {
    let curl = Process()
    let pipe = Pipe()
    curl.executableURL = URL(fileURLWithPath: "/usr/bin/curl")
    curl.arguments =
      ["-q", "--noproxy", "*", "-siS", "--max-time", "2", "-H", "Origin: " + origin]
      + args + ["http://127.0.0.1:\(port)" + path]
    curl.standardOutput = pipe
    try curl.run()
    while curl.isRunning { RunLoop.main.run(until: Date().addingTimeInterval(0.02)) }
    return String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
  }
  try withExtendedLifetime(server) {
    let result = try request()
    try require(
      result.contains("Access-Control-Allow-Origin: https://molmind.cn")
        && result.contains(#""codex":"connected""#)
        && result.contains(#""deepseek-harness":"configured""#)
        && result.contains(#""grok-build":"unknown""#)
        && result.contains(#""claude-code":"unknown""#)
        && !result.contains("private-id") && !result.contains("hidden"), "read-only app status")
    try require(
      try request(["-X", "OPTIONS", "-H", "Access-Control-Request-Method: GET"])
        .contains("Access-Control-Allow-Private-Network: true"), "status preflight")
    try require(
      try request(origin: "https://untrusted.example").contains("403 Forbidden"), "reject origin")
    try require(
      try request(["-H", "Host: other.invalid"]).contains("403 Forbidden"), "reject host")
    try require(try request(["-X", "POST"]).contains("403 Forbidden"), "reject write")
    try require(try request(path: "/connect").contains("403 Forbidden"), "reject action")
  }
  print("PASS Docs URL, four native routes and loopback status with restricted origins")
}

private func verifyCodexMonitor(_ directory: URL) throws {
  let root = directory.appendingPathComponent("isolated-hook-test")
  for subdirectory in [".codex", ".idealoom"] {
    try FileManager.default.createDirectory(
      at: root.appendingPathComponent(subdirectory), withIntermediateDirectories: true)
  }
  let config = root.appendingPathComponent(".codex/config.toml")
  let activation = root.appendingPathComponent(".idealoom/codex-plugin.json")
  try Data("review".utf8).write(to: config)
  try Data("{}".utf8).write(to: activation)
  var results = [CodexApproval]()
  let monitor = CodexMonitor(
    home: root,
    probe: {
      CodexApproval(rawValue: (try? String(contentsOf: config, encoding: .utf8)) ?? "")
        ?? .unavailable
    }
  ) { results.append($0) }
  func wait(_ expected: CodexApproval) throws {
    let deadline = Date().addingTimeInterval(3)
    while results.last != expected && Date() < deadline {
      RunLoop.main.run(until: Date().addingTimeInterval(0.03))
    }
    try require(results.last == expected, "live approval " + expected.rawValue)
  }
  monitor.check()
  try wait(.review)
  for state in [CodexApproval.approved, .disabled, .approved] {
    try Data(state.rawValue.utf8).write(to: config, options: .atomic)
    try wait(state)
  }
  let count = results.count
  monitor.check()
  RunLoop.main.run(until: Date().addingTimeInterval(0.14))
  try require(results.count == count, "unchanged approval does not start a new probe")
  try FileManager.default.removeItem(at: activation)
  try withExtendedLifetime(monitor) { try wait(.unknown) }
  print("PASS Codex approval transitions, file replacement, polling cache and removal")
}
