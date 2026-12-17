import SwiftUI

enum Maintenance: String {
  case quit, busy, ready, updated, manual, host, restart, inactive, newer, missing, recover, failed
}

extension Workspace {
  static func enrolled(_ versions: [String:PluginVersion], saved: [String]?, excluded: Set<String>?)
    -> (managed: Set<String>, excluded: Set<String>)
  {
    let active = Set(versions.compactMap { $0.value.active == true ? $0.key : nil })
    // The old build stored only the enabled list. An explicit empty list
    // means opt-out, while a missing preference means an older installation.
    let blocked = excluded ?? (saved.map { active.subtracting($0) } ?? [])
    return (Set(saved ?? []).union(active).subtracting(blocked), blocked)
  }

  func adoptConnections(_ versions: [String:PluginVersion]) {
    guard !isolated, !versions.isEmpty else { return }
    let prefs = UserDefaults.standard
    let policy = Self.enrolled(versions, saved: prefs.stringArray(forKey: "managedAdapters"),
      excluded: prefs.stringArray(forKey: "maintenanceExclusions").map { Set($0) })
    if managed != policy.managed { managed = policy.managed }
    prefs.set(Array(policy.excluded), forKey: "maintenanceExclusions")
    saveMaintenance()
  }

  func saveMaintenance() {
    guard !isolated else { return }
    UserDefaults.standard.set(Array(managed), forKey: "managedAdapters")
    MaintenanceService.registerIfNeeded(!managed.isEmpty)
  }

  func setManaged(_ id: String, _ enabled: Bool) {
    if enabled { managed.insert(id) } else { managed.remove(id) }
    maintenance[id] = nil
    retryAfter[id] = nil
    retryCount[id] = nil
    guard !isolated else { return }
    let prefs = UserDefaults.standard
    var excluded = Set(prefs.stringArray(forKey: "maintenanceExclusions") ?? [])
    if enabled { excluded.remove(id) } else { excluded.insert(id) }
    prefs.set(Array(excluded), forKey: "maintenanceExclusions")
    prefs.removeObject(forKey: "maintenanceBuild." + id)
    saveMaintenance()
    if enabled { checkIdle() }
  }

  func nextMaintenance() -> String? {
    guard !paused, !versionCheckFailed, maintaining == nil, connecting == nil, !versionCheckRunning
    else { return nil }
    return clients.map { $0.0 }.first { id in
      guard managed.contains(id), let v = pluginVersions[id], v.installed != nil,
        v.status != "newer", v.active != false, let record = connection(id),
        record.saveMode == "automatic", record.status != "disconnected"
      else { return false }
      if v.shared == true && !v.canUpdate { return false }
      if let retry = retryAfter[id] {
        if maintenance[id] == .quit && MaintenanceService.deepSeekRunning { return false }
        return retry <= Date()
      }
      return maintenance[id] == nil
    }
  }

  func checkIdle() {
    guard !isolated, loaded, readError.isEmpty, !paused else { return }
    if let id = nextMaintenance() { startMaintenance(id) }
    else if Date() >= nextInspection && !managed.isEmpty { refreshVersions() }
  }

  func startMaintenance(_ id: String) {
    guard !isolated, !paused, managed.contains(id), maintaining == nil, connecting == nil,
      MaintenanceService.build > 0 else { return }
    maintenance[id] = nil
    retryAfter[id] = nil
    maintaining = id
    let home = self.home
    let running = MaintenanceService.deepSeekRunning
    UserDefaults.standard.removeObject(forKey: "maintenanceBuild." + id)
    DispatchQueue.global(qos: .utility).async {
      let (result, versions) = MaintenanceService.perform(id, home: home, running: running)
      DispatchQueue.main.async {
        self.maintaining = nil
        self.maintenance[id] = result
        MaintenanceService.record(result, id)
        if let versions { self.pluginVersions = versions }
        if result == .busy || result == .quit || result == .restart {
          self.retryAfter[id] = Date().addingTimeInterval(result == .busy ? 60 : 20)
        } else if result == .failed && self.retryCount[id, default: 0] < 2 {
          self.retryCount[id, default: 0] += 1
          self.retryAfter[id] = Date().addingTimeInterval(self.retryCount[id] == 1 ? 30 : 300)
        }
        if result == .updated {
          self.setVerificationBaseline(id)
          if id == "codex" { self.checkCodex(force: true) }
          self.refresh()
        }
        if self.pendingCheck != nil { self.refreshVersions() } else { self.checkIdle() }
      }
    }
  }

