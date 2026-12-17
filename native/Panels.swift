import SwiftUI

extension Workspace {
  static let translations: [String: String] = {
    guard let url = Bundle.main.url(forResource: "English", withExtension: "json"),
      let data = try? Data(contentsOf: url),
      var messages = try? JSONDecoder().decode([String: String].self, from: data)
    else { return [:] }
    let extras = [
      "设置…": "Settings…", "隐藏 IdeaLoom": "Hide IdeaLoom", "退出 IdeaLoom": "Quit IdeaLoom",
      "文件": "File", "编辑": "Edit",
      "关闭窗口": "Close Window", "撤销": "Undo", "剪切": "Cut", "复制": "Copy", "粘贴": "Paste",
      "全选": "Select All",
      "搜索": "Search", "打开 IdeaLoom": "Open IdeaLoom", "搜索主题    ⌥⌘K": "Search    ⌥⌘K",
      "客户端连接": "Connect Harness", "登录时启动": "Launch at login",
      "自动刷新": "Auto-refresh", "读取异常": "Read error", "刷新已暂停": "Refresh paused", "已连接": "Connected",
      "快速接入": "Connect",
      "主线": "Main path", "当前落点": "Endpoint", "已复制卡片内容": "Copied",

      "主题": "Topics", "已置顶": "Pinned", "双击重命名": "Double-click to rename",
      "连接你的 Harness": "Connect your Harness",
      "其他 Harness": "Other Harness", "已复制": "Copied", "通用设置": "General settings",
      "接入客户端": "Connect a Harness",
      "切换主题": "Show or hide topics", "展开详情": "Show details",
      "收起详情": "Hide details", "示例数据": "Sample",
      "用量与连接": "Usage and connections", "已暂停刷新": "Updates paused", "查看连接异常": "Check connection",
      "已消耗": "Usage",
      "暂无数据": "No data", "暂无回执": "No activity yet", "已验证": "Verified", "待验证": "Pending",
      "已复制卡片": "Card copied",
      "复制卡片": "Copy card", "左右拖动详情": "Drag to move details",
      "切换默认展开详情": "Toggle details by default", "主题修订记录": "Revision history", "用量": "Usage",
      "关闭搜索": "Close search", "搜索结果": "Results", "没有匹配内容": "No results", "主题操作": "Topic actions",
      "整理历史会话": "Organize a past chat", "复制整理指令": "Copy prompt", "已保存": "Saved",
      "连接中…": "Connecting…",
      "复制通用接入指令": "Copy setup prompt", "主题已更新，请重试。": "Topic changed. Try again.",
      "暂无记录": "No activity", "显示画布点阵": "Show dot grid", "恢复刷新": "Resume updates",
      "暂停刷新": "Pause updates", "已归档": "Archived",
      "按阅读结构自动排布": "Auto layout", "本机图谱": "Local graph", "重试": "Retry", "设置": "Settings",
      "按阅读结构自动排布？": "Arrange by reading order?", "确认自动排布": "Arrange", "定位到画布内容": "Fit to canvas",
      "客户端连接与最近回执": "Connections and activity", "查看各客户端整理用量": "Show usage by Harness",
    ]
    messages.merge(extras) { _, new in new }
    return messages
  }()
  func t(_ value: String) -> String { english ? Self.translations[value] ?? value : value }
  static let prompts: [String: String] = {
    guard let url = Bundle.main.url(forResource: "setup-prompts", withExtension: "json"),
      let data = try? Data(contentsOf: url),
      let prompts = try? JSONDecoder().decode([String: String].self, from: data)
    else { return [:] }
    return prompts
  }()
  func setupPrompt(_ id: String) -> String {
    let prompt = Self.prompts[(english ? "en" : "zh") + id] ?? ""
    return prompt.replacingOccurrences(of: Self.website, with: docsBase)
  }
}
struct CopyLink: View {
  @ObservedObject var m: Workspace
  let title: String
  let prompt: String
  var button = false
  @State private var hover = false
  @State private var copied = false
  var body: some View {
    Button {
      copied = m.put(prompt)
      if !copied { m.notice = m.english ? "Copy failed" : "复制失败" }
    } label: {
      Text(m.t(copied ? "已复制" : title)).underline(hover && !button)
        .font(.system(size: button ? 13 : 12, weight: button ? .semibold : .medium))
        .foregroundStyle(
          copied
            ? Color(nsColor: NSColor(rgb: 0x087346))
            : button ? ink : Color(nsColor: NSColor(rgb: 0x155bc6))
        )
        .padding(.horizontal, button ? 12 : 0).frame(height: button ? 34 : 20)
        .background(
          button ? Color(nsColor: NSColor(rgb: hover ? 0xdfe2e5 : 0xeaeced)) : .clear,
          in: RoundedRectangle(cornerRadius: 10)
        )
        .contentShape(Rectangle())
    }.buttonStyle(.plain).onHover { hover = $0 }.task(id: copied) {
      guard copied else { return }
      try? await Task.sleep(nanoseconds: 1_600_000_000)
      if !Task.isCancelled { copied = false }
    }
  }
}

