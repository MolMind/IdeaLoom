import SwiftUI

enum TopicAction: String { case rename, pin, unpin, archive, unarchive, remove }
struct TopicTarget {
  let record: Record
  let rect: CGRect
}

// The desktop library owns the demo and legacy local records. Published
// topics are edited by the same store and transaction as the Harness.
enum Publisher {
  static func run(home: URL, request: [String: Any]) throws -> [String: Any] {
    let paths = [
      "/opt/homebrew/opt/node@24/bin/node", "/usr/local/opt/node@24/bin/node",
      "/opt/homebrew/bin/node", "/usr/local/bin/node",
    ]
    guard let node = paths.first(where: { FileManager.default.isExecutableFile(atPath: $0) }),
      let script = Bundle.main.url(forResource: "topic-actions", withExtension: "mjs")
    else {
      throw Problem("此操作需要本机适配器和 Node.js 24+。")
    }
    let process = Process()
    let input = Pipe()
    let output = Pipe()
    process.executableURL = URL(fileURLWithPath: node)
    process.arguments = [script.path]
    process.environment = ["HOME": home.path, "PATH": "/usr/bin:/bin", "LANG": "en_US.UTF-8"]
    process.currentDirectoryURL = home
    process.standardInput = input
    process.standardOutput = output
    let bytes = try JSONSerialization.data(withJSONObject: request)
    try process.run()
    try input.fileHandleForWriting.write(contentsOf: bytes)
    try input.fileHandleForWriting.close()
    let data = output.fileHandleForReading.readDataToEndOfFile()
    process.waitUntilExit()
    guard let reply = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
      throw Problem("本机适配器不可用，请检查 Node.js 24+。")
    }
    if let error = reply["error"] as? String { throw Problem(error) }
    guard process.terminationStatus == 0 else { throw Problem("操作失败") }
    return reply
  }
}
extension Workspace {
  func loadSuggestionSetting(_ value: Bool? = nil) {
    guard !settingsBusy else { return }
    var request: [String: Any] = ["action": "settings"]
    if let value {
      guard let suggestionVersion else { return }
      request["version"] = suggestionVersion
      request["enabled"] = value
    }
    settingsBusy = true
    let payload = request
    queue.async { [self] in
      let result = Result { try Publisher.run(home: home, request: payload) }
      DispatchQueue.main.async { [self] in
        settingsBusy = false
        switch result {
        case .success(let reply):
          suggestionVersion = reply["version"] as? Int
          suggestions = reply["enabled"] as? Bool ?? true
        case .failure(let error):
          suggestionVersion = nil
          if value != nil {
            notice = error.localizedDescription
            loadSuggestionSetting()
          }
        }
      }
    }
  }
  func prompt(_ action: TopicAction, _ r: Record) {
    menu = nil
    editing = r
    panel = action == .rename ? .rename : .remove
  }
  func change(_ action: TopicAction, _ r: Record, title: String = "") {
    menu = nil
    guard !updating else { return }
    let name = title.trimmingCharacters(in: .whitespacesAndNewlines)
    if action == .rename && (name.isEmpty || name.utf16.count > 140) {
      notice = t("请输入 1–140 字的主题名称。")
      return
    }
    guard let active = topics.first(where: { $0.id == r.id }), active.revision == r.revision else {
      notice = t("主题已更新，请重试。")
      panel = nil
      return
    }
    let isPublished = published.contains { $0.id == r.id }
    if isPublished {
      guard let revision = r.revision else {
        notice = t("主题版本无效")
        return
      }
      updating = true
      queue.async { [self] in
        let result = Result { () -> [Record] in
          let reply = try Publisher.run(
            home: home,
            request: ["action": action.rawValue, "revision": revision, "id": r.id, "title": name])
          let updated = try SnapshotReader().scan(home).0
          guard let expected = reply["revision"] as? Int, reply["id"] as? String == r.id,
            let snapshot = updated.first(where: { $0.id == r.id }),
            (snapshot.revision ?? 0) >= expected,
            action != .remove || !snapshot.visible
          else { throw Problem("暂未读到最新修订，请刷新。") }
          return updated
        }
        DispatchQueue.main.async { [self] in
          updating = false
          switch result {
          case .success(let items):
            published = items
            complete(action, r.id)
          case .failure(let error):
            panel = nil
            notice = error.localizedDescription
            refresh()
          }
        }
      }
      return
    }
    do {
      var next = r
      switch action {
      case .rename: next.canvas?.title = name
      case .pin, .unpin:
        guard r.archived != true else { return }
        next.pinned = action == .pin
      case .archive, .unarchive:
        next.archived = action == .archive
        if action == .archive { next.pinned = false }
      case .remove: next = Record(id: r.id, harness: r.harness, canvas: nil, topicRemoved: true)
      }
      next.revision = (r.revision ?? 0) + 1
      if action == .remove && r.id != "sample" {
        try library.remove(r.id)
      } else {
        try library.saveTopic(next)
      }
      local = try library.all()
      complete(action, r.id)
    } catch { notice = error.localizedDescription }
  }
  private func complete(_ action: TopicAction, _ id: String) {
    if panel == .rename || panel == .remove { panel = nil }
    if action == .remove {
      try? library.saveLayout(id == "sample" ? "sample-web" : id, [:])
      if current == id {
        open(topicRows.first?.id ?? "", keepTopics: true)
        return
      }
    }
    if current.isEmpty { reloadLayout() }
  }
}
