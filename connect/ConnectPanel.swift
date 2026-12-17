import Cocoa
import QuartzCore

// Native status card copied from viewer onboarding-frame:
// soft blue shell, rotating beam while busy, white body, icon close, 20/14 type.
@MainActor final class ConnectPanel {
  static let shared = ConnectPanel()

  enum Mode {
    case guide, automatic
    var label: String { self == .guide ? "指引" : "全自动" }
  }

  private var panel: NSPanel?
  private var shell: NSView!
  private var frameView: NSView!
  private var beamHost: NSView!
  private var beamLayer: CAGradientLayer?
  private var body: NSView!
  private var brandLabel: NSTextField!
  private var titleLabel: NSTextField!
  private var modeBadge: NSTextField!
  private var closeButton: NSButton!
  private var stepLabel: NSTextField!
  private var detailLabel: NSTextField!
  private var stepsStack: NSStackView!
  private var buttonsStack: NSStackView!
  private var continuation: CheckedContinuation<Int, Never>?
  private var stepTitles: [String] = []
  private var currentStep = 0
  private var mode: Mode = .automatic
  private var busy = false
  private var beamTimer: Timer?

  private let ink = NSColor(srgbRed: 0.125, green: 0.137, blue: 0.157, alpha: 1) // #202328
  private let muted = NSColor(srgbRed: 0.373, green: 0.392, blue: 0.427, alpha: 1) // #5f646d
  private let shellBlue = NSColor(srgbRed: 0.886, green: 0.933, blue: 1.0, alpha: 1) // #e2eeff
  private let frameBlue = NSColor(srgbRed: 0.776, green: 0.867, blue: 1.0, alpha: 1) // #c6ddff
  private let panelWhite = NSColor.white
  private let line = NSColor(srgbRed: 0.910, green: 0.925, blue: 0.949, alpha: 1) // #e8ecf2
  private let success = NSColor(srgbRed: 0.145, green: 0.420, blue: 0.247, alpha: 1)
  private let pending = NSColor(srgbRed: 0.851, green: 0.541, blue: 0.098, alpha: 1)
  private let beamBlue = NSColor(srgbRed: 0.086, green: 0.522, blue: 1.0, alpha: 1) // #1685ff

  private init() {}

  func present(host: String, mode: Mode) {
    self.mode = mode
    ensurePanel()
    titleLabel.stringValue = "连接 \(host)"
    modeBadge.stringValue = "  \(mode.label)  "
    modeBadge.textColor = mode == .automatic ? success : pending
    modeBadge.backgroundColor = mode == .automatic
      ? NSColor(srgbRed: 0.945, green: 1.0, blue: 0.969, alpha: 1)
      : NSColor(srgbRed: 1.0, green: 0.969, blue: 0.898, alpha: 1)
    panel?.orderFrontRegardless()
    NSApp.activate(ignoringOtherApps: true)
    layout()
  }

  func setSteps(_ titles: [String], current: Int = 0) {
    stepTitles = titles
    currentStep = min(max(current, 0), max(titles.count - 1, 0))
    rebuildSteps()
    if titles.indices.contains(currentStep) { stepLabel.stringValue = titles[currentStep] }
    layout()
  }

  func advance(_ title: String? = nil, detail: String, busy: Bool = true) {
    if let title, let index = stepTitles.firstIndex(of: title) { currentStep = index }
    if let title { stepLabel.stringValue = title }
    else if stepTitles.indices.contains(currentStep) { stepLabel.stringValue = stepTitles[currentStep] }
    detailLabel.stringValue = detail
    setBusy(busy)
    rebuildSteps()
    layout()
  }

  func finish(_ detail: String) {
    advance(detail: detail, busy: false)
  }

  func ask(_ title: String, _ detail: String, _ buttons: [String]) async -> Int {
    ensurePanel()
    panel?.orderFrontRegardless()
    NSApp.activate(ignoringOtherApps: true)
    stepLabel.stringValue = title
    detailLabel.stringValue = detail
    setBusy(false)
    showButtons(buttons)
    layout()
    return await withCheckedContinuation { continuation in
      self.continuation = continuation
    }
  }

  func dismiss() {
    cancelAsk()
    setBusy(false)
    clearButtons()
    panel?.orderOut(nil)
  }

  private func cancelAsk() {
    if let continuation {
      self.continuation = nil
      continuation.resume(returning: -1)
    }
  }

  private func setBusy(_ value: Bool) {
    busy = value
    beamHost.isHidden = !value
    if value { startBeam() } else { stopBeam() }
  }

