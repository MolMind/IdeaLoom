import SwiftUI

struct TopicLine: View {
  @ObservedObject var m: Workspace
  let item: Record?
  @State private var hover = false
  @State private var moreHover = false
  var body: some View {
    let id = item?.id ?? ""
    let title = item?.title ?? m.t("图谱概览")
    let pinned = item?.pinned == true
    let tip = title + (pinned ? " · " + m.t("已置顶") : "") + (item == nil ? "" : "\n" + m.t("双击重命名"))
    HStack(spacing: 2) {
      Button {
        if id != m.current { m.open(id, keepTopics: true) }
      } label: {
        HStack(spacing: 9) {
          Glyph(item == nil ? "grid-dots" : "layers-intersect", 18).foregroundStyle(muted)
          Text(title).lineLimit(1).truncationMode(.tail)
          Spacer(minLength: 0)
        }.frame(height: 36).padding(.horizontal, 8).contentShape(Rectangle())
      }.help(tip).simultaneousGesture(
        TapGesture(count: 2).onEnded {
          if let item { m.prompt(.rename, item) }
        })
      if let item {
        GeometryReader { proxy in
          Button {
            m.menu = TopicTarget(record: item, rect: proxy.frame(in: .named("canvas")))
          } label: {
            Glyph("dots", 18).frame(width: 30, height: 30)
              .background(
                moreHover || m.menu?.record.id == id ? Color.white.opacity(0.8) : Color.clear,
                in: RoundedRectangle(cornerRadius: 8)
              ).contentShape(Rectangle())
          }.onHover { moreHover = $0 }.help(m.t("主题操作")).accessibilityLabel(
            title + " · " + m.t("主题操作"))
        }.frame(width: 30, height: 30).padding(.trailing, 2)
      }
    }.buttonStyle(.plain).padding(2)
      .background(
        Color(nsColor: NSColor(rgb: id == m.current ? 0xdfe2e5 : 0xe9ebee)).opacity(
          id == m.current || hover ? 1 : 0), in: RoundedRectangle(cornerRadius: 12)
      )
      .overlay(alignment: .leading) {
        if pinned {
          Capsule().fill(Color(nsColor: NSColor(rgb: 0x3478f6))).frame(width: 3, height: 22)
            .padding(.leading, 2)
        }
      }
      .onHover { hover = $0 }
  }
}

