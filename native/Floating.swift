import SwiftUI

struct Glyph: View {
  let name: String, size: CGFloat, brand: Bool
  init(_ name: String, _ size: CGFloat = 20, brand: Bool = false) {
    self.name = name
    self.size = size
    self.brand = brand
  }
  static let sources: [String: NSImage] = {
    let urls = Bundle.main.urls(forResourcesWithExtension: "png", subdirectory: "Icons") ?? []
    var images = [String: NSImage]()
    for url in urls {
      images[url.deletingPathExtension().lastPathComponent] = NSImage(contentsOf: url)
    }
    return images
  }()
  static func image(_ name: String) -> NSImage {
    sources[name] ?? NSImage(size: NSSize(width: 20, height: 20))
  }
  var body: some View {
    Image(nsImage: Self.image(name)).resizable().renderingMode(brand ? .original : .template)
      .interpolation(.high).scaledToFit().frame(width: size, height: size).accessibilityHidden(true)
  }
}
extension View {
  func floating(_ radius: CGFloat = 15) -> some View {
    let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
    return background {
      shape.fill(.ultraThinMaterial)
        .overlay(
          shape.fill(
            LinearGradient(
              colors: [.white.opacity(0.96), Color(nsColor: NSColor(rgb: 0xf5f6f8)).opacity(0.78)],
              startPoint: .topLeading, endPoint: .bottomTrailing))
        )
        .overlay(shape.strokeBorder(.white, lineWidth: 1))
        .overlay(shape.stroke(ink.opacity(0.10), lineWidth: 1))
        .shadow(color: ink.opacity(0.085), radius: 8, y: 4)
    }
  }
}
struct FloatingButton: View {
  let name: String, help: String, action: () -> Void
  @State private var hover = false
  init(_ name: String, _ help: String, _ action: @escaping () -> Void) {
    self.name = name
    self.help = help
    self.action = action
  }
  var body: some View {
    Button(action: action) {
      Glyph(name).frame(width: 44, height: 44).background(
        hover ? Color.white : .clear, in: RoundedRectangle(cornerRadius: 15)
      )
      .contentShape(Rectangle())
    }.buttonStyle(.plain).floating().help(help).accessibilityLabel(help).onHover { hover = $0 }
  }
}
struct FindPanel: View {
  @ObservedObject var m: Workspace
  @FocusState var focused: Bool
  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      HStack {
        Glyph("search")
        TextField(m.t("搜索主题和卡片"), text: $m.query).font(.title3).textFieldStyle(.plain).focused(
          $focused
        )
        .onSubmit { if let hit = m.hits.first { m.open(hit.topic, node: hit.node) } }
        Tool("x", m.t("关闭搜索")) { m.showSearch = false }.keyboardShortcut(.cancelAction)
      }
      if !m.query.isEmpty {
        let hits = m.hits

        Text(hits.isEmpty ? m.t("没有匹配内容") : m.t("搜索结果") + " · \(hits.count)").foregroundStyle(muted)
        if !hits.isEmpty {
          ScrollView {
            LazyVStack(alignment: .leading, spacing: 6) {
              ForEach(hits) { hit in
                Button {
                  m.open(hit.topic, node: hit.node)
                } label: {
                  HStack(spacing: 12) {
                    Glyph(hit.node == nil ? "grid-dots" : "layers-intersect", 18)
                    VStack(alignment: .leading, spacing: 5) {
                      marked(hit.title, m.query).bold().lineLimit(1)
                      marked(hit.detail, m.query).foregroundStyle(muted).lineLimit(2)
                    }
                    Spacer()
                  }.padding(9).contentShape(Rectangle())
                }.buttonStyle(.plain)

              }
            }
          }.frame(height: min(320, CGFloat(hits.count) * 82))
        }
      }
    }.padding(20).frame(width: 530).floating(18).onAppear { focused = true }
  }
}
struct Header: View {
  @ObservedObject var m: Workspace
  let area: CGSize
  @GestureState private var move = CGFloat.zero
  var body: some View {
    let width = min(440, area.width - 2 * 274)
    let left = m.showTopics ? 0 : max(0, (area.width - width) / 2 - 274)
    let right = max(0, (area.width - width) / 2 - 134)
    let baseline = min(right, max(-left, m.inspectorOffset))
    let position = min(right, max(-left, baseline + move))
    VStack(spacing: 9) {
      HStack(spacing: 8) {
        HStack(spacing: 6) {
          Glyph(m.card == nil ? "grid-dots" : "layers-intersect")
            .foregroundStyle(muted).frame(width: 30, height: 42).contentShape(Rectangle())
            .gesture(
              DragGesture(coordinateSpace: .global).updating($move) { value, state, _ in
                state = value.translation.width
              }
              .onEnded { value in
                m.inspectorOffset = min(right, max(-left, baseline + value.translation.width))
              }
            )
            .help(m.t("左右拖动详情"))
          Button {
            m.expanded.toggle()
          } label: {
            HStack(spacing: 14) {
              Text(m.card?.title ?? m.graph.title).font(.system(size: 14, weight: .semibold))
                .lineLimit(1)
              Glyph(m.expanded ? "chevron-up" : "chevron-down", 18)
            }.frame(height: 44).contentShape(Rectangle())
          }.buttonStyle(.plain).help(m.t(m.expanded ? "收起详情" : "展开详情"))
        }.padding(.leading, 8).padding(.trailing, 13).floating()
        FloatingButton(m.autoExpand ? "toggle-right" : "toggle-left", m.t("切换默认展开详情")) {
          m.autoExpand.toggle()
          m.expanded = m.autoExpand
        }.foregroundStyle(m.autoExpand ? violet : ink)
      }
      if m.expanded {
        if let card = m.card {
          Inspector(m: m, card: card, maxHeight: min(420, area.height - 188))
        } else {
          VStack(alignment: .leading, spacing: 12) {
            HStack {
              Text(
                m.current == "sample"
                  ? m.t("示例数据") : m.record.map { clientName($0.harness) } ?? m.t("图谱概览")
              ).font(.headline)
              Spacer()
              Tool("x", m.t("收起详情")) { m.expanded = false }
            }
            if !m.graph.summary.isEmpty {
              Text(m.graph.summary).lineSpacing(4).lineLimit(6).textSelection(.enabled)
            }
            Text(
              m.english
                ? "\(m.graph.nodes.count) cards · \(m.graph.relations.count) links"
                : "\(m.graph.nodes.count) 张卡片  ·  \(m.graph.relations.count) 条关联"
            ).foregroundStyle(
              muted)
          }.padding(18).floating()
        }
      }
    }.frame(width: width).offset(x: position)
      .onChange(of: m.selected) { _ in m.expanded = m.autoExpand }
      .onChange(of: m.current) { _ in m.expanded = m.autoExpand }
  }
}
struct ConnectionsBadge: View {
  @ObservedObject var m: Workspace
  var body: some View {
    let records = m.published.filter {
      $0.scope == "harness" && $0.removed != true && $0.status != "disconnected"
    }
    let states = records.map { m.connectionState($0.harness) }
    let ready = states.filter { $0 == "connected" || $0 == "approved" }.count
    let usage = records.compactMap { $0.tokenUsage?.totalTokens }
    let problem =
      !m.readError.isEmpty || m.receipt?.stage == "failed"
      || states.contains {
        ["error", "organize_failed", "disabled", "inactive", "unavailable"].contains($0)
      }
    let status =
      m.paused
      ? m.t("已暂停刷新")
      : problem
        ? m.t("查看连接异常")
        : records.isEmpty
          ? m.t("连接你的 Harness")
          : m.t("已连接") + " \(ready)"
            + (ready == records.count
              ? "" : " · " + (m.english ? "Pending" : "待处理") + " \(records.count-ready)")
    HStack(spacing: 10) {
      Button {
        m.panel = .connections
      } label: {
        HStack {
          Glyph("plug-connected", 18).foregroundStyle(muted)
          Spacer()
          Text(status).font(.system(size: 13, weight: .semibold))
          Spacer()
          Circle().fill(
            problem
              ? Color.red
              : m.paused || ready < records.count
                ? Color.orange : ready > 0 ? Color.green : Color.gray
          ).frame(width: 7, height: 7)
        }.padding(.horizontal, 12).frame(width: 244, height: 40).contentShape(Rectangle())
      }.buttonStyle(.plain).floating(13).help(m.readError.isEmpty ? m.t("客户端连接与最近回执") : m.readError)
      Button {
        m.panel = .usage
      } label: {
        Text(
          m.t("已消耗") + " "
            + (usage.isEmpty ? m.t("暂无数据") : usage.reduce(0, +).formatted() + " tokens")
        )
        .font(.system(size: 12, weight: .semibold)).foregroundStyle(muted).padding(
          .horizontal, 12
        ).frame(height: 36)
      }.buttonStyle(.plain).floating(12).help(m.t("查看各客户端整理用量"))
    }
  }
}
struct MainView: View {
  @ObservedObject var m: Workspace
  @State private var reset = false
  @State private var resizing = false
  @GestureState private var stretch: CGFloat = 0
  var body: some View {
    GeometryReader { geo in
      let maxWidth = min(640, geo.size.width - 48)
      let w = min(maxWidth, max(244, m.topicWidth + stretch))
      ZStack {
        Board(model: m).frame(width: geo.size.width, height: geo.size.height)
        if m.graph.nodes.isEmpty {
          VStack(spacing: 14) {
            Glyph("grid-dots", 32)
            Button(m.t("连接你的 Harness")) { m.panel = .connections }
          }.padding(26).floating()
        }
        VStack {
          HStack(spacing: 10) {
            FloatingButton(
              m.showTopics ? "layout-sidebar-left-collapse" : "layout-sidebar-left-expand",
              m.t("主题")
            ) { m.showTopics.toggle() }
            Button {
              m.focus += 1
            } label: {
              HStack {
                Glyph("search", 18)
                Text(m.t("搜索主题和卡片")).lineLimit(1).minimumScaleFactor(0.8).font(
                  .system(size: 13, weight: .semibold))
                Spacer()
              }.foregroundStyle(muted).padding(.horizontal, 13).frame(width: 190, height: 44)
                .contentShape(Rectangle())
            }.buttonStyle(.plain).floating().help(m.t("搜索主题和卡片") + " ⌘K")
            Spacer()
            FloatingButton("file-text", m.t("文档")) { m.openDocumentation() }
            FloatingButton("settings", m.t("设置")) { m.panel = .settings }
          }
          Spacer()
          HStack {
            ConnectionsBadge(m: m)
            Spacer()
            HStack(spacing: 2) {
              Tool("minus", m.t("缩小")) { m.zoom(1 / 1.2) }
              HStack(spacing: 2) {
                Text("\(Int((m.scale*100).rounded()))").font(.system(size: 14, weight: .bold))
                  .monospacedDigit()
                Glyph("percentage", 16)
              }.frame(minWidth: 58)
              Tool("plus", m.t("放大")) { m.zoom(1.2) }
              Tool("scan-position", m.t("定位到画布内容")) { m.zoom(0) }
              Tool("schema", m.t("按阅读结构自动排布")) { reset = true }
            }.padding(5).floating()
          }
        }.padding(.horizontal, 24).padding(.top, 38).padding(.bottom, 24)
        Header(m: m, area: geo.size).padding(.top, 38).frame(maxHeight: .infinity, alignment: .top)
        if m.showTopics {
          Topics(m: m).frame(width: w, height: geo.size.height - 178)
            .overlay(alignment: .trailing) {
              Capsule().fill(Color.gray.opacity(resizing || stretch != 0 ? 0.5 : 0.0))
                .frame(width: 4, height: 46).frame(width: 10).frame(maxHeight: .infinity)
                .contentShape(Rectangle())
                .onHover { hovering in
                  resizing = hovering
                  if hovering { NSCursor.resizeLeftRight.set() } else { NSCursor.arrow.set() }
                }.help(m.english ? "Drag to resize. Double-click to reset." : "拖动调整宽度，双击恢复默认宽度")
                .onTapGesture(count: 2) { m.topicWidth = 244 }
                .gesture(
                  DragGesture(coordinateSpace: .global).updating($stretch) { value, state, _ in
                    state = value.translation.width
                  }
                  .onEnded { value in
                    m.topicWidth = min(maxWidth, max(244, m.topicWidth + value.translation.width))
                  })
            }
            .padding(.leading, 24).padding(.top, 92).frame(
              maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
        if let target = m.menu, m.showTopics {
          TopicPopup(m: m, target: target, area: geo.size)
        }
        if !m.notice.isEmpty && m.panel == nil {
          Banner(m: m).padding(.bottom, 86).frame(maxHeight: .infinity, alignment: .bottom)
        }
        if let panel = m.panel {
          let host = panel == .connections
          let width: CGFloat = host ? 500 : panel == .rename || panel == .remove ? 430 : 490
          Color(nsColor: NSColor(rgb: host ? 0x14243c : 0x22262f)).opacity(host ? 0.32 : 0.36)
            .contentShape(Rectangle()).onTapGesture {
              if !m.updating { m.panel = nil }
            }
          ViewThatFits(in: .vertical) {
            Sheet(m: m, panel: panel).fixedSize(horizontal: false, vertical: true)
            ScrollView { Sheet(m: m, panel: panel) }
          }.id(panel).frame(width: width)
            .background(.white, in: RoundedRectangle(cornerRadius: host ? 20 : 17))
            .clipShape(RoundedRectangle(cornerRadius: host ? 20 : 17))
            .overlay {
              if host {
                RoundedRectangle(cornerRadius: 20).strokeBorder(
                  Color(nsColor: NSColor(rgb: 0xc6ddff)), lineWidth: 2
                ).allowsHitTesting(false)
              }
            }
            .shadow(color: Color.black.opacity(0.18), radius: 28, y: 14)
            .shadow(color: host ? Color.blue.opacity(0.2) : Color.clear, radius: 16)
            .padding(.top, 38).padding(.bottom, 18)
        } else if m.showSearch {
          ink.opacity(0.12).contentShape(Rectangle()).onTapGesture { m.showSearch = false }
          FindPanel(m: m).padding(.top, 98).frame(maxHeight: .infinity, alignment: .top)
        }
      }.frame(width: geo.size.width, height: geo.size.height).coordinateSpace(name: "canvas")
    }.foregroundStyle(ink).tint(violet).preferredColorScheme(.light)
      .onChange(of: m.showTopics) { _ in m.menu = nil }
      .onChange(of: m.focus) { _ in
        if m.panel == nil {
          m.menu = nil
          m.showSearch = true
        }
      }
      .onChange(of: m.showSearch) { value in if !value { m.query = "" } }
      .onChange(of: m.panel) { panel in
        m.menu = nil
        if panel == nil {
          m.editing = nil
        } else {
          m.showSearch = false
          m.notice = ""
          if panel == .settings { m.loadSuggestionSetting() }
          if panel == .connections || panel == .usage {
            m.checkCodex(force: true)
            m.refreshVersions()
          }
        }
      }
      .onExitCommand {
        if m.menu != nil {
          m.menu = nil
        } else if m.panel != nil {
          if !m.updating { m.panel = nil }
        } else if m.showSearch {
          m.showSearch = false
        } else if m.expanded {
          m.expanded = false
        } else if m.showTopics {
          m.showTopics = false
        } else {
          m.selected = nil
        }
      }
      .alert(m.t("按阅读结构自动排布？"), isPresented: $reset) {
        Button(m.t("取消"), role: .cancel) {}
        Button(m.t("确认自动排布")) {
          if m.store([:]) { m.reloadLayout() }
        }
      } message: {
        Text(
          m.english
            ? "Reset manual positions on this canvas? Cards, links and sources are preserved."
            : "将清除当前画布手动调整的位置，保留卡片、关联与引文。")
      }
  }
}