  private func ensurePanel() {
    if panel != nil { return }
    let width: CGFloat = 380
    let root = NSView(frame: NSRect(x: 0, y: 0, width: width, height: 280))

    shell = roundedView(shellBlue, radius: 20)
    shell.wantsLayer = true
    shell.layer?.shadowColor = NSColor(srgbRed: 0.09, green: 0.176, blue: 0.318, alpha: 1).cgColor
    shell.layer?.shadowOpacity = 0.22
    shell.layer?.shadowRadius = 18
    shell.layer?.shadowOffset = CGSize(width: 0, height: -4)
    root.addSubview(shell)

    frameView = roundedView(frameBlue, radius: 20)
    shell.addSubview(frameView)

    beamHost = NSView()
    beamHost.wantsLayer = true
    beamHost.layer?.masksToBounds = true
    beamHost.layer?.cornerRadius = 20
    beamHost.isHidden = true
    frameView.addSubview(beamHost)

    let beam = CAGradientLayer()
    beam.type = .conic
    beam.colors = [
      NSColor.clear.cgColor,
      NSColor.clear.cgColor,
      beamBlue.withAlphaComponent(0.25).cgColor,
      beamBlue.cgColor,
      NSColor(srgbRed: 0.655, green: 0.894, blue: 1.0, alpha: 1).cgColor,
      NSColor(srgbRed: 0.953, green: 0.988, blue: 1.0, alpha: 1).cgColor,
      NSColor.clear.cgColor,
    ]
    beam.locations = [0, 0.72, 0.82, 0.90, 0.96, 0.99, 1] as [NSNumber]
    beam.startPoint = CGPoint(x: 0.5, y: 0.5)
    beam.endPoint = CGPoint(x: 0.5, y: 0)
    beamHost.layer?.addSublayer(beam)
    beamLayer = beam

    body = roundedView(panelWhite, radius: 18)
    frameView.addSubview(body)

    brandLabel = text("IdeaLoom Connect", size: 11, weight: .semibold, color: muted)
    titleLabel = text("", size: 20, weight: .bold, color: ink)
    titleLabel.maximumNumberOfLines = 2
    modeBadge = text("", size: 11, weight: .semibold, color: pending)
    modeBadge.drawsBackground = true
    modeBadge.wantsLayer = true
    modeBadge.layer?.cornerRadius = 8

    closeButton = NSButton(image: NSImage(systemSymbolName: "xmark", accessibilityDescription: "关闭")
      ?? NSImage(), target: self, action: #selector(closeClicked))
    closeButton.isBordered = false
    closeButton.bezelStyle = .inline
    closeButton.contentTintColor = muted
    closeButton.wantsLayer = true
    closeButton.layer?.cornerRadius = 8
    closeButton.layer?.backgroundColor = NSColor(srgbRed: 0.973, green: 0.976, blue: 0.984, alpha: 1).cgColor
    closeButton.toolTip = "关闭"
    closeButton.setAccessibilityLabel("关闭")
    closeButton.translatesAutoresizingMaskIntoConstraints = false

    stepLabel = text("", size: 15, weight: .semibold, color: ink)
    stepLabel.maximumNumberOfLines = 2
    detailLabel = text("", size: 14, weight: .regular, color: muted)
    detailLabel.maximumNumberOfLines = 6
    detailLabel.lineBreakMode = .byWordWrapping
    detailLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)

    stepsStack = NSStackView()
    stepsStack.orientation = .vertical
    stepsStack.alignment = .leading
    stepsStack.spacing = 8
    stepsStack.translatesAutoresizingMaskIntoConstraints = false

    buttonsStack = NSStackView()
    buttonsStack.orientation = .horizontal
    buttonsStack.alignment = .centerY
    buttonsStack.spacing = 10
    buttonsStack.translatesAutoresizingMaskIntoConstraints = false

    for view in [brandLabel!, titleLabel!, modeBadge!, closeButton!, stepLabel!, detailLabel!, stepsStack!, buttonsStack!] {
      body.addSubview(view)
    }

    NSLayoutConstraint.activate([
      brandLabel.topAnchor.constraint(equalTo: body.topAnchor, constant: 22),
      brandLabel.leadingAnchor.constraint(equalTo: body.leadingAnchor, constant: 22),
      closeButton.topAnchor.constraint(equalTo: body.topAnchor, constant: 18),
      closeButton.trailingAnchor.constraint(equalTo: body.trailingAnchor, constant: -18),
      closeButton.widthAnchor.constraint(equalToConstant: 32),
      closeButton.heightAnchor.constraint(equalToConstant: 32),
      titleLabel.topAnchor.constraint(equalTo: brandLabel.bottomAnchor, constant: 8),
      titleLabel.leadingAnchor.constraint(equalTo: body.leadingAnchor, constant: 22),
      titleLabel.trailingAnchor.constraint(lessThanOrEqualTo: modeBadge.leadingAnchor, constant: -10),
      modeBadge.centerYAnchor.constraint(equalTo: titleLabel.centerYAnchor),
      modeBadge.trailingAnchor.constraint(equalTo: closeButton.leadingAnchor, constant: -8),
      stepLabel.topAnchor.constraint(equalTo: titleLabel.bottomAnchor, constant: 16),
      stepLabel.leadingAnchor.constraint(equalTo: body.leadingAnchor, constant: 22),
      stepLabel.trailingAnchor.constraint(equalTo: body.trailingAnchor, constant: -22),
      detailLabel.topAnchor.constraint(equalTo: stepLabel.bottomAnchor, constant: 8),
      detailLabel.leadingAnchor.constraint(equalTo: body.leadingAnchor, constant: 22),
      detailLabel.trailingAnchor.constraint(equalTo: body.trailingAnchor, constant: -22),
      stepsStack.topAnchor.constraint(equalTo: detailLabel.bottomAnchor, constant: 16),
      stepsStack.leadingAnchor.constraint(equalTo: body.leadingAnchor, constant: 22),
      stepsStack.trailingAnchor.constraint(equalTo: body.trailingAnchor, constant: -22),
      buttonsStack.topAnchor.constraint(equalTo: stepsStack.bottomAnchor, constant: 20),
      buttonsStack.trailingAnchor.constraint(equalTo: body.trailingAnchor, constant: -22),
      buttonsStack.leadingAnchor.constraint(greaterThanOrEqualTo: body.leadingAnchor, constant: 22),
      buttonsStack.bottomAnchor.constraint(lessThanOrEqualTo: body.bottomAnchor, constant: -22),
    ])

    let panel = NSPanel(
      contentRect: NSRect(x: 0, y: 0, width: width, height: 280),
      styleMask: [.borderless, .nonactivatingPanel],
      backing: .buffered,
      defer: false
    )
    panel.contentView = root
    panel.isFloatingPanel = true
    panel.level = .floating
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
    panel.isOpaque = false
    panel.backgroundColor = .clear
    panel.hasShadow = false
    panel.hidesOnDeactivate = false
    panel.becomesKeyOnlyIfNeeded = true
    panel.isMovableByWindowBackground = true
    self.panel = panel
  }