struct Topics: View {
  @ObservedObject var m: Workspace
  @State private var archive = false
  var body: some View {
    let archived = m.archivedRows
    VStack(alignment: .leading, spacing: 14) {
      Text(m.t("主题")).font(.system(size: 14, weight: .semibold)).padding(.leading, 8)
      ScrollView {
        LazyVStack(spacing: 5) {
          TopicLine(m: m, item: nil)
          ForEach(m.topicRows) { r in TopicLine(m: m, item: r) }
        }
      }
      if !archived.isEmpty {
        VStack(spacing: 4) {
          Button {
            archive.toggle()
          } label: {
            HStack(spacing: 8) {
              Glyph("archive", 16)
              Text(m.t("已归档"))
              Text("\(archived.count)").monospacedDigit()
              Spacer()
              Glyph(archive ? "chevron-up" : "chevron-down", 16)
            }.frame(height: 36).padding(.horizontal, 10).contentShape(Rectangle())
          }.buttonStyle(.plain).foregroundStyle(muted).help(m.t("已归档"))
          if archive {
            ScrollView {
              LazyVStack(spacing: 5) { ForEach(archived) { r in TopicLine(m: m, item: r) } }
            }.frame(maxHeight: min(200, CGFloat(archived.count) * 45))
          }
        }
      }
    }.padding(.horizontal, 10).padding(.vertical, 14).floating(18)
      .onAppear { archive = archived.contains { $0.id == m.current } }
      .onChange(of: archived.map(\.id)) { ids in
        if ids.contains(m.current) { archive = true } else if ids.isEmpty { archive = false }
      }
  }
}
struct TopicPopup: View {
  @ObservedObject var m: Workspace
  let target: TopicTarget
  let area: CGSize
  @State private var highlight: Int?
  var body: some View {
    let r = target.record
    let actions: [TopicAction] =
      [.rename]
      + (r.archived == true ? [.unarchive] : [r.pinned == true ? .unpin : .pin, .archive]) + [
        .remove
      ]
    let height = CGFloat(actions.count * 39 + 9)
    let top = min(area.height - height - 8, target.rect.maxY + 6)
    ZStack(alignment: .topLeading) {
      Color.black.opacity(0.001).contentShape(Rectangle()).onTapGesture { m.menu = nil }
      VStack(spacing: 3) {
        ForEach(actions.indices, id: \.self) { i in
          let action = actions[i]
          let label = m.t(action.label)
          Button {
            apply(action)
          } label: {
            HStack(spacing: 9) {
              Glyph(action.icon, 17).foregroundStyle(action == .remove ? Color.red : muted)
              Text(label)
              Spacer()
            }.padding(.horizontal, 10).frame(height: 36).contentShape(Rectangle())
              .foregroundStyle(action == .remove ? Color(nsColor: NSColor(rgb: 0xa23d46)) : ink)
              .background(
                highlight == i ? Color.black.opacity(0.065) : .clear,
                in: RoundedRectangle(cornerRadius: 8))
          }.buttonStyle(.plain).help(label).onHover { on in
            if on { highlight = i } else if highlight == i { highlight = nil }
          }
        }
      }.padding(6).frame(width: 172).floating(13)
        .background {
          Group {
            Button("") { highlight = ((highlight ?? -1) + 1) % actions.count }.keyboardShortcut(
              .downArrow, modifiers: [])
            Button("") { highlight = ((highlight ?? 0) + actions.count - 1) % actions.count }
              .keyboardShortcut(.upArrow, modifiers: [])
            Button("") { apply(actions[highlight ?? 0]) }.keyboardShortcut(.defaultAction)
            Button("") { m.menu = nil }.keyboardShortcut(.cancelAction)
          }.opacity(0).accessibilityHidden(true)
        }
        .offset(x: max(8, target.rect.maxX - 172), y: top)
    }
  }
  func apply(_ action: TopicAction) {
    if action == .rename || action == .remove {
      m.prompt(action, target.record)
    } else {
      m.change(action, target.record)
    }
  }
}
extension TopicAction {
  var icon: String {
    switch self {
    case .rename: return "pencil"
    case .archive, .unarchive: return "archive"
    case .pin, .unpin: return "pin"
    case .remove: return "trash"
    }
  }
  var label: String {
    switch self {
    case .rename: return "重命名"
    case .pin: return "置顶"
    case .unpin: return "取消置顶"
    case .archive: return "归档"
    case .unarchive: return "取消归档"
    case .remove: return "移除"
    }
  }
}
struct TopicDialog: View {
  @ObservedObject var m: Workspace
  let record: Record
  let rename: Bool
  @State var title = ""
  @FocusState private var focus: Bool
  var body: some View {
    VStack(alignment: .leading, spacing: 18) {
      Text(m.t(rename ? "重命名主题" : "移除主题？")).font(.system(size: 18, weight: .semibold))
      if rename {
        TextField(m.t("主题名称"), text: $title).textFieldStyle(.roundedBorder).focused($focus).onSubmit
        { save() }
      } else {
        Text(
          m.english
            ? "Remove “\(record.title)” and its cards? Your Harness stays connected."
            : "移除「\(record.title)」及其卡片？此操作不影响 Harness 连接。"
        ).fixedSize(horizontal: false, vertical: true)
      }
      if !m.notice.isEmpty { Text(m.notice).foregroundStyle(.red) }
      HStack {
        Spacer()
        Button(m.t("取消")) { m.panel = nil }.keyboardShortcut(.cancelAction)
        Button(m.t(rename ? "保存" : "移除")) { save() }.buttonStyle(.borderedProminent).tint(
          rename ? ink : .red
        )
        .disabled(rename && title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
      }
    }.padding(22).frame(width: 430).disabled(m.updating).onAppear {
      title = record.title
      focus = rename
    }
  }
  func save() { m.change(rename ? .rename : .remove, record, title: title) }
}
