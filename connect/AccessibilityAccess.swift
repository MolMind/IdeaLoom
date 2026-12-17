import AppKit
import ApplicationServices

// TCC Accessibility cannot be toggled by the app. GitHub-proven pattern
// (Lockpaw, Rectangler, Blitztext, FineTune, Pelmet):
// 1) AXIsProcessTrustedWithOptions(prompt) to register the app in the list
// 2) open x-apple.systempreferences …?Privacy_Accessibility
// 3) poll until the user enables the toggle
@MainActor enum AccessibilityAccess {
  static var isTrusted: Bool { AXIsProcessTrusted() }

  @discardableResult
  static func prompt() -> Bool {
    let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
    return AXIsProcessTrustedWithOptions(options)
  }

  static func openSettings() {
    let candidates = [
      "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
      "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_Accessibility",
    ]
    for value in candidates {
      if let url = URL(string: value), NSWorkspace.shared.open(url) { return }
    }
    NSWorkspace.shared.open(URL(fileURLWithPath: "/System/Applications/System Settings.app"))
  }

  /// Registers Connect in the Accessibility list, jumps to the settings pane,
  /// and waits until the user turns the toggle on (or cancels via timeout).
  static func requestAndWait(timeoutSeconds: Double = 180,
                             onWaiting: ((String) -> Void)? = nil) async -> Bool {
    if isTrusted { return true }
    _ = prompt()
    openSettings()
    onWaiting?("已打开系统设置的辅助功能页。请打开 IdeaLoom Connect 开关，然后返回。")
    let deadline = ProcessInfo.processInfo.systemUptime + timeoutSeconds
    var ticks = 0
    while ProcessInfo.processInfo.systemUptime < deadline {
      if isTrusted { return true }
      ticks += 1
      if ticks % 6 == 0 {
        onWaiting?("仍在等待辅助功能授权。打开 IdeaLoom Connect 开关后会自动继续。")
      }
      try? await Task.sleep(nanoseconds: 500_000_000)
    }
    return isTrusted
  }
}