  private func roundedView(_ color: NSColor, radius: CGFloat) -> NSView {
    let view = NSView()
    view.wantsLayer = true
    view.layer?.backgroundColor = color.cgColor
    view.layer?.cornerRadius = radius
    view.layer?.masksToBounds = true
    view.translatesAutoresizingMaskIntoConstraints = false
    return view
  }

  private func text(_ value: String, size: CGFloat, weight: NSFont.Weight, color: NSColor) -> NSTextField {
    let field = NSTextField(labelWithString: value)
    field.font = NSFont.systemFont(ofSize: size, weight: weight)
    field.textColor = color
    field.translatesAutoresizingMaskIntoConstraints = false
    field.setContentHuggingPriority(.defaultLow, for: .horizontal)
    return field
  }

  private func rebuildSteps() {
    stepsStack.arrangedSubviews.forEach { $0.removeFromSuperview() }
    for (index, title) in stepTitles.enumerated() {
      let row = NSStackView()
      row.orientation = .horizontal
      row.alignment = .firstBaseline
      row.spacing = 10
      row.translatesAutoresizingMaskIntoConstraints = false

      let mark = NSTextField(labelWithString: index < currentStep ? "✓" : index == currentStep ? (busy ? "●" : "→") : "○")
      mark.font = NSFont.systemFont(ofSize: 12, weight: .semibold)
      mark.textColor = index < currentStep ? success
        : index == currentStep ? (mode == .automatic ? beamBlue : pending)
        : NSColor(srgbRed: 0.78, green: 0.80, blue: 0.84, alpha: 1)
      mark.translatesAutoresizingMaskIntoConstraints = false
      mark.setContentHuggingPriority(.required, for: .horizontal)

      let label = NSTextField(labelWithString: title)
      label.font = NSFont.systemFont(ofSize: 13, weight: index == currentStep ? .semibold : .regular)
      label.textColor = index == currentStep ? ink : muted
      label.translatesAutoresizingMaskIntoConstraints = false
      row.addArrangedSubview(mark)
      row.addArrangedSubview(label)
      stepsStack.addArrangedSubview(row)
    }
  }

