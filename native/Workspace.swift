import ServiceManagement
import SwiftUI

let clients = [
  ("codex", "Codex", ["ChatGPT", "Codex"], "codex"),
  ("claude-code", "Claude Code", ["Claude"], "claude-code"),
  ("deepseek-harness", "DeepSeek Harness", ["DeepSeek Harness"], "deepseek"),
  ("grok-build", "Grok Build (Cursor)", ["Grok Build", "Cursor"], "grok-build"),
]
func clientName(_ id: String) -> String { clients.first { $0.0 == id }?.1 ?? id }

let example = Record(
  id: "sample", harness: "示例",
  canvas: Graph(
    title: "蓝杉展览 · 入场设计", summary: "如何让周六的观众少排队，同时保留现场入场的机会？",
    nodes: [
      Card(
        id: "a", type: "疑问", title: "周末入场排队太久", detail: "周六上午观众集中到达。目标是把排队时间缩短到 10 分钟以内。",
        source: Source(
          session: "示例讨论", turn: "1", from: "user", quote: "高峰期排了三十多分钟，我们能不能把等待时间降到十分钟？")),
      Card(
        id: "b", type: "决定", title: "周六先试行分时预约", detail: "每半小时开放一个时段，预留两成名额给现场观众。",
        source: Source(session: "示例讨论", turn: "2", from: "user", quote: "先做一次分时试验，留 20% 给现场观众。"),
        confirmation: "confirmed"),
      Card(id: "c", type: "决定", title: "暂缓增设通道", detail: "入口宽度有限，增加一道检票口可能把拥堵转移到展厅内。"),
      Card(id: "d", type: "验证", title: "排队能否缩短到 10 分钟？", detail: "比较预约和现场两组观众，观察午前高峰与全天的差异。"),
      Card(id: "f", type: "方向", title: "每半小时分批入场", detail: "按预约时段分批检票，减少开馆时的集中到达。"),
      Card(id: "g", type: "方向", title: "增设检票通道", detail: "高峰期增加一条并行通道，评估检票处理量和入口空间。"),
    ],
    relations: [
      Edge(from: "a", to: "f", kind: "方案一"), Edge(from: "a", to: "g", kind: "方案二"),
      Edge(from: "f", to: "b", kind: "采用"), Edge(from: "g", to: "c", kind: "暂缓"),
      Edge(from: "b", to: "d", kind: "下一步"),
    ]))

enum Panel: String, Identifiable {
  case connections, settings, rename, remove, usage
  var id: String { rawValue }
}
struct Hit: Identifiable {
  let topic: String, node: String?, title: String, detail: String
  var id: String { topic + "/" + (node ?? "") }
}
final class Workspace: ObservableObject {
  let home: URL, library: Library, isolated: Bool
  var requestedDocumentation: URL?
  var requestedConnection: String?
  private(set) var loaded = false
  var onInitialRead: (() -> Void)?
  lazy var clipboard: NSPasteboard = isolated ? NSPasteboard.withUniqueName() : .general
  @discardableResult func put(_ text: String) -> Bool {
    guard !text.isEmpty else { return false }
    clipboard.clearContents()
    return clipboard.setString(text, forType: .string)
  }
  private let reader = SnapshotReader()
  let queue = DispatchQueue(label: "cn.molmind.idealoom.snapshots", qos: .utility)
  private var timer: Timer?, busy = false
  @Published var local: [Record] = []
  @Published var published: [Record] = []
  @Published var receipt: Receipt?
  @Published var readError = ""
  @Published var notice = ""
  @Published var panel: Panel?
  @Published var current = "sample"
  @Published var selected: String?
  @Published var query = ""
  @Published var focus = 0
  @Published var autoExpand = false {
    didSet { if !isolated { UserDefaults.standard.set(autoExpand, forKey: "autoExpand") } }
  }
  @Published var inspectorOffset = 0.0 {
    didSet { if !isolated { UserDefaults.standard.set(inspectorOffset, forKey: "headerOffset") } }
  }
  @Published var topicWidth: CGFloat = 244 {
    didSet { if !isolated { UserDefaults.standard.set(topicWidth, forKey: "topicWidth") } }
  }
  @Published var showTopics = false
  @Published var showSearch = false
  @Published var expanded = false
  @Published var grid = true {
    didSet { if !isolated { UserDefaults.standard.set(!grid, forKey: "hideGrid") } }
  }
  var layoutKey: String { current == "sample" ? "sample-web" : current }
  @Published var version = 0
  @Published var scale: Double = 1
  @Published var command = 0
  @Published var paused = false
  @Published var connecting: String?
  @Published var codexApproval: CodexApproval = .unknown
  var codexMonitor: CodexMonitor?
  @Published var pluginVersions = [String: PluginVersion]()
  @Published var versionCheckFailed = false
  @Published var versionCheckRunning = false
  @Published var maintaining: String?
  @Published var managed: Set<String> = []
  @Published var maintenance: [String: Maintenance] = [:]
  @Published var verificationBaseline: [String: String] = [:]
  var retryCount: [String: Int] = [:]
  var inspected = false
  var nextInspection = Date.distantFuture
  var retryAfter: [String: Date] = [:]
  var pendingCheck: String?
  @Published var login = false
  var factor: Double = 1
  var points = [String: CGPoint]()
  @Published var menu: TopicTarget?
  @Published var editing: Record?
  @Published var updating = false
  @Published var suggestions = true
  @Published var suggestionVersion: Int?
  @Published var settingsBusy = false
  @Published var hideArchived = false {
    didSet {
      if !isolated { UserDefaults.standard.set(hideArchived, forKey: "hideArchived") }
      if current.isEmpty { version += 1 }
    }
  }
  @Published var pinch: Double = 100 {
    didSet { if !isolated { UserDefaults.standard.set(pinch, forKey: "pinch") } }
  }
  @Published var english = false {
    didSet {
      if !isolated { UserDefaults.standard.set(english, forKey: "english") }
    }
  }
  var demo: Record { local.first { $0.id == "sample" } ?? example }
  var topics: [Record] { records + (demo.visible ? [demo] : []) }
  var visibleTopics: [Record] { topics.filter { !hideArchived || $0.archived != true } }
  var topicRows: [Record] {
    topics.filter { $0.archived != true }.sorted { $0.pinned == true && $1.pinned != true }
  }
  var archivedRows: [Record] { topics.filter { $0.archived == true } }

