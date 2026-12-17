import AppKit
import SwiftUI

let violet = Color(nsColor: NSColor(rgb: 0x7250c0))
let ink = Color(nsColor: NSColor(rgb: 0x202328))
let muted = Color(nsColor: NSColor(rgb: 0x5f646d))
extension NSColor {
  convenience init(rgb: Int) {
    self.init(
      srgbRed: CGFloat((rgb >> 16) & 255) / 255, green: CGFloat((rgb >> 8) & 255) / 255,
      blue: CGFloat(rgb & 255) / 255, alpha: 1)
  }
}
struct Board: NSViewRepresentable {
  @ObservedObject var model: Workspace
  func makeNSView(context: Context) -> Diagram {
    let view = Diagram()
    view.chosen = { [weak model] id in model?.select(id) }
    view.moved = { [weak model] points in model?.store(points) ?? false }
    view.zoomed = { [weak model, weak view] _ in
      DispatchQueue.main.async {
        guard let view, let model, model.scale != view.scale else { return }
        model.scale = view.scale
      }
    }
    return view
  }
  func updateNSView(_ v: Diagram, context: Context) {
    v.pinch = model.pinch / 100
    if v.english != model.english {
      v.english = model.english
      v.needsDisplay = true
    }
    if v.grid != model.grid {
      v.grid = model.grid
      v.needsDisplay = true
    }
    let updated = v.version != model.version
    if updated {
      v.version = model.version
      v.load(model.graph, model.points, model.layoutKey)
    }
    if v.selected != model.selected || updated {
      v.selected = model.selected
      if let id = model.selected, !v.isVisible(id) { v.center(id) }
    }
    if v.command != model.command {
      v.command = model.command
      if model.factor == 0 { v.fit() } else { v.zoom(model.factor, at: v.middle) }
    }
  }
}