struct BeamButton: View {
  let title: String
  let connected: Bool
  let action: () -> Void
  @Environment(\.accessibilityReduceMotion) var reduced
  @State private var hover = false
  @State private var spin = false
  var body: some View {
    let blue = Color(nsColor: NSColor(rgb: 0x1685ff))
    let light = Color(nsColor: NSColor(rgb: 0xa7e4ff))
    let green = Color(nsColor: NSColor(rgb: 0x24ba74))
    let stops: [Gradient.Stop] = [
      .init(color: .clear, location: 0), .init(color: .clear, location: 0.75),
      .init(color: (connected ? green : blue).opacity(0.25), location: 0.833),
      .init(color: connected ? green : blue, location: 0.931),
      .init(color: connected ? .mint : light, location: 0.983),
      .init(color: .white, location: 0.997), .init(color: .clear, location: 1),
    ]
    Button(action: action) {
      Text(title).font(.system(size: 14, weight: .semibold)).fixedSize()
        .foregroundStyle(Color(nsColor: NSColor(rgb: connected ? 0x087346 : 0x155bc6)))
        .padding(.horizontal, 20).frame(minWidth: 68, minHeight: 36)
        .background {
          GeometryReader { proxy in
            ZStack {
              Color(nsColor: NSColor(rgb: connected ? 0x9be6bf : 0xc8dcff))
              if reduced {
                LinearGradient(
                  colors: [connected ? green : blue, light, connected ? green : blue],
                  startPoint: .topLeading, endPoint: .bottomTrailing)
              } else {
                AngularGradient(stops: stops, center: .center).frame(width: 220, height: 220)
                  .rotationEffect(.degrees(spin ? 270 : -90))
                  .animation(.linear(duration: 2.8).repeatForever(autoreverses: false), value: spin)
                  .onAppear { spin = true }
              }
            }.frame(width: proxy.size.width, height: proxy.size.height).clipShape(Capsule())
              .overlay {
                Capsule().inset(by: 1.5).fill(
                  Color(nsColor: NSColor(rgb: connected ? 0xf1fff7 : hover ? 0xeff6ff : 0xffffff)))
              }
          }
        }
        .contentShape(Capsule())
    }.buttonStyle(.plain).onHover { hover = $0 }
      .shadow(color: (connected ? green : blue).opacity(hover ? 0.28 : 0.14), radius: hover ? 8 : 6)
  }
}
struct HostLine: View {
  @ObservedObject var m: Workspace
  let index: Int
  var body: some View {
    let (id, name, _, route) = clients[index]
    let state = m.hostButtonState(id)
    let ready = state == "connected" || state == "approved"
    HStack(spacing: 12) {
      Glyph(route, 32, brand: true)
      VStack(alignment: .leading, spacing: 2) {
        Text(name).font(.system(size: 15, weight: .semibold))
        if id == "codex", let hint = m.codexHint {
          Text(hint).font(.system(size: 12)).foregroundStyle(muted)
            .fixedSize(horizontal: false, vertical: true)
        }
        if state == "unknown" {
          CopyLink(m: m, title: "复制接入指令", prompt: m.setupPrompt(id)).accessibilityLabel(
            name + " " + m.t("复制接入指令"))
        }
      }
      Spacer()
      BeamButton(
        title: m.actionLabel(id) ?? m.connectionLabel(state),
        connected: ready && m.actionLabel(id) == nil
      ) {
        m.selectHost(id)
      }.disabled(
        m.connecting != nil || state == "checking"
      )
      .help(
        m.actionLabel(id)
          ?? (ready ? m.t("用量与连接") : (id == "codex" ? m.codexHint : nil) ?? m.t("连接") + " " + name))
    }.padding(.horizontal, 4).frame(minHeight: 72)
  }
}
extension Workspace {
  func connection(_ id: String) -> Record? {
    published.first { $0.scope == "harness" && $0.harness == id && $0.removed != true }
  }
}
struct Connections: View {
  @ObservedObject var m: Workspace
  var body: some View {
    VStack(spacing: 0) {
      PanelTitle(m: m, label: "连接你的 Harness").padding(.bottom, 16)
      ForEach(clients.indices, id: \.self) { i in HostLine(m: m, index: i) }
      HStack(spacing: 12) {
        Glyph("plug-connected", 32).foregroundStyle(muted)
        Text(m.t("其他 Harness")).font(.system(size: 15, weight: .semibold))
        Spacer()
        CopyLink(m: m, title: "复制通用接入指令", prompt: m.setupPrompt(""), button: true)
      }.padding(.horizontal, 4).frame(height: 64)
      if !m.notice.isEmpty {
        Text(m.notice).font(.callout).fixedSize(horizontal: false, vertical: true).padding(.top, 10)
      }
    }.padding(28).foregroundStyle(Color(nsColor: NSColor(rgb: 0x202a40)))
  }
}

