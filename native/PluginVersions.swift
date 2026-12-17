import SwiftUI

struct PluginVersion: Decodable, Equatable {
  let installed: String?
  let target: String
  let status: String
  let changes: [String]
  var shared: Bool? = nil
  var active: Bool? = nil
  var baseline: String? = nil
  var canUpdate: Bool { status == "older" || status == "different" }
  func title(_ english: Bool) -> String {
    guard let installed else { return english ? "Version unavailable" : "版本暂不可用" }
    switch status {
    case "older":
      return english ? "Update \(installed) → \(target)" : "可更新 \(installed) → \(target)"
    case "different": return english ? "v\(installed) · Code differs" : "v\(installed) · 整理组件有差异"
    case "newer": return english ? "v\(installed) · Newer than bundled" : "v\(installed) · 高于内置版本"
    default: return "v" + installed
    }
  }
  func detail(_ english: Bool) -> String {
    if changes.isEmpty { return title(english) }
    var parts = [String]()
    if changes.contains("planner") { parts.append(english ? "Retention rules" : "价值判断") }
    if changes.contains("capture") { parts.append(english ? "Capture" : "对话采集") }
    if changes.contains("store") || changes.contains("snapshot") {
      parts.append(english ? "Storage and status" : "存储与回执")
    }
    return (english ? "Differences in " : "差异涉及") + parts.joined(separator: english ? ", " : "、")
  }
}
extension Workspace {
  static func versions(_ response: [String: Any]?) -> [String: PluginVersion]? {
    guard let values = response?["versions"] as? [String: Any],
      let data = try? JSONSerialization.data(withJSONObject: values)
    else { return nil }
    return try? JSONDecoder().decode([String: PluginVersion].self, from: data)
  }
  func refreshVersions() {
    guard !isolated, !versionCheckRunning, !paused, maintaining == nil else { return }
    nextInspection = Date().addingTimeInterval(300)
    versionCheckRunning = true
    let home = self.home
    DispatchQueue.global(qos: .utility).async {
      let result = Self.versions(
        try? Publisher.run(home: home, request: ["action": "plugin-versions"]))
      DispatchQueue.main.async {
        self.versionCheckRunning = false
        let selected = self.pendingCheck
        self.pendingCheck = nil
        guard !self.paused else { return }
        self.versionCheckFailed = result == nil
        if let result {
          self.inspected = true
          self.adoptConnections(result)
          for (id, v) in result {
            var previous = self.pluginVersions[id]
            previous?.baseline = v.baseline
            guard previous != v else { continue }
            self.retryAfter[id] = nil
            self.retryCount[id] = nil
            if v.status == "current" && self.pluginVersions[id]?.canUpdate == true {
              self.setVerificationBaseline(id)
            }
            self.maintenance[id] = nil
          }
          self.pluginVersions = result
        }
        if let selected {
          if result == nil {
            self.notice =
              self.english
              ? "Could not check plugins. Retry with Node.js 24+."
              : "未能检查插件，请确认已安装 Node.js 24+ 后重试。"
          } else {
            self.routeHost(selected)
          }
        } else {
          self.checkIdle()
        }
      }
    }
  }
}
struct VersionLine: View {
  @ObservedObject var m: Workspace
  let id: String
  var body: some View {
    if let plugin = m.pluginVersions[id] {
      Text(plugin.title(m.english)).font(.caption).foregroundStyle(muted)
        .help(plugin.detail(m.english))
    }
    if m.actionLabel(id) != nil && m.hostButtonState(id) != "review" {
      if let message = m.maintenanceHint(id) {
        Text(message).font(.caption).foregroundStyle(muted).fixedSize(horizontal: false, vertical: true)
      }
      HStack {
        Button(m.english ? "Check again" : "重新检测") {
          m.maintenance[id] = nil
          m.retryAfter[id] = nil
          m.retryCount[id] = nil
          m.refreshVersions()
        }
        Button(m.english ? "Connection help" : "接入帮助") { m.openDocumentation() }
      }.font(.caption).buttonStyle(.plain).foregroundStyle(violet)
    }
  }
}