final class Diagram: NSView {
  override var isFlipped: Bool { true }
  override var acceptsFirstResponder: Bool { true }
  var chosen: ((String?) -> Void)?
  var moved: (([String: CGPoint]) -> Bool)?
  var zoomed: ((Double) -> Void)?
  var selected: String? {
    didSet {
      // Recompute only when the selection or loaded graph changes, not while zooming.
      highlighted.removeAll(keepingCapacity: true)
      var active = [Edge]()
      var other = [Edge]()
      if let id = selected, points[id] != nil {
        highlighted.insert(id)
        for edge in graph.relations {
          if edge.from == id || edge.to == id {
            highlighted.insert(edge.from)
            highlighted.insert(edge.to)
            active.append(edge)
          } else {
            other.append(edge)
          }
        }
      }
      edges = highlighted.isEmpty ? graph.relations : other + active
      needsDisplay = true
    }
  }
  private var highlighted = Set<String>()
  private(set) var edges = [Edge]()
  func opacity(of id: String) -> CGFloat {
    highlighted.isEmpty || highlighted.contains(id) ? 1 : 0.32
  }
  func opacity(of edge: Edge) -> CGFloat {
    highlighted.isEmpty || edge.from == selected || edge.to == selected ? 1 : 0.18
  }
  func linkOpacity(_ route: EdgeRoute, focused: Bool) -> CGFloat {
    if focused { return 1 }
    return opacity(of: graph.relations[route.index]) * (route.secondary ? 0.46 : 1)
  }
  var command = 0, version = -1
  private(set) var points = [String: CGPoint]()
  private var graph = Graph(title: "", summary: "", nodes: [], relations: [])
  private struct Camera { let scale: CGFloat, center: CGPoint }
  private var cameras = [String: Camera]()
  private var topic: String?
  private(set) var scale: CGFloat = 1
  private(set) var offset = CGPoint.zero
  private var drag: String?, start = CGPoint.zero, initial = CGPoint.zero
  private var dragged = false, fitted = true
  private var pins = [String: CGPoint]()
  private var geometry: Routing?
  private var layoutTask: DispatchWorkItem?
  private var generation = 0
  private let layoutQueue = DispatchQueue(label: "cn.molmind.idealoom.layout", qos: .userInitiated)
  private func size(_ id: String) -> CGSize {
    geometry?.sizes[id] ?? CGSize(width: 238, height: 114)
  }
  var grid = true
  var english = false
  var pinch: CGFloat = 1
  private var hover: String? { didSet { if oldValue != hover { needsDisplay = true } } }
  private var tracker: NSTrackingArea?
  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    if let tracker { removeTrackingArea(tracker) }
    let area = NSTrackingArea(
      rect: .zero,
      options: [.inVisibleRect, .activeInKeyWindow, .mouseMoved, .mouseEnteredAndExited],
      owner: self, userInfo: nil)
    addTrackingArea(area)
    tracker = area
  }
  private func hit(_ location: CGPoint) -> String? {
    let p = CGPoint(x: (location.x - offset.x) / scale, y: (location.y - offset.y) / scale)
    return graph.nodes.last { node in
      points[node.id].map { CGRect(origin: $0, size: size(node.id)).contains(p) } ?? false
    }?.id
  }
  override func mouseMoved(with event: NSEvent) {
    hover = hit(convert(event.locationInWindow, from: nil))
    (hover == nil ? NSCursor.arrow : NSCursor.pointingHand).set()
  }
  override func mouseExited(with event: NSEvent) {
    hover = nil
    NSCursor.arrow.set()
  }
  var middle: CGPoint { CGPoint(x: bounds.midX, y: bounds.midY) }
  func isVisible(_ id: String) -> Bool {
    guard let p = points[id] else { return false }
    let size = size(id)
    return bounds.insetBy(dx: 10, dy: 90).contains(
      CGRect(
        x: p.x * scale + offset.x, y: p.y * scale + offset.y, width: size.width * scale,
        height: size.height * scale))
  }
  func load(_ value: Graph, _ saved: [String: CGPoint], _ key: String, afterDrag: Bool = false) {
    let retain = topic == key && !fitted && !saved.isEmpty
    if let topic, topic != key {
      cameras[topic] =
        fitted
        ? nil
        : Camera(
          scale: scale,
          center: CGPoint(x: (middle.x - offset.x) / scale, y: (middle.y - offset.y) / scale))
    }
    let restore = topic == key ? nil : cameras[key]
    topic = key
    drag = nil
    dragged = false
    hover = nil
    graph = value
    pins = saved
    generation += 1
    layoutTask?.cancel()
    let request = generation
    let complete: (Routing) -> Void = { [weak self] geometry in
      guard let self, self.generation == request else { return }
      self.layoutTask = nil
      self.geometry = geometry
      self.drag = nil
      self.points = geometry.reading.points
      let selected = self.selected
      self.selected = selected
      if retain {
        self.needsDisplay = true
      } else if let restore {
        self.scale = restore.scale
        self.offset = CGPoint(
          x: self.middle.x - restore.center.x * restore.scale,
          y: self.middle.y - restore.center.y * restore.scale)
        self.fitted = false
        self.needsDisplay = true
        self.zoomed?(self.scale)
      } else {
        self.fit()
      }
      if !afterDrag, let id = self.selected, !self.isVisible(id) { self.center(id) }
    }
    if value.nodes.count < 48 && value.relations.count < 64 {
      complete(Routing(value, pins: saved))
    } else {
      // The current graph is safe to keep visible while a drag settles.
      if !afterDrag {
        geometry = nil
        points = [:]
      }
      needsDisplay = true
      let work = DispatchWorkItem {
        let result = Routing(value, pins: saved)
        DispatchQueue.main.async { complete(result) }
      }
      layoutTask = work
      layoutQueue.async(execute: work)
    }
  }
  override func setFrameSize(_ s: NSSize) {
    let old = bounds.size
    super.setFrameSize(s)
    if fitted {
      fit()
    } else {
      offset.x += (s.width - old.width) / 2
      offset.y += (s.height - old.height) / 2
      needsDisplay = true
    }
  }
  func fit() {
    guard bounds.width > 0, bounds.height > 0 else { return }
    let area = geometry?.area ?? .null
    guard !area.isNull else {
      needsDisplay = true
      return
    }
    scale = max(
      0.00001, min(1.12, (bounds.width - 100) / area.width, (bounds.height - 218) / area.height))
    offset = CGPoint(x: middle.x - area.midX * scale, y: middle.y - area.midY * scale + 6)
    fitted = true
    needsDisplay = true
    zoomed?(scale)
  }
  func center(_ id: String) {
    guard let p = points[id] else { return }
    let size = size(id)
    let x = p.x + size.width / 2
    let y = p.y + size.height / 2
    if scale >= 0.85
      && bounds.insetBy(dx: 12, dy: 40).contains(
        CGRect(
          x: p.x * scale + offset.x, y: p.y * scale + offset.y, width: size.width * scale,
          height: size.height * scale))
    {
      return
    }
    scale = max(scale, 0.9)
    offset = CGPoint(x: middle.x - x * scale, y: middle.y - y * scale - 14)
    fitted = false
    needsDisplay = true
    zoomed?(scale)
  }
  func zoom(_ factor: CGFloat, at p: CGPoint) {
    let next = min(3, max(0.00001, scale * factor))
    offset = CGPoint(
      x: p.x - (p.x - offset.x) * next / scale, y: p.y - (p.y - offset.y) * next / scale)
    scale = next
    fitted = false
    needsDisplay = true
    zoomed?(scale)
  }
  private func label(
    _ text: String, _ r: CGRect, _ font: CGFloat, _ color: NSColor, bold: Bool = false,
    wrap: Bool = false
  ) {
    let style = NSMutableParagraphStyle()
    style.lineBreakMode = wrap ? .byCharWrapping : .byTruncatingTail
    style.lineSpacing = 3
    (text as NSString).draw(
      with: r, options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine],
      attributes: [
        .font: NSFont.systemFont(ofSize: font, weight: bold ? .semibold : .regular),
        .foregroundColor: color, .paragraphStyle: style,
      ])
  }
  override func draw(_ rect: NSRect) {
    NSColor(rgb: 0xfcfcfd).setFill()
    rect.fill()
    if grid {
      let dots = NSBezierPath()
      let step: CGFloat = 24
      for x in stride(
        from: 12, to: bounds.width, by: step)
      {
        for y in stride(
          from: 12, to: bounds.height, by: step)
        {
          dots.appendOval(in: CGRect(x: x, y: y, width: 2.3, height: 2.3))
        }
      }
      NSColor(rgb: 0xcbd0d6).setFill()
      dots.fill()
    }
    NSGraphicsContext.saveGraphicsState()
    defer { NSGraphicsContext.restoreGraphicsState() }
    let context = NSGraphicsContext.current!.cgContext
    context.translateBy(x: offset.x, y: offset.y)
    context.scaleBy(x: scale, y: scale)
    let visible = CGRect(
      x: -offset.x / scale, y: -offset.y / scale, width: bounds.width / scale,
      height: bounds.height / scale
    ).insetBy(dx: -20, dy: -20)
    guard let geometry else { return }
    // Preserve role z-order within both passes, without sorting during pan and zoom.
    let focus = selected ?? hover
    for foreground in focus == nil ? [true] : [false, true] {
      for route in geometry.routes {
        let edge = graph.relations[route.index]
        let lit = edge.from == focus || edge.to == focus
        if foreground != (focus == nil || lit) { continue }
        let moving = dragged && (drag == edge.from || drag == edge.to)
        let line: Connector
        if moving, let a = points[edge.from], let b = points[edge.to] {
          line = Connector.preview(
            CGRect(origin: a, size: size(edge.from)), CGRect(origin: b, size: size(edge.to)))
        } else {
          line = route.line
        }
        if !(moving ? line.bounds : route.bounds).insetBy(dx: -10 / scale, dy: -10 / scale)
          .intersects(visible)
        {
          continue
        }
        context.setAlpha(linkOpacity(route, focused: lit))
        let main = route.kind == "main"
        let aux = route.kind == "auxiliary"
        let feedback = route.kind == "feedback"
        let tint = NSColor(
          rgb: lit ? 0x424851 : main ? 0x7250c0 : aux ? 0xa29b8e : feedback ? 0xa67a52 : 0x858b94)
        let dash: [CGFloat] =
          aux ? [2, 5] : feedback ? [5, 4] : route.kind == "cross" ? [5, 6] : []
        context.setStrokeColor(tint.cgColor)
        context.setLineDash(phase: 0, lengths: dash.map { $0 / scale })
        context.setLineWidth((lit ? 2.8 : main ? 2 : aux ? 0.9 : 1.25) / scale)
        context.addPath(line.path)
        context.strokePath()
        context.setLineDash(phase: 0, lengths: [])
        let angle = atan2(line.end.y - line.tangent.y, line.end.x - line.tangent.x)
        let length: CGFloat = (main ? 8 : aux ? 5.5 : 7) / scale
        context.setFillColor(tint.cgColor)
        context.move(to: line.end)
        for theta in [angle - 0.5, angle + 0.5] {
          context.addLine(
            to: CGPoint(x: line.end.x - length * cos(theta), y: line.end.y - length * sin(theta)))
        }
        context.closePath()
        context.fillPath()
        if !moving, scale >= 0.4 || lit, !route.secondary || lit || scale >= 0.85,
          let box = route.label, let metric = geometry.text[route.index]
        {
          if let leader = route.leader {
            context.setLineWidth(0.75 / scale)
            context.move(to: leader)
            context.addLine(to: CGPoint(x: box.midX, y: box.midY))
            context.strokePath()
          }
          NSColor(rgb: 0xf6f7f8).setFill()
          NSBezierPath(roundedRect: box, xRadius: 8, yRadius: 8).fill()
          for (i, row) in metric.lines.enumerated() {
            let attrs: [NSAttributedString.Key: Any] = [
              .font: NSFont.systemFont(ofSize: 11, weight: .semibold),
              .foregroundColor: NSColor(rgb: 0x444a53),
            ]
            let x = box.midX - (row as NSString).size(withAttributes: attrs).width / 2
            (row as NSString).draw(
              at: CGPoint(x: x, y: box.minY + 4 + CGFloat(i * 16)), withAttributes: attrs)
          }
        }
      }
    }
    for node in graph.nodes {
      guard let p = points[node.id] else { continue }
      let size = size(node.id)
      let r = CGRect(origin: p, size: size)
      if !visible.intersects(r) { continue }
      let alpha = opacity(of: node.id)
      context.setAlpha(alpha)
      // Composite the dimmed card as a unit, including its label and shadow.
      if alpha < 1 {
        context.beginTransparencyLayer(in: r.insetBy(dx: -16, dy: -16), auxiliaryInfo: nil)
      }
      defer { if alpha < 1 { context.endTransparencyLayer() } }
      let focus = selected == node.id
      let meta = geometry.reading.nodes[node.id]
      let main = meta?.role == "main"
      let aux = meta?.role == "auxiliary"
      let tint = NSColor(
        rgb: meta?.cycleId != nil ? 0x7a6146 : aux ? 0x75674e : main ? 0x7250c0 : 0x626975)
      let box = NSBezierPath(roundedRect: r, xRadius: 12, yRadius: 12)
      NSGraphicsContext.saveGraphicsState()
      if scale > 0.4 {
        let shadow = NSShadow()
        shadow.shadowColor = NSColor(rgb: 0x222747).withAlphaComponent(0.10)
        shadow.shadowBlurRadius = 10
        shadow.shadowOffset = NSSize(width: 0, height: -3)
        shadow.set()
      }
      NSColor(rgb: aux ? 0xf8f8f6 : 0xffffff).setFill()
      box.fill()
      NSGraphicsContext.restoreGraphicsState()
      NSColor(
        rgb: focus
          ? 0x414650 : hover == node.id ? 0x8a9099 : main ? 0x7250c0 : aux ? 0xe1dfd8 : 0xe0e2e6
      )
      .setStroke()
      box.lineWidth = focus ? 2.5 : 1.15
      box.stroke()
      if scale < 0.3 { continue }
      let badge = meta?.badge(english) ?? ""
      let width =
        ceil(
          (badge as NSString).size(withAttributes: [
            .font: NSFont.systemFont(ofSize: 11, weight: .semibold)
          ]).width) + 14
      let pill = CGRect(x: r.maxX - 16 - width, y: r.minY + 16, width: width, height: 20)
      NSColor(rgb: meta?.cycleId != nil ? 0xf5eee5 : aux ? 0xefede7 : main ? 0xf4f1fa : 0xeef0f3)
        .setFill()
      let outline = NSBezierPath(roundedRect: pill, xRadius: 5, yRadius: 5)
      outline.fill()
      if meta?.entry == true || meta?.terminal == true {
        NSColor(rgb: 0x8799b3).withAlphaComponent(0.3).setStroke()
        outline.stroke()
      }
      label(badge, pill.insetBy(dx: 6, dy: 2), 11, tint, bold: true)
      label(
        node.type, CGRect(x: p.x + 16, y: p.y + 16, width: size.width - width - 40, height: 22), 14,
        NSColor(rgb: 0x5f646d), bold: true)
      label(
        node.title,
        CGRect(x: p.x + 16, y: p.y + 43, width: size.width - 32, height: size.height - 55), 16,
        NSColor(rgb: 0x202328), bold: true, wrap: true)
    }
  }
  override func mouseDown(with e: NSEvent) {
    window?.makeFirstResponder(self)
    if layoutTask != nil && geometry != nil {
      generation += 1
      layoutTask?.cancel()
      layoutTask = nil
      geometry?.route(points)
    }
    start = convert(e.locationInWindow, from: nil)
    dragged = false
    drag = hit(start)
    initial = drag.flatMap { points[$0] } ?? offset
  }
  override func mouseDragged(with e: NSEvent) {
    let p = convert(e.locationInWindow, from: nil)
    let dx = p.x - start.x
    let dy = p.y - start.y
    guard dragged || hypot(dx, dy) > 3 else { return }
    NSCursor.closedHand.set()
    dragged = true
    fitted = false
    if let id = drag {
      points[id] = CGPoint(x: initial.x + dx / scale, y: initial.y + dy / scale)
    } else {
      offset = CGPoint(x: initial.x + dx, y: initial.y + dy)
    }
    needsDisplay = true
  }
  override func mouseUp(with e: NSEvent) {
    guard geometry != nil else { return }
    if !dragged {
      chosen?(drag)
    } else if let drag, let p = points[drag], let topic {
      var updated = pins
      updated[drag] = p
      if moved?(updated) != false {
        load(graph, updated, topic, afterDrag: true)
      } else {
        points[drag] = initial
        needsDisplay = true
      }
    }
    drag = nil
    NSCursor.arrow.set()
  }
  override func magnify(with e: NSEvent) {
    zoom(pow(max(0.01, 1 + e.magnification), pinch), at: convert(e.locationInWindow, from: nil))
  }
  override func scrollWheel(with e: NSEvent) {
    if !e.hasPreciseScrollingDeltas || e.modifierFlags.contains(.command) {
      zoom(exp(e.scrollingDeltaY * 0.025), at: convert(e.locationInWindow, from: nil))
    } else {
      offset.x += e.scrollingDeltaX
      offset.y += e.scrollingDeltaY
      fitted = false
      needsDisplay = true
    }
  }
}
