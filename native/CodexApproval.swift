import Foundation

enum CodexApproval: String {
  case unknown, checking, approved, review, disabled, inactive, unavailable
}

// Watch the files Codex replaces on review. The four-second snapshot tick
// also catches first installation and missed events. Only changes or explicit
// checks start a short-lived, read-only hooks/list request.
final class CodexMonitor {
  private struct Stamp: Equatable {
    let inode: UInt64
    let modified: Date
    let size: UInt64
    init?(_ url: URL) {
      guard let info = try? FileManager.default.attributesOfItem(atPath: url.path),
        let inode = info[.systemFileNumber] as? NSNumber,
        let modified = info[.modificationDate] as? Date,
        let size = info[.size] as? NSNumber
      else { return nil }
      self.inode = inode.uint64Value
      self.modified = modified
      self.size = size.uint64Value
    }
  }

  private let paths: [URL]
  private let probe: () -> CodexApproval
  private let report: (CodexApproval) -> Void
  private var last: [Stamp?] = []
  private var watchers = [DispatchSourceFileSystemObject]()
  private var pending: DispatchWorkItem?
  private var running = false, recheck = false
  private var retry = Date.distantFuture

  init(home: URL, probe: (() -> CodexApproval)? = nil, report: @escaping (CodexApproval) -> Void) {
    paths = [".idealoom/codex-plugin.json", ".codex/config.toml", ".codex/hooks.json"]
      .map { home.appendingPathComponent($0) }
    self.report = report
    self.probe =
      probe ?? {
        guard let reply = try? Publisher.run(home: home, request: ["action": "codex-status"]),
          let value = reply["approval"] as? String, let state = CodexApproval(rawValue: value)
        else { return .unavailable }
        return state
      }
  }

  deinit {
    pending?.cancel()
    watchers.forEach { $0.cancel() }
  }

  private func watch() {
    watchers.forEach { $0.cancel() }
    watchers = paths.compactMap { url in
      let fd = open(url.path, O_EVTONLY | O_CLOEXEC)
      guard fd >= 0 else { return nil }
      let source = DispatchSource.makeFileSystemObjectSource(
        fileDescriptor: fd,
        eventMask: [.write, .rename, .delete, .attrib], queue: .main)
      source.setCancelHandler { close(fd) }
      source.setEventHandler { [weak self] in
        guard let self else { return }
        self.pending?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.check(force: true) }
        self.pending = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25, execute: work)
      }
      source.resume()
      return source
    }
  }

  func check(force: Bool = false) {
    let current = paths.map(Stamp.init)
    let changed = current != last
    guard force || changed || Date() >= retry else { return }
    guard !running else {
      recheck = true
      return
    }
    let first = last.first == nil || last[0] == nil
    last = current
    retry = .distantFuture
    if changed { watch() }
    guard current[0] != nil else {
      report(.unknown)
      return
    }
    if first { report(.checking) }
    running = true
    let query = probe
    DispatchQueue.global(qos: .utility).async { [weak self] in
      let state = query()
      DispatchQueue.main.async { [weak self] in
        guard let self else { return }
        self.running = false
        if self.recheck || self.paths.map(Stamp.init) != self.last {
          self.recheck = false
          self.check(force: true)
          return
        }
        if state == .unavailable { self.retry = Date().addingTimeInterval(60) }
        self.report(state)
      }
    }
  }
}

extension Workspace {
  func checkCodex(force: Bool = false) {
    guard !isolated, !paused else { return }
    if codexMonitor == nil {
      codexMonitor = CodexMonitor(home: home) { [weak self] state in
        guard let self, !self.paused, self.codexApproval != state else { return }
        self.codexApproval = state
      }
    }
    codexMonitor?.check(force: force)
  }

  var codexHint: String? {
    switch connectionState("codex") {
    case "error", "organize_failed":
      return english ? "Hooks enabled. The last capture failed." : "钩子已启用，上次整理失败。"
    case "review", "disabled":
      return english
        ? "Codex → Settings → Hooks. Review and enable IdeaLoom’s UserPromptSubmit and Stop."
        : "Codex → 设置 → 钩子，审核并启用 IdeaLoom 的 UserPromptSubmit 和 Stop。"
    case "inactive":
      return english ? "Enable IdeaLoom in Codex → Plugins." : "在 Codex → 插件中启用 IdeaLoom。"
    case "approved":
      if let status = connection("codex")?.status, status == "capturing" || status == "captured" {
        return english ? "Waiting for the first capture result." : "正在等待首次整理结果。"
      }
      return english ? "Start a new chat to verify automatic capture." : "新开会话，验证自动整理。"
    case "unavailable":
      return english ? "Unable to read Codex hook status. Click to retry." : "暂时无法读取钩子状态，点击重试。"
    default: return nil
    }
  }

  func connectionLabel(_ state: String) -> String {
    switch state {
    case "connected", "approved": return t("已连接")
    case "review": return english ? "Review" : "待审核"
    case "inactive", "disabled": return english ? "Disabled" : "未启用"
    case "checking": return english ? "Checking…" : "检测中…"
    case "unavailable": return t("重试")
    case "connecting": return t("连接中…")
    default: return t("连接")
    }
  }
}
