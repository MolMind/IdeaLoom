import CoreGraphics
import CryptoKit
import Foundation
import SQLite3

struct Problem: LocalizedError {
  var message: String
  init(_ message: String) { self.message = message }
  var errorDescription: String? { message }
}

struct Source: Codable {
  var session: String
  var turn: String
  var from: String
  var quote: String
}

struct Card: Codable, Identifiable {
  var id: String
  var type: String
  var title: String
  var detail: String
  var source: Source?
  var evidence: [Source]?
  var position: Position?
  var confirmation: String?
  var searchable: String {
    ([title, detail, type, source?.quote ?? ""] + (evidence ?? []).map(\.quote)).joined(
      separator: "\n")
  }
}

struct Edge: Codable {
  let from: String
  let to: String
  let kind: String
  var id: String? = nil
}
struct Graph: Codable {
  var title: String
  var summary: String
  var nodes: [Card]
  var relations: [Edge]
  // Only pending overlays have anchors. A normal card named “灵感” is still a real card.
  var proposalAnchors: [String: String] = [:]
  private enum CodingKeys: String, CodingKey { case title, summary, nodes, relations }
}
struct Link: Codable {
  let to: String
  let kind: String
}
struct Suggestion: Codable {
  let id, anchor, title, reason, trial, status: String
  let trigger: Source
}
struct Usage: Codable { let totalTokens: Int }
struct Record: Codable, Identifiable {
  var id: String
  var harness: String
  var canvas: Graph?
  var status: String?
  var scope: String?
  var saveMode: String?
  var updatedAt: String?
  var revision: Int?
  var archived: Bool?
  var pinned: Bool?
  var removed: Bool?
  var topicRemoved: Bool?
  var links: [Link]?
  var suggestions: [Suggestion]?
  var tokenUsage: Usage?
  var history: [Change]?
  var title: String { canvas?.title ?? harness }
  var visible: Bool { canvas != nil && removed != true && topicRemoved != true }
  var display: Graph {
    var g = canvas ?? Graph(title: title, summary: "", nodes: [], relations: [])
    let real = Set(g.nodes.map(\.id))
    var ids = real
    for s in suggestions ?? []
    where ["pending", "discussing"].contains(s.status) && real.contains(s.anchor)
      && ids.insert(s.id).inserted
    {
      g.proposalAnchors[s.id] = s.anchor
      g.nodes.append(
        Card(
          id: s.id, type: "灵感", title: s.title, detail: s.reason + "\n\n试一试\n" + s.trial,
          source: s.trigger))
      g.relations.append(Edge(from: s.anchor, to: s.id, kind: "延伸"))
    }
    return g
  }
  func checked() throws -> Self {
    guard !id.isEmpty, id.count <= 128, !harness.isEmpty else { throw Problem("缺少主题标识") }
    if let g = canvas {
      let ids = Set(g.nodes.map(\.id))
      guard !g.title.isEmpty, ids.count == g.nodes.count, !ids.contains(""), g.nodes.count <= 10000,
        g.relations.count <= 30000,
        g.relations.allSatisfy({ ids.contains($0.from) && ids.contains($0.to) })
      else { throw Problem("卡片编号重复或连线无效") }
    }
    return self
  }
}

func digest(_ data: Data) -> String {
  SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
}