  func setVerificationBaseline(_ id: String) {
    if let stamp = connection(id)?.updatedAt {
      verificationBaseline[id] = stamp
      if !isolated { UserDefaults.standard.set(verificationBaseline, forKey: "adapterBaseline") }
    }
  }

  func needsVerification(_ id: String) -> Bool {
    guard let baseline = verificationBaseline[id] else { return false }
    return connection(id)?.updatedAt == baseline
  }

  func maintenanceHint(_ id: String) -> String? {
    switch maintenance[id] {
    case .failed where retryAfter[id] == nil:
      return english ? "Could not verify the plugin. Check its source." : "未能验证插件，请检查安装来源。"
    case .recover:
      return english ? "Check the plugin in the host before retrying." : "回退结果不确定，请先在客户端检查插件。"
    case .manual, .host:
      return english ? "Check the existing plugin in the host." : "请在客户端核对原有插件的来源和启用状态。"
    case .restart:
      return english ? "Restart DeepSeek Harness to load the plugin." : "请重启 DeepSeek Harness 加载插件。"
    default: return nil
    }
  }

  func actionLabel(_ id: String) -> String? {
    let state = hostButtonState(id)
    if id == "codex" && ["review","disabled","inactive"].contains(state) {
      return english ? "Authorize" : "前往授权"
    }
    guard state != "unknown", !paused else { return nil }
    if maintenanceHint(id) != nil || pluginVersions[id]?.status == "unknown"
      || (!versionCheckRunning && !versionCheckFailed && inspected && pluginVersions[id] == nil)
    { return english ? "Repair" : "修复连接" }
    return nil
  }

  func repair(_ id: String) {
    panel = .usage
    guard !isolated else { return }
    if id == "codex", ["review","disabled","inactive"].contains(hostButtonState(id)) {
      panel = .connections
      checkCodex(force: true)
      NSWorkspace.shared.open(URL(fileURLWithPath: "/Applications/ChatGPT.app"))
    }
  }

  func disconnect(_ id: String) {
    guard !isolated, maintaining == nil, connecting == nil, let record = connection(id) else { return }
    let alert = NSAlert()
    alert.messageText = english ? "Disconnect \(clientName(id))?" : "断开 \(clientName(id))？"
    alert.informativeText = english
      ? "Stop automatic capture and maintenance. Pending turns and held ideas will be cleared. Saved topics and the installed plugin remain."
      : "停止自动记录和维护，清除未完成对话和暂候想法。保留已保存的主题和插件。"
    alert.addButton(withTitle: t("取消"))
    alert.addButton(withTitle: english ? "Disconnect" : "断开连接")
    guard alert.runModal() == .alertSecondButtonReturn else { return }
    let home = self.home
    connecting = id
    DispatchQueue.global(qos: .utility).async {
      let result = try? Publisher.run(home: home, request: [
        "action":"disconnect", "host":id, "id":record.id,
      ])
      DispatchQueue.main.async {
        self.connecting = nil
        if result?["removed"] as? Bool == true {
          self.setManaged(id, false)
          self.refresh()
          self.refreshVersions()
        } else {
          self.notice = self.english ? "Check the connection and retry." : "请检查连接后重试。"
        }
      }
    }
  }
}