  private func showButtons(_ titles: [String]) {
    clearButtons()
    // Keep primary on the right, matching docs-dialog-actions.
    for (index, title) in titles.enumerated().reversed() {
      let primary = index == 0
      let button = NSButton(title: title, target: self, action: #selector(buttonClicked(_:)))
      button.tag = index
      button.isBordered = false
      button.wantsLayer = true
      button.layer?.cornerRadius = 10
      button.font = NSFont.systemFont(ofSize: 13, weight: .semibold)
      if primary {
        button.layer?.backgroundColor = ink.cgColor
        button.attributedTitle = NSAttributedString(string: title, attributes: [
          .foregroundColor: NSColor.white,
          .font: NSFont.systemFont(ofSize: 13, weight: .semibold),
        ])
      } else {
        button.layer?.backgroundColor = NSColor(srgbRed: 0.973, green: 0.976, blue: 0.984, alpha: 1).cgColor
        button.layer?.borderWidth = 1
        button.layer?.borderColor = line.cgColor
        button.attributedTitle = NSAttributedString(string: title, attributes: [
          .foregroundColor: ink,
          .font: NSFont.systemFont(ofSize: 13, weight: .semibold),
        ])
      }
      button.heightAnchor.constraint(equalToConstant: 38).isActive = true
      button.widthAnchor.constraint(greaterThanOrEqualToConstant: primary ? 108 : 88).isActive = true
      if primary { button.keyEquivalent = "\r" }
      if title == "取消" { button.keyEquivalent = "\u{1b}" }
      buttonsStack.addArrangedSubview(button)
    }
  }

  private func clearButtons() {
    buttonsStack.arrangedSubviews.forEach { $0.removeFromSuperview() }
  }

  @objc private func closeClicked() {
    clearButtons()
    cancelAsk()
    setBusy(false)
    panel?.orderOut(nil)
  }

  @objc private func buttonClicked(_ sender: NSButton) {
    clearButtons()
    let value = sender.tag
    if let continuation {
      self.continuation = nil
      continuation.resume(returning: value)
    }
    layout()
  }

  private func startBeam() {
    stopBeam()
    guard !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion else {
      beamLayer?.transform = CATransform3DIdentity
      return
    }
    let animation = CABasicAnimation(keyPath: "transform.rotation.z")
    animation.fromValue = 0
    animation.toValue = Double.pi * 2
    animation.duration = 2.8
    animation.repeatCount = .infinity
    animation.isRemovedOnCompletion = false
    beamLayer?.add(animation, forKey: "orbit")
  }

  private func stopBeam() {
    beamLayer?.removeAnimation(forKey: "orbit")
  }

  private func layout() {
    guard let panel, let root = panel.contentView else { return }
    let width: CGFloat = 380
    let inset: CGFloat = 2
    let bodyPad: CGFloat = 22
    let detailHeight = ceil(detailLabel.stringValue.boundingRect(
      with: NSSize(width: width - (inset * 2) - (bodyPad * 2), height: 240),
      options: [.usesLineFragmentOrigin, .usesFontLeading],
      attributes: [.font: detailLabel.font as Any]
    ).height)
    let titleHeight = ceil(titleLabel.stringValue.boundingRect(
      with: NSSize(width: width - 120, height: 80),
      options: [.usesLineFragmentOrigin, .usesFontLeading],
      attributes: [.font: titleLabel.font as Any]
    ).height)
    let stepHeight = ceil(stepLabel.stringValue.boundingRect(
      with: NSSize(width: width - (inset * 2) - (bodyPad * 2), height: 60),
      options: [.usesLineFragmentOrigin, .usesFontLeading],
      attributes: [.font: stepLabel.font as Any]
    ).height)
    let stepsHeight = CGFloat(max(stepTitles.count, 0)) * 22
    let buttonsHeight: CGFloat = buttonsStack.arrangedSubviews.isEmpty ? 0 : 38
    let bodyHeight = 22 + 14 + 8 + titleHeight + 16 + stepHeight + 8 + detailHeight
      + (stepTitles.isEmpty ? 0 : 16 + stepsHeight)
      + (buttonsHeight > 0 ? 20 + buttonsHeight : 0) + 22
    let height = bodyHeight + inset * 2
    root.frame = NSRect(x: 0, y: 0, width: width, height: height)
    shell.frame = root.bounds
    frameView.frame = shell.bounds
    beamHost.frame = frameView.bounds.insetBy(dx: -40, dy: -40)
    beamLayer?.frame = beamHost.bounds
    beamLayer?.position = CGPoint(x: beamHost.bounds.midX, y: beamHost.bounds.midY)
    body.frame = frameView.bounds.insetBy(dx: inset, dy: inset)

    guard let screen = NSScreen.main?.visibleFrame else { return }
    let margin: CGFloat = 18
    panel.setFrame(NSRect(
      x: screen.maxX - width - margin,
      y: screen.maxY - height - margin,
      width: width,
      height: height
    ), display: true)
  }
}