struct ImportBatch {
  var records: [Record]
  var original: Data?
  var name: String
  var skipped = 0
  static func read(_ file: URL) throws -> Self {
    let values = try file.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
    guard values.isRegularFile == true, (values.fileSize ?? Int.max) <= 32_000_000 else {
      throw Problem("请选择 32 MB 以内的文件")
    }
    let bytes = try Data(contentsOf: file)
    let decoder = JSONDecoder()
    if file.pathExtension.lowercased() == "json" {
      if bytes.starts(with: Data(#"{"format":"idealoom-graph-"#.utf8)) {
        return try decoder.decode(LegacyBackup.self, from: bytes).restore(
          bytes, name: file.lastPathComponent)
      }
      if let one = try? decoder.decode(Record.self, from: bytes), one.visible {
        return Self(records: [try one.checked()], name: file.lastPathComponent)
      }
      let archive = try decoder.decode(Archive.self, from: bytes)
      guard archive.format == "idealoom-native-v1", let data = Data(base64Encoded: archive.content),
        digest(data) == archive.sha256
      else { throw Problem("图谱文件或摘要无效") }
      let items = try decoder.decode([Record].self, from: data).filter(\.visible).map {
        try $0.checked()
      }
      guard !items.isEmpty else { throw Problem("文件中没有可导入主题") }
      return Self(records: items, name: file.lastPathComponent)
    }
    guard let text = String(data: bytes, encoding: .utf8),
      !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    else {
      throw Problem("请选择 UTF-8 文本或 Markdown")
    }
    var nodes = [Card]()
    var edges = [Edge]()
    for paragraph in text.components(separatedBy: "\n\n") {
      var part = paragraph.trimmingCharacters(in: .whitespacesAndNewlines)[...]
      while !part.isEmpty {
        guard nodes.count < 10000 else { throw Problem("段落超过 10000，请分批导入") }
        let body = String(part.prefix(1600))
        let id = String(nodes.count + 1)
        if let last = nodes.last { edges.append(Edge(from: last.id, to: id, kind: "接续")) }
        nodes.append(
          Card(
            id: id, type: "原文", title: String(body.prefix(36)), detail: body,
            source: Source(
              session: file.lastPathComponent, turn: id, from: "file",
              quote: String(body.prefix(240)))))
        part = part.dropFirst(1600)
      }
    }
    let title = file.deletingPathExtension().lastPathComponent
    let graph = Graph(title: title, summary: "已按段落导入 · 未调用模型", nodes: nodes, relations: edges)
    return Self(
      records: [Record(id: digest(bytes), harness: "文件导入", canvas: graph)], original: bytes,
      name: file.lastPathComponent)
  }
}
struct Archive: Codable {
  let format, content, sha256: String
  init(_ records: [Record]) throws {
    let data = try JSONEncoder().encode(records)
    format = "idealoom-native-v1"
    content = data.base64EncodedString()
    sha256 = digest(data)
  }
}

// Native records never share a SQLite writer with legacy plugins.
final class Library {
  private var db: OpaquePointer?
  private let key: SymmetricKey
  private let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
  init(_ directory: URL, isolated: Bool) throws {
    let fm = FileManager.default
    try fm.createDirectory(
      at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    let file = directory.appendingPathComponent("Library.sqlite")
    if isolated {
      key = SymmetricKey(data: SHA256.hash(data: Data(directory.path.utf8)))
    } else {
      let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "cn.molmind.idealoom.desktop",
        kSecAttrAccount as String: "library-v1",
      ]
      var item: CFTypeRef?
      let status = SecItemCopyMatching(
        query.merging([kSecReturnData as String: true]) { $1 } as CFDictionary, &item)
      if status == errSecSuccess, let bytes = item as? Data, bytes.count == 32 {
        key = SymmetricKey(data: bytes)
      } else if status == errSecItemNotFound && !fm.fileExists(atPath: file.path) {
        let new = SymmetricKey(size: .bits256)
        let params = query.merging([
          kSecValueData as String: new.withUnsafeBytes { Data($0) },
          kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
        ]) { $1 }
        guard SecItemAdd(params as CFDictionary, nil) == errSecSuccess else {
          throw Problem("无法保存钥匙串密钥")
        }
        key = new
      } else {
        throw Problem("无法解锁本机资料库，请检查钥匙串权限。")
      }
    }
    guard sqlite3_open(file.path, &db) == SQLITE_OK else { throw Problem("无法打开资料库") }
    sqlite3_busy_timeout(db, 2000)
    try sql(
      "CREATE TABLE IF NOT EXISTS library(id TEXT PRIMARY KEY, body BLOB NOT NULL, raw BLOB); CREATE TABLE IF NOT EXISTS layout(id TEXT PRIMARY KEY, body BLOB NOT NULL)"
    )
  }
  deinit { sqlite3_close(db) }
  private func sql(_ s: String) throws {
    guard sqlite3_exec(db, s, nil, nil, nil) == SQLITE_OK else {
      throw Problem(String(cString: sqlite3_errmsg(db)))
    }
  }
  private func statement(_ s: String) throws -> OpaquePointer {
    var p: OpaquePointer?
    guard sqlite3_prepare_v2(db, s, -1, &p, nil) == SQLITE_OK, let p else {
      throw Problem("无法读取资料库")
    }
    return p
  }
  private func bind(_ value: Data?, _ p: OpaquePointer, _ i: Int32) throws {
    guard let value else { return }
    let bytes = try AES.GCM.seal(value, using: key).combined!
    let rc = bytes.withUnsafeBytes {
      sqlite3_bind_blob(p, i, $0.baseAddress, Int32(bytes.count), transient)
    }
    guard rc == SQLITE_OK else { throw Problem("存储空间不足") }
  }
  private func read(_ p: OpaquePointer, _ i: Int32 = 0) throws -> Data {
    guard let b = sqlite3_column_blob(p, i) else { throw Problem("记录不存在") }
    return try AES.GCM.open(
      AES.GCM.SealedBox(combined: Data(bytes: b, count: Int(sqlite3_column_bytes(p, i)))),
      using: key)
  }
  func all() throws -> [Record] {
    let p = try statement("SELECT body FROM library ORDER BY rowid DESC")
    defer { sqlite3_finalize(p) }
    var result = [Record]()
    while true {
      switch sqlite3_step(p) {
      case SQLITE_ROW: result.append(try JSONDecoder().decode(Record.self, from: read(p)).checked())
      case SQLITE_DONE: return result
      default: throw Problem("读取主题失败")
      }
    }
  }
  func insert(_ batch: ImportBatch) throws -> Int {
    try sql("BEGIN IMMEDIATE")
    do {
      var count = 0
      for r in batch.records {
        let p = try statement("INSERT OR IGNORE INTO library VALUES(?,?,?)")
        defer { sqlite3_finalize(p) }
        sqlite3_bind_text(p, 1, r.id, -1, transient)
        try bind(JSONEncoder().encode(r.checked()), p, 2)
        try bind(batch.original, p, 3)
        guard sqlite3_step(p) == SQLITE_DONE else { throw Problem("导入失败") }
        count += Int(sqlite3_changes(db))
      }
      try sql("COMMIT")
      return count
    } catch {
      try? sql("ROLLBACK")
      throw error
    }
  }
  // Preserve original files on rename, archive and pin. A removed demo
  // retains only a tombstone, so it does not return on the next launch.
  func saveTopic(_ r: Record) throws {
    let p = try statement(
      "INSERT INTO library(id,body) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body")
    defer { sqlite3_finalize(p) }
    sqlite3_bind_text(p, 1, r.id, -1, transient)
    try bind(JSONEncoder().encode(r.checked()), p, 2)
    guard sqlite3_step(p) == SQLITE_DONE else { throw Problem("无法保存主题") }
  }
  func remove(_ id: String, rawOnly: Bool = false) throws {
    let p = try statement(
      rawOnly ? "UPDATE library SET raw=NULL WHERE id=?" : "DELETE FROM library WHERE id=?")
    defer { sqlite3_finalize(p) }
    sqlite3_bind_text(p, 1, id, -1, transient)
    guard sqlite3_step(p) == SQLITE_DONE else { throw Problem("删除失败") }
  }
  func value(_ id: String, raw: Bool = false) throws -> Data? {
    let p = try statement(
      raw
        ? "SELECT raw FROM library WHERE id=? AND raw IS NOT NULL"
        : "SELECT body FROM layout WHERE id=?")
    defer { sqlite3_finalize(p) }
    sqlite3_bind_text(p, 1, id, -1, transient)
    return sqlite3_step(p) == SQLITE_ROW ? try read(p) : nil
  }
  func saveLayout(_ id: String, _ points: [String: CGPoint]) throws {
    let p = try statement("INSERT OR REPLACE INTO layout VALUES(?,?)")
    defer { sqlite3_finalize(p) }
    sqlite3_bind_text(p, 1, id, -1, transient)
    try bind(JSONEncoder().encode(points), p, 2)
    guard sqlite3_step(p) == SQLITE_DONE else { throw Problem("无法保存布局") }
  }
}

struct Receipt: Decodable, Equatable {
  let stage: String
  let pending: Int?
  let updatedAt: String?
  struct Revision: Decodable, Equatable {
    let id: String
    let revision: Int?
  }
  let topicsChanged: [Revision]?
  func report(_ records: [Record]) -> String {
    switch stage {
    case "failed": return "最近一轮整理失败，请检查模型与用量"
    case "verified-native-publish":
      guard let changes = topicsChanged else { return "整理完成 · 未提供修订清单" }
      guard !changes.isEmpty else { return "整理完成 · 本轮没有主题变化" }
      let verified = changes.filter { change in
        guard let revision = change.revision else { return false }
        return records.contains {
          $0.visible && $0.harness == "deepseek-harness" && $0.id == change.id
            && ($0.revision ?? 0) >= revision
        }
      }
      return "已读到本轮修订 " + String(verified.count) + " / " + String(changes.count) + " 个主题"
    case "turn-start": return "正在对话"
    case "turn-ended", "session-disposed": return "等待下一轮对话"
    case "native-turn-queued", "processing": return "正在整理"
    case "listening-unverified": return "等待首次整理"
    case "stopped": return "插件已停止"
    case "not-connected": return "插件未连接"
    case "connection-changed": return "连接已变更，请重新验证"
    default: return "最近事件 " + stage
    }
  }
}

// Only read files produced by the legacy snapshot publisher. Keep the last
// valid version across partial writes, but remove it when the file disappears.
final class SnapshotReader {
  private var cache = [URL: (Date, Int, Record)]()
  func scan(_ home: URL) throws -> ([Record], Receipt?, Int) {
    let dir = home.appendingPathComponent("IdeaLoom")
    let keys: [URLResourceKey] = [
      .isRegularFileKey, .isSymbolicLinkKey, .contentModificationDateKey, .fileSizeKey,
    ]
    let files =
      FileManager.default.fileExists(atPath: dir.path)
      ? try FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: keys) : []
    var next = [URL: (Date, Int, Record)]()
    var errors = 0
    for url in files
    where url.lastPathComponent.range(
      of: "^(loom|workspace)-[0-9a-f]{24}[.]json$", options: .regularExpression) != nil
    {
      do {
        let v = try url.resourceValues(forKeys: Set(keys))
        guard v.isRegularFile == true, v.isSymbolicLink != true,
          let date = v.contentModificationDate,
          let size = v.fileSize, size <= 2_000_000
        else {
          errors += 1
          continue
        }
        if let old = cache[url], old.0 == date && old.1 == size {
          next[url] = old
          continue
        }
        let record = try JSONDecoder().decode(Record.self, from: Data(contentsOf: url)).checked()
        guard url.lastPathComponent.hasSuffix("-" + record.id + ".json"), record.id.count == 24
        else { throw Problem("标识不匹配") }
        next[url] = (date, size, record)
      } catch {
        errors += 1
        next[url] = cache[url]
      }
    }
    cache = next
    let status = home.appendingPathComponent(".idealoom/dsh-native-status.json")
    let receipt = try? JSONDecoder().decode(Receipt.self, from: Data(contentsOf: status))
    let sorted = next.values.map { $0.2 }.sorted {
      ($0.updatedAt ?? "", $0.id) > ($1.updatedAt ?? "", $1.id)
    }
    var ids = Set<String>()
    let unique = sorted.filter { ids.insert($0.id).inserted }
    return (unique, receipt, errors + sorted.count - unique.count)
  }
}
