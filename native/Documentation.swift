import AppKit
import Network

extension Workspace {
  static let website = "https://molmind.cn/ideaLoom/"
  static let previewSite = "http://127.0.0.1:4190/ideaLoom/"
  var docsBase: String {
    CommandLine.arguments.contains("--preview-docs") ? Self.previewSite : Self.website
  }

  func openDocumentation() {
    let language = english ? "en" : "zh"
    guard let url = URL(string: docsBase + "docs?lang=\(language)#overview") else {
      return
    }
    if isolated {
      requestedDocumentation = url
    } else if !NSWorkspace.shared.open(url) {
      notice = url.absoluteString
    }
  }

  // The same four actions are available on the canvas and via Launch Services.
  static func requestedHost(_ url: URL) -> String? {
    clients.first { url.absoluteString == "idealoom-desktop://connect/" + $0.3 }?.0
  }

  func connectionState(_ id: String) -> String {
    if connecting == id { return "connecting" }
    guard let record = connection(id), record.saveMode != "manual",
      let status = record.status,
      ["connected", "error", "organize_failed", "configured", "capturing", "captured"].contains(
        status)
    else { return "unknown" }
    if id == "codex" {
      switch codexApproval {
      case .approved where ["configured", "capturing", "captured"].contains(status):
        return "approved"
      case .disabled, .review, .inactive, .checking, .unavailable: return codexApproval.rawValue
      default: break
      }
    }
    if id == "deepseek-harness" && receipt?.stage == "failed" { return "organize_failed" }
    if status == "connected", needsVerification(id) {
      return id == "codex" ? "approved" : "configured"
    }
    return status
  }

  // A failed organizer run is not a disconnected or untrusted Hook.
  // Preserve the receipt for diagnostics and the Docs status response.
  func hostButtonState(_ id: String) -> String {
    let state = connectionState(id)
    if ["configured", "capturing", "captured", "error", "organize_failed"].contains(state) {
      return "approved"
    }
    return state
  }

  func selectHost(_ id: String) {
    guard connecting == nil, clients.contains(where: { $0.0 == id }) else { return }
    if isolated {
      routeHost(id)
      return
    }
    guard !paused else {
      notice = english ? "Resume refresh before connecting." : "请先恢复刷新。"
      return
    }
    if maintaining != nil {
      if hostButtonState(id) != "unknown" { routeHost(id) }
      else { pendingCheck = id }
      return
    }
    guard pendingCheck == nil else { return }
    pendingCheck = id
    refreshVersions()
  }

  func routeHost(_ id: String) {
    let state = hostButtonState(id)
    if !isolated, actionLabel(id) != nil {
      repair(id)
      return
    }
    if !isolated, let plugin = pluginVersions[id], ["unknown", "newer"].contains(plugin.status) {
      panel = .usage
      return
    }
    if state == "connected" || state == "approved" {
      panel = .usage
    } else if id == "codex"
      && ["review", "disabled", "inactive", "unavailable", "checking"].contains(state)
    {
      panel = .connections
      checkCodex(force: true)
    } else {
      panel = .connections
      notice = ""
      connect(id)
    }
  }

  func desktopStatus() -> Data {
    let state = paused ? "paused" : !loaded || !readError.isEmpty ? "unavailable" : "ready"
    let hosts =
      state == "ready"
      ? Dictionary(
        uniqueKeysWithValues: clients.map {
          ($0.0, connectionState($0.0))
        }) : [:]
    return
      (try? JSONSerialization.data(withJSONObject: [
        "app": "IdeaLoom", "version": 1, "state": state, "hosts": hosts,
      ])) ?? Data()
  }
}

// Browser reachability is optional. Only the URL handler can request an action.
final class DocumentationStatus {
  private let listener: NWListener
  private let status: () -> Data
  private var active = 0
  private(set) var port: UInt16?

  init(port: NWEndpoint.Port = 4186, status: @escaping () -> Data) throws {
    self.status = status
    let params = NWParameters.tcp
    params.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: port)
    listener = try NWListener(using: params)
    listener.newConnectionHandler = { [weak self] connection in
      guard let self, self.active < 12 else {
        connection.cancel()
        return
      }
      self.active += 1
      connection.stateUpdateHandler = { [weak self] state in
        if case .cancelled = state { self?.active -= 1 }
      }
      connection.start(queue: .main)
      self.read(connection, Data())
      DispatchQueue.main.asyncAfter(deadline: .now() + 3) { connection.cancel() }
    }
    listener.stateUpdateHandler = { [weak self] state in
      if case .ready = state { self?.port = self?.listener.port?.rawValue }
      if case .failed(let error) = state {
        NSLog("IdeaLoom Docs status unavailable: %@", error.localizedDescription)
      }
    }
    listener.start(queue: .main)
  }
  deinit { listener.cancel() }

  private func read(_ connection: NWConnection, _ prefix: Data) {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 8192 - prefix.count) {
      [weak self] data, _, complete, error in
      guard let self, let data, !data.isEmpty, error == nil else {
        connection.cancel()
        return
      }
      let request = prefix + data
      guard let end = request.range(of: Data("\r\n\r\n".utf8)) else {
        if !complete && request.count < 8192 {
          self.read(connection, request)
        } else {
          connection.cancel()
        }
        return
      }
      let head = String(decoding: request[..<end.lowerBound], as: UTF8.self)
      connection.send(
        content: self.response(head), completion: .contentProcessed { _ in connection.cancel() })
    }
  }

  private func response(_ head: String) -> Data {
    let denied = Data(
      "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".utf8)
    let lines = head.components(separatedBy: "\r\n")
    let preflight = lines.first == "OPTIONS /v1/status HTTP/1.1"
    guard preflight || lines.first == "GET /v1/status HTTP/1.1" else { return denied }
    var headers = [String: String]()
    for line in lines.dropFirst() {
      let pair = line.split(separator: ":", maxSplits: 1)
      guard pair.count == 2 else { return denied }
      let key = pair[0].lowercased()
      guard headers[key] == nil else { return denied }
      headers[key] = pair[1].trimmingCharacters(in: .whitespaces)
    }
    guard let port, headers["host"] == "127.0.0.1:\(port)",
      let origin = headers["origin"],
      [
        "https://molmind.cn", "https://www.molmind.cn", "http://127.0.0.1:4185",
        "http://localhost:4185", "http://127.0.0.1:4190",
      ].contains(origin),
      !preflight || headers["access-control-request-method"] == "GET"
    else { return denied }
    let body = preflight ? Data() : status()
    let fields = [
      "HTTP/1.1 200 OK", "Content-Type: application/json", "Cache-Control: no-store",
      "Access-Control-Allow-Origin: \(origin)", "Vary: Origin", "Access-Control-Allow-Methods: GET",
      "Access-Control-Allow-Private-Network: true", "Content-Length: \(body.count)",
      "Connection: close", "", "",
    ]
    return Data(fields.joined(separator: "\r\n").utf8) + body
  }
}
