import SwiftUI

/// Transparent title-bar strip: drag the window, double-click to zoom / restore.
final class TitleChromeView: NSView {
  override var isOpaque: Bool { false }
  override func hitTest(_ point: NSPoint) -> NSView? {
    // hitTest receives a point in the superview's coordinate system.
    frame.contains(point) ? self : nil
  }
  override func mouseDown(with event: NSEvent) {
    guard let window else { return }
    if event.clickCount >= 2 {
      window.zoom(nil)
    } else {
      window.performDrag(with: event)
    }
  }
}

struct Tool: View {
  let symbol: String, help: String
  let action: () -> Void
  @State private var hover = false
  init(_ symbol: String, _ help: String, _ action: @escaping () -> Void) {
    self.symbol = symbol
    self.help = help
    self.action = action
  }
  var body: some View {
    Button(action: action) {
      Glyph(symbol).frame(
        width: 34, height: 34
      )
      .background(hover ? violet.opacity(0.11) : Color.clear, in: RoundedRectangle(cornerRadius: 7))
      .contentShape(Rectangle())
    }.buttonStyle(.plain).help(help).accessibilityLabel(help).onHover { hover = $0 }
  }
}
func marked(_ text: String, _ q: String) -> Text {
  var a = AttributedString(text)
  if let r = a.range(of: q, options: [.caseInsensitive, .diacriticInsensitive]) {
    a[r].backgroundColor = Color.yellow.opacity(0.38)
  }
  return Text(a)
}

struct Inspector: View {
  @ObservedObject var m: Workspace
  let card: Card
  let maxHeight: CGFloat
  var body: some View {
    HStack(alignment: .top, spacing: 8) {
      let text = Text(card.detail.isEmpty ? card.title : card.detail)
        .font(.system(size: 14)).lineSpacing(5).textSelection(.enabled)
        .frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 5)
      ViewThatFits(in: .vertical) {
        text.fixedSize(horizontal: false, vertical: true)
        ScrollView { text }.id(card.id)
      }
      Tool("copy", m.t("复制卡片")) {
        if m.put(card.title + "\n" + card.detail) { m.notice = m.t("已复制卡片") }
      }
    }.padding(.horizontal, 16).padding(.vertical, 12)
      .frame(maxHeight: maxHeight, alignment: .top)
      .fixedSize(horizontal: false, vertical: true).floating()
  }
}
struct Banner: View {
  @ObservedObject var m: Workspace
  var body: some View {
    Button {
      m.notice = ""
    } label: {
      HStack {
        Text(m.notice)
        Glyph("x", 17)
      }.padding(12).background(ink, in: RoundedRectangle(cornerRadius: 10)).foregroundStyle(.white)
    }.buttonStyle(.plain).padding(8).task(id: m.notice) {
      try? await Task.sleep(nanoseconds: 5_000_000_000)
      if !Task.isCancelled { m.notice = "" }
    }
  }
}