struct SwitchLine: View {
  @ObservedObject var m: Workspace
  let icon: String, label: String
  @Binding var value: Bool
  var body: some View {
    Button {
      value.toggle()
    } label: {
      HStack(spacing: 8) {
        Glyph(icon).foregroundStyle(muted)
        Text(m.t(label))
        Spacer()
        Glyph(value ? "toggle-right" : "toggle-left", 24)
          .foregroundStyle(value ? Color(nsColor: NSColor(rgb: 0x26744b)) : muted).frame(
            width: 34, height: 34)
      }.contentShape(Rectangle())
    }.buttonStyle(.plain).accessibilityValue(value ? "On" : "Off")
  }
}
struct Settings: View {
  @State private var languages = false
  @ObservedObject var m: Workspace
  var body: some View {
    VStack(spacing: 18) {
      PanelTitle(m: m, label: "通用设置")
        .overlay(alignment: .trailing) {
          Menu(m.english ? "Advanced" : "高级") {
            MaintenanceMenu(m: m)
          }.menuStyle(.borderlessButton).fixedSize().padding(.trailing, 36)
        }
      SwitchLine(m: m, icon: "grid-dots", label: "显示画布点阵", value: $m.grid)
      SwitchLine(
        m: m, icon: "chevron-down", label: "默认展开详情",
        value: Binding(
          get: { m.autoExpand },
          set: {
            m.autoExpand = $0
            m.expanded = $0
          }))
      SwitchLine(m: m, icon: "archive", label: "隐藏归档", value: $m.hideArchived)
      SwitchLine(
        m: m, icon: "bolt", label: "自动生成灵感建议",
        value: Binding(get: { m.suggestions }, set: { m.loadSuggestionSetting($0) })
      )
      .disabled(m.suggestionVersion == nil || m.settingsBusy)
      .help(
        m.suggestionVersion == nil
          ? (m.english ? "Requires the local adapter and Node.js 24+" : "需要本机适配器和 Node.js 24+")
          : m.t("自动生成灵感建议"))
      HStack(spacing: 8) {
        Glyph("zoom-in").foregroundStyle(muted)
        Text(m.t("捏合缩放倍率"))
        Spacer()
        Slider(
          value: Binding(get: { m.pinch }, set: { m.pinch = ($0 / 25).rounded() * 25 }),
          in: 25...300
        ).frame(width: 130).tint(ink)
        Text(String(Int(m.pinch)) + "%").monospacedDigit().fontWeight(.semibold).frame(
          width: 50, alignment: .trailing)
      }.frame(height: 34)
      HStack(spacing: 8) {
        Glyph("language").foregroundStyle(muted)
        Text(m.t("界面语言"))
        Spacer()
        Button {
          languages.toggle()
        } label: {
          HStack {
            Text(m.english ? "English" : "中文")
            Spacer()
            Glyph("chevron-down", 16)
          }
          .padding(.horizontal, 10).frame(height: 34).background(
            Color.black.opacity(0.04), in: RoundedRectangle(cornerRadius: 9))
        }.buttonStyle(.plain).frame(width: 120).popover(isPresented: $languages, arrowEdge: .bottom)
        {
          VStack(alignment: .leading, spacing: 6) {
            ForEach([false, true], id: \.self) { en in
              Button {
                languages = false
                m.english = en
              } label: {
                HStack {
                  Text(en ? "English" : "中文")
                  Spacer()
                  if m.english == en { Glyph("circle-check", 16).foregroundStyle(violet) }
                }.frame(height: 30).contentShape(Rectangle())
              }.buttonStyle(.plain)
            }
          }.padding(10).frame(width: 132)
        }
      }
      SwitchLine(
        m: m, icon: "power", label: "登录时启动",
        value: Binding(get: { m.login }, set: { m.toggleLogin($0) })
      )
      .disabled(m.isolated)
      .help(m.t("登录时启动"))
      if !m.notice.isEmpty { Text(m.notice).font(.callout) }
    }.font(.system(size: 14, weight: .medium)).padding(22)
  }
}
struct PanelTitle: View {
  @ObservedObject var m: Workspace
  let label: String
  var body: some View {
    HStack {
      Text(m.t(label)).font(.system(size: label == "连接你的 Harness" ? 20 : 18, weight: .semibold))
      Spacer()
      Tool("x", m.t("关闭")) { m.panel = nil }.keyboardShortcut(.cancelAction)
    }
  }
}
struct Sheet: View {
  @ObservedObject var m: Workspace
  let panel: Panel
  var body: some View {
    switch panel {
    case .settings: Settings(m: m)
    case .connections: Connections(m: m)
    case .rename, .remove:
      if let r = m.editing { TopicDialog(m: m, record: r, rename: panel == .rename) }
    case .usage:
      VStack(alignment: .leading, spacing: 18) {
        PanelTitle(m: m, label: "用量与连接")
        if m.versionCheckFailed {
          Button(m.english ? "Retry checking plugin versions" : "重新检测插件版本") { m.refreshVersions() }
            .buttonStyle(.plain).foregroundStyle(violet)
        }
        ForEach(clients.indices, id: \.self) { i in
          let (id, name, _, route) = clients[i]
          let r = m.connection(id)
          HStack(spacing: 12) {
            Glyph(route, 28, brand: true)
            VStack(alignment: .leading, spacing: 5) {
              Text(name).font(.headline)
              Text(m.status(r)).foregroundStyle(muted)
              VersionLine(m: m, id: id)
              if id == "codex", let hint = m.codexHint { Text(hint).font(.caption) }
              if id == "deepseek-harness", let receipt = m.receipt {
                Text(receipt.report(m.published)).font(.caption)
              }
              if let time = r?.updatedAt,
                let date = try? Date(
                  time, strategy: .iso8601.time(includingFractionalSeconds: true))
              {
                Text(date.formatted()).font(.caption).foregroundStyle(muted)
              }
            }
            Spacer()
            if let usage = r?.tokenUsage { Text(usage.totalTokens.formatted() + " tokens") }
          }
        }
        if !m.readError.isEmpty { Text(m.readError).foregroundStyle(.orange) }
        HStack {
          Spacer()
          Button(m.t("快速接入")) { m.panel = .connections }
        }
      }.padding(22)
    }
  }
}
extension Workspace {
  func status(_ record: Record?) -> String {
    guard let r = record else { return t("暂无回执") }
    if r.harness == "codex" {
      let state = connectionState("codex")
      if ["approved", "review", "disabled", "inactive", "checking", "connecting", "unavailable"]
        .contains(state)
      {
        return connectionLabel(state)
      }
    }
    if needsVerification(r.harness) && r.status == "connected" { return t("待验证") }
    switch r.saveMode == "manual" ? "manual" : r.status ?? "" {
    case "connected": return t("已验证")
    case "configured": return t("待验证")
    case "captured": return english ? "Captured" : "已采集"
    case "capturing": return english ? "Capturing" : "正在采集"
    case "organize_failed", "error": return english ? "Failed" : "整理失败"
    case "disconnected": return english ? "Disconnected" : "已断开"
    case "manual": return english ? "Reconfigure" : "需要重新配置"
    default: return t("暂无回执")
    }
  }
}