  var records: [Record] {
    let ids = Set(published.map(\.id))
    return published.filter(\.visible)
      + local.filter { $0.id != "sample" && !ids.contains($0.id) && $0.visible }
  }
  var record: Record? { topics.first { $0.id == current } }
  var graph: Graph {
    if let r = record { return r.display }
    let active = visibleTopics
    let ids = Set(active.map(\.id))
    return Graph(
      title: t("图谱概览"), summary: "",
      nodes: active.map {
        Card(
          id: $0.id, type: clientName($0.harness), title: $0.title, detail: $0.canvas?.summary ?? ""
        )
      },
      relations: active.flatMap { r in
        (r.links ?? []).filter { ids.contains($0.to) }.map {
          Edge(from: r.id, to: $0.to, kind: $0.kind)
        }
      })
  }
  var card: Card? { selected.flatMap { id in graph.nodes.first { $0.id == id } } }
  var hits: [Hit] {
    let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !needle.isEmpty else { return [] }
    var list = [Hit]()
    for r in visibleTopics {
      let g = r.display
      if (r.title + g.summary).localizedStandardContains(needle) {
        list.append(Hit(topic: r.id, node: nil, title: r.title, detail: g.summary))
      }
      for n in g.nodes where n.searchable.localizedStandardContains(needle) {
        let text = n.searchable
        let match = text.localizedStandardRange(of: needle)?.lowerBound ?? text.startIndex
        let start = text.index(match, offsetBy: -17, limitedBy: text.startIndex) ?? text.startIndex
        list.append(
          Hit(
            topic: r.id, node: n.id, title: n.title,
            detail: (start == text.startIndex ? "" : "…")
              + String(text[start...].prefix(80)).replacingOccurrences(of: "\n", with: " ")))
        if list.count >= 100 { return list }
      }
    }
    return list
  }
  init(home: URL, isolated: Bool) throws {
    self.home = home
    self.isolated = isolated
    library = try Library(
      home.appendingPathComponent("Library/Application Support/IdeaLoom"), isolated: isolated)
    local = try library.all()
    if !isolated {
      topicWidth = min(640, max(244, UserDefaults.standard.double(forKey: "topicWidth")))
      hideArchived = UserDefaults.standard.bool(forKey: "hideArchived")
      english = UserDefaults.standard.bool(forKey: "english")
      let ratio = UserDefaults.standard.double(forKey: "pinch")
      if ratio >= 25 && ratio <= 300 { pinch = ratio }
      autoExpand = UserDefaults.standard.bool(forKey: "autoExpand")
      expanded = autoExpand
      inspectorOffset = UserDefaults.standard.double(forKey: "headerOffset")
      grid = !UserDefaults.standard.bool(forKey: "hideGrid")
      login = SMAppService.mainApp.status == .enabled
      managed = Set(UserDefaults.standard.stringArray(forKey: "managedAdapters") ?? [])
      verificationBaseline =
        UserDefaults.standard.dictionary(forKey: "adapterBaseline") as? [String: String] ?? [:]
    }
    refresh(first: true)
    refreshVersions()
    // Isolated window checks supply their own in-memory receipts. Polling the
    // empty fixture directory mid-test would overwrite those approval states.
    guard !isolated else { return }
    timer = Timer.scheduledTimer(withTimeInterval: 4, repeats: true) { [weak self] _ in
      self?.refresh()
      self?.checkIdle()
    }
    timer?.tolerance = 1
  }
  func refresh(first: Bool = false) {
    checkCodex()
    guard !paused && !busy else { return }
    busy = true
    queue.async { [self] in
      let result = Result { try reader.scan(home) }
      DispatchQueue.main.async { [self] in
        busy = false
        defer {
          if first {
            loaded = true
            onInitialRead?()
            onInitialRead = nil
            checkIdle()
          }
        }
        guard !paused else { return }
        switch result {
        case .failure(let error): readError = error.localizedDescription
        case .success(let (items, info, errors)):
          if info != receipt { receipt = info }
          let message = errors > 0 ? "有 \(errors) 份快照读取失败，可能显示上次内容" : ""
          if readError != message { readError = message }
          let stamps = { (rs: [Record]) in
            rs.map {
              [$0.id, $0.updatedAt ?? "", $0.status ?? "", String($0.revision ?? 0)].joined()
            }
          }
          let changed = stamps(items) != stamps(published)
          let previous =
            current.isEmpty ? stamps(records) : stamps(published.filter { $0.id == current })
          if changed { published = items }
          let latest =
            current.isEmpty ? stamps(records) : stamps(published.filter { $0.id == current })
          if first {
            open(topicRows.first?.id ?? "")
          } else if changed && previous != latest && current != "sample" {
            if current != "" && record == nil { open("") } else { reloadLayout() }
          }
        }
      }
    }
  }
  func open(_ id: String, node: String? = nil, keepTopics: Bool = false) {
    menu = nil
    showSearch = false
    if !keepTopics { showTopics = false }
    current = id
    query = ""
    selected = node
    reloadLayout()
  }
  func reloadLayout() {
    points = [:]
    do {
      if let data = try library.value(layoutKey) {
        points = try JSONDecoder().decode([String: CGPoint].self, from: data)
      }
    } catch { notice = error.localizedDescription }
    version += 1
  }
  @discardableResult func store(_ value: [String: CGPoint]) -> Bool {
    do {
      try library.saveLayout(layoutKey, value)
      points = value
      return true
    } catch {
      notice = error.localizedDescription
      return false
    }
  }
  func select(_ id: String?) {
    if current.isEmpty, let id { open(id) } else { selected = id }
  }
  func zoom(_ value: Double) {
    factor = value
    command += 1
  }
  func togglePause() {
    paused.toggle()
    if !paused {
      checkCodex(force: true)
      refreshVersions()
      refresh()
    }
  }
  func toggleLogin(_ value: Bool) {
    guard !isolated else { return }
    do {
      if value {
        try SMAppService.mainApp.register()
      } else {
        try SMAppService.mainApp.unregister()
      }
      login = SMAppService.mainApp.status == .enabled
      if SMAppService.mainApp.status == .requiresApproval {
        SMAppService.openSystemSettingsLoginItems()
      }
    } catch { notice = error.localizedDescription }
  }
  func connect(_ id: String) {
    guard connecting == nil, let client = clients.first(where: { $0.0 == id }) else {
      return
    }
    if isolated {
      requestedConnection = id
      return
    }
    connecting = id
    let alert = NSAlert()
    alert.messageText = t("连接") + " " + client.1 + "?"
    alert.informativeText =
      english
      ? "Organize new chats locally and maintain this plugin in the background, even after quitting IdeaLoom. This may use model credits and start the local viewer."
      : "自动整理新对话到本机，允许退出 IdeaLoom 后在后台维护插件。可能产生模型用量并启动本机图谱服务。"
    alert.addButton(withTitle: t("取消"))
    alert.addButton(withTitle: t("连接"))
    guard alert.runModal() == .alertSecondButtonReturn else {
      connecting = nil
      return
    }
    DispatchQueue.global().async {
      let process = Process()
      let pipe = Pipe()
      process.executableURL = Bundle.main.bundleURL.appendingPathComponent(
        "Contents/Helpers/Adapter.app/Contents/MacOS/IdeaLoomConnect")
      process.arguments = ["--inline", client.3]
      process.standardOutput = pipe
      var configured = false
      var message = "无法启动适配器"
      do {
        try process.run()
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        let r = try JSONSerialization.jsonObject(with: data) as? [String: Any]
        if r?["configured"] as? Bool == true {
          configured = true
          message = id == "codex" ? "" : client.1 + " 已配置，请新开会话验证自动整理。"
        } else {
          message = r?["error"] as? String ?? "已取消接入"
        }
      } catch { message = error.localizedDescription }
      let result = message
      let accepted = configured
      DispatchQueue.main.async {
        self.connecting = nil
        self.notice = result
        if accepted {
          self.setManaged(id, true)
          self.maintenance[id] = nil
        }
        self.refreshVersions()
        if id == "codex" && result.isEmpty {
          self.checkCodex(force: true)
        }
        self.refresh()
      }
    }
  }
}
