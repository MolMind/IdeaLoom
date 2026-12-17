import AppKit
import ServiceManagement

// Launchd runs a short, headless pass from the installed app. No daemon,
// background viewer, independent downloader or second copy of the plugin.
enum MaintenanceService {
  static let agent = SMAppService.agent(plistName: "cn.molmind.idealoom.maintenance.plist")
  static let build = Int(Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "") ?? 0
  static var installed: Bool {
    let parent = Bundle.main.bundleURL.deletingLastPathComponent().standardizedFileURL.path
    return ["/Applications", NSHomeDirectory() + "/Applications"].contains(parent)
  }
  static var deepSeekRunning: Bool {
    NSRunningApplication.runningApplications(withBundleIdentifier: "com.deepseek.dsh")
      .contains { !$0.isTerminated }
  }

  static func registerIfNeeded(_ enabled: Bool) {
    guard installed else { return }
    if enabled && agent.status == .notRegistered {
      try? agent.register()
    } else if !enabled && agent.status == .enabled {
      try? agent.unregister()
    }
  }

  static func perform(_ id: String, home: URL, running: Bool) -> (Maintenance, [String: PluginVersion]?) {
    let response = try? Publisher.run(home: home, request: [
      "action": "maintain", "host": id, "build": build, "deepSeekRunning": running,
    ])
    return (Maintenance(rawValue: response?["result"] as? String ?? "") ?? .failed,
      Workspace.versions(response))
  }

  // Wake only for a new build or deferred work. Terminal issues need a new
  // inspection by the app. No installer is polled in the steady state.
  static func record(_ result: Maintenance, _ id: String, defaults: UserDefaults = .standard) {
    let key = "maintenanceBuild." + id
    if [.busy,.quit,.restart].contains(result) {
      defaults.removeObject(forKey: key)
    } else if result == .failed && defaults.integer(forKey: "failedBuild." + id) != build {
      defaults.set(build, forKey: "failedBuild." + id)
      defaults.removeObject(forKey: key)
    } else {
      defaults.set(build, forKey: key)
      if result != .failed { defaults.removeObject(forKey: "failedBuild." + id) }
    }
  }

  static func pending(_ defaults: UserDefaults) -> [String] {
    (defaults.stringArray(forKey: "managedAdapters") ?? []).filter { id in
      clients.contains(where: { $0.0 == id }) &&
        defaults.integer(forKey: "maintenanceBuild." + id) < build
    }
  }

  static func run() {
    guard installed, build > 0, let identifier = Bundle.main.bundleIdentifier,
      !NSRunningApplication.runningApplications(withBundleIdentifier: identifier)
        .contains(where: { $0.processIdentifier != getpid() && !$0.isTerminated })
    else { return }
    let defaults = UserDefaults.standard
    let home = FileManager.default.homeDirectoryForCurrentUser
    for id in pending(defaults) {
      guard pending(defaults).contains(id) else { continue }
      let (result, versions) = perform(id, home: home, running: deepSeekRunning)
      if result == .updated, let stamp = versions?[id]?.baseline {
        var baseline = defaults.dictionary(forKey: "adapterBaseline") as? [String:String] ?? [:]
        baseline[id] = stamp
        defaults.set(baseline, forKey: "adapterBaseline")
      }
      record(result, id)
    }
  }
}

import SwiftUI

struct MaintenanceMenu: View {
  @ObservedObject var m: Workspace
  var body: some View {
    if !m.isolated && MaintenanceService.agent.status == .requiresApproval {
      Button(m.english ? "Allow background activity…" : "允许后台运行…") {
        SMAppService.openSystemSettingsLoginItems()
      }
    }
    #if canImport(Sparkle)
      if let updater = Updates.controller?.updater {
        Toggle(m.english ? "Update IdeaLoom automatically" : "自动更新 IdeaLoom", isOn: Binding(
          get: { updater.automaticallyChecksForUpdates && updater.automaticallyDownloadsUpdates },
          set: { value in
            updater.automaticallyChecksForUpdates = value
            updater.automaticallyDownloadsUpdates = value
          }))
      }
    #endif
    Section(m.english ? "Automatic plugin updates" : "自动维护插件") {
      if !clients.contains(where: { m.connection($0.0)?.saveMode == "automatic" }) {
        Text(m.english ? "No connections" : "暂无连接")
      }
      ForEach(clients.indices, id: \.self) { index in
        let (id, name, _, _) = clients[index]
        if let record = m.connection(id), record.saveMode == "automatic", record.status != "disconnected" {
          Toggle(name, isOn: Binding(get: { m.managed.contains(id) }, set: { m.setManaged(id, $0) }))
            .disabled(m.maintaining != nil || m.connecting != nil)
        }
      }
    }
    if !m.managed.isEmpty || clients.contains(where: { m.connection($0.0)?.saveMode == "automatic" }) {
      Menu(m.english ? "Disconnect" : "断开连接") {
        ForEach(clients.indices, id: \.self) { index in
          let (id, name, _, _) = clients[index]
          if let record = m.connection(id), record.saveMode == "automatic", record.status != "disconnected" {
            Button(name) { m.disconnect(id) }
          }
        }
      }.disabled(m.maintaining != nil || m.connecting != nil)
    }
  }
}
