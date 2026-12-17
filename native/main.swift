import Carbon
import Combine
import SwiftUI

final class Desktop: NSObject, NSApplicationDelegate, NSMenuDelegate {
  let test = CommandLine.arguments.contains("--self-test")
  var window: NSWindow!
  var model: Workspace!
  var tray: NSStatusItem?
  var languageObserver: AnyCancellable?
  var hotKey: EventHotKeyRef?
  var pauseItem: NSMenuItem?
  var summary: NSMenuItem?
  var docsStatus: DocumentationStatus?
  private var pendingHost: String?

  func application(_ application: NSApplication, open urls: [URL]) {
    guard let host = urls.compactMap(Workspace.requestedHost).first else { return }
    pendingHost = host
    if window != nil && model.loaded { deliverConnection() }
  }

  private func deliverConnection() {
    guard let host = pendingHost else { return }
    pendingHost = nil
    show()
    guard model.connecting == nil else { return }
    model.panel = .connections
    DispatchQueue.main.async { [weak self] in self?.model.selectHost(host) }
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    let fm = FileManager.default
    let root =
      test
      ? fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
      : fm.homeDirectoryForCurrentUser
    do { model = try Workspace(home: root, isolated: test) } catch {
      if test { fatalError(error.localizedDescription) }
      NSAlert(error: error).runModal()
      NSApp.terminate(nil)
      return
    }
    let frame = NSRect(x: 0, y: 0, width: 1260, height: 800)
    window = NSWindow(
      contentRect: frame,
      styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
      backing: .buffered, defer: false)
    window.title = "IdeaLoom"
    window.titleVisibility = .hidden
    window.titlebarAppearsTransparent = true
    window.titlebarSeparatorStyle = .none
    window.appearance = NSAppearance(named: .aqua)
    window.isReleasedWhenClosed = false
    // The self-test sends window events directly. Real trackpad input must
    // stay with the user's own windows during camera and drag assertions.
    if test { window.ignoresMouseEvents = true }
    let shell = NSView()
    let host = NSHostingView(rootView: MainView(m: model).ignoresSafeArea())
    let chrome = TitleChromeView()
    host.translatesAutoresizingMaskIntoConstraints = false
    chrome.translatesAutoresizingMaskIntoConstraints = false
    shell.addSubview(host)
    shell.addSubview(chrome)
    NSLayoutConstraint.activate([
      host.leadingAnchor.constraint(equalTo: shell.leadingAnchor),
      host.trailingAnchor.constraint(equalTo: shell.trailingAnchor),
      host.topAnchor.constraint(equalTo: shell.topAnchor),
      host.bottomAnchor.constraint(equalTo: shell.bottomAnchor),
      chrome.leadingAnchor.constraint(equalTo: shell.leadingAnchor, constant: 78),
      chrome.trailingAnchor.constraint(equalTo: shell.trailingAnchor),
      chrome.topAnchor.constraint(equalTo: shell.topAnchor),
      chrome.heightAnchor.constraint(equalToConstant: 28),
    ])
    window.contentView = shell
    window.minSize = NSSize(width: 900, height: 580)
    window.setContentSize(frame.size)
    window.center()
    #if canImport(Sparkle)
      if !test { Updates.start() }
    #endif
    menus()
    languageObserver = model.$english.removeDuplicates().dropFirst().receive(on: DispatchQueue.main)
      .sink { [weak self] _ in self?.menus() }
    show()
    if test {
      Timer.scheduledTimer(withTimeInterval: 1.2, repeats: false) { [self] _ in
        var code: Int32 = 0
        do { try verify(model, window, root) } catch {
          fputs("FAIL \(error)\n", stderr)
          code = 1
        }
        do { try fm.removeItem(at: root) } catch { code = 1 }
        exit(code)
      }
    } else {
      shortcut()
      docsStatus = try? DocumentationStatus { [weak self] in self?.model.desktopStatus() ?? Data() }
      model.onInitialRead = { [weak self] in self?.deliverConnection() }
    }
  }
  func shortcut() {
    var event = EventTypeSpec(
      eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
    let installed = InstallEventHandler(
      GetApplicationEventTarget(),
      { _, _, _ in
        DispatchQueue.main.async { (NSApp.delegate as? Desktop)?.search() }
        return noErr
      }, 1, &event, nil, nil)
    let key = EventHotKeyID(signature: 0x494C_4F4D, id: 1)
    if installed != noErr
      || RegisterEventHotKey(
        UInt32(kVK_ANSI_K), UInt32(cmdKey | optionKey), key, GetApplicationEventTarget(), 0, &hotKey
      ) != noErr
    {
      model.notice = "全局快捷键不可用，请在窗口内使用 ⌘K"
    }
  }
  func applicationDidBecomeActive(_ notification: Notification) {
    model?.checkCodex(force: true)
    if model?.panel == .connections || model?.panel == .usage { model?.refreshVersions() }
  }
  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
    show()
    return true
  }
  @objc func show() {
    NSApp.activate(ignoringOtherApps: true)
    window.makeKeyAndOrderFront(nil)
  }
  @objc func search() {
    show()
    model.focus += 1
  }
  @objc func connections() {
    show()
    if model.panel == nil { model.panel = .connections }
  }
  @objc func settings() {
    show()
    if model.panel == nil { model.panel = .settings }
  }
  @objc func pause() { model.togglePause() }
  func menuWillOpen(_ menu: NSMenu) {
    pauseItem?.title = model.t(model.paused ? "恢复刷新" : "暂停刷新")
    summary?.title =
      (model.english ? "\(model.records.count) topics · " : "\(model.records.count) 个主题 · ")
      + model.t(model.paused ? "刷新已暂停" : model.readError.isEmpty ? "自动刷新" : "读取异常")
  }
  func menus() {
    let bar = NSMenu()
    func section(_ title: String) -> NSMenu {
      let menu = NSMenu(title: title)
      bar.addItem(withTitle: title, action: nil, keyEquivalent: "").submenu = menu
      return menu
    }
    let app = section("IdeaLoom")
    let quit = #selector(NSApplication.terminate(_:))
    #if canImport(Sparkle)
      if let controller = Updates.controller {
        let item = app.addItem(withTitle: model.english ? "Check for Updates…" : "检查更新…",
          action: #selector(controller.checkForUpdates(_:)), keyEquivalent: "")
        item.target = controller
      }
    #endif
    app.addItem(withTitle: model.t("设置…"), action: #selector(settings), keyEquivalent: ",")
    app.addItem(
      withTitle: model.t("隐藏 IdeaLoom"), action: #selector(NSApplication.hide(_:)),
      keyEquivalent: "h")
    app.addItem(withTitle: model.t("退出 IdeaLoom"), action: quit, keyEquivalent: "q")
    let file = section(model.t("文件"))
    file.addItem(
      withTitle: model.t("关闭窗口"), action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
    let edit = section(model.t("编辑"))
    for (title, key, action) in [
      ("撤销", "z", "undo:"), ("剪切", "x", "cut:"), ("复制", "c", "copy:"), ("粘贴", "v", "paste:"),
      ("全选", "a", "selectAll:"),
    ] {
      edit.addItem(withTitle: model.t(title), action: Selector(action), keyEquivalent: key)
    }
    edit.addItem(withTitle: model.t("搜索"), action: #selector(search), keyEquivalent: "k")
    NSApp.mainMenu = bar
    guard !test else { return }
    if tray == nil { tray = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength) }
    let mark = Glyph.image("idealoom")
    mark.size = NSSize(width: 18, height: 18)
    tray?.button?.image = mark
    tray?.button?.toolTip = "IdeaLoom"
    let menu = NSMenu()
    menu.delegate = self
    summary = menu.addItem(withTitle: "IdeaLoom", action: nil, keyEquivalent: "")
    menu.addItem(withTitle: model.t("打开 IdeaLoom"), action: #selector(show), keyEquivalent: "")
    menu.addItem(withTitle: model.t("搜索主题    ⌥⌘K"), action: #selector(search), keyEquivalent: "")
    menu.addItem(withTitle: model.t("客户端连接"), action: #selector(connections), keyEquivalent: "")
    pauseItem = menu.addItem(
      withTitle: model.t("暂停刷新"), action: #selector(pause), keyEquivalent: "")
    menu.addItem(withTitle: model.t("退出 IdeaLoom"), action: quit, keyEquivalent: "q")
    tray?.menu = menu
  }
}

if CommandLine.arguments.contains("--maintenance-agent") {
  MaintenanceService.run()
  exit(0)
}

let application = NSApplication.shared
let desktop = Desktop()
application.delegate = desktop
application.setActivationPolicy(.regular)
application.run()
