import Foundation

struct Change: Codable {
  let topic: String, revision: Int, changed: String, previous: String, current: String,
    reason: String?
  func summary(_ text: String) -> String {
    let object = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any]
    return object?["summary"] as? String ?? text
  }
}
struct Position: Codable {
  let x: Int, y: Int
  var point: CGPoint? {
    guard (-1_000_000...1_000_000).contains(x), (-1_000_000...1_000_000).contains(y) else {
      return nil
    }
    return CGPoint(x: x, y: y)
  }
}

// The JS exporter hashes JSON.stringify of the original array(s). Preserve
// field order and string escapes by extracting exactly the compact export bytes.
struct LegacyBackup: Decodable {
  let format: String, records: [Record], history: [Change]?, suggestionsEnabled: Bool?,
    sha256: String
  func restore(_ bytes: Data, name: String) throws -> ImportBatch {
    let invalid = Problem("旧版备份格式或摘要无效，请使用未经编辑的原始导出文件")
    guard ["idealoom-graph-v1", "idealoom-graph-v2", "idealoom-graph-v3"].contains(format),
      sha256.utf8.count == 64
    else { throw invalid }
    var cursor = 0
    func consume(_ text: String) throws {
      guard bytes[cursor...].starts(with: text.utf8) else { throw invalid }
      cursor += text.utf8.count
    }
    func array() throws -> Data {
      let start = cursor
      try consume("[")
      var quoted = false
      var escaped = false
      var depth = 1
      while cursor < bytes.count {
        let c = bytes[cursor]
        cursor += 1
        if escaped {
          escaped = false
          continue
        }
        if quoted && c == 92 {
          escaped = true
          continue
        }
        if c == 34 {
          quoted.toggle()
          continue
        }
        if quoted { continue }
        if c == 91 { depth += 1 }
        if c == 93 { depth -= 1 }
        if depth == 0 { return bytes.subdata(in: start..<cursor) }
      }
      throw invalid
    }
    try consume("{\"format\":\"\(format)\",\"records\":")
    var data = try array()
    if !format.hasSuffix("v1") {
      try consume(",\"history\":")
      data = Data([91]) + data + Data([44])
      data.append(try array())
      if format.hasSuffix("v3") {
        guard let enabled = suggestionsEnabled else { throw invalid }
        try consume(",\"suggestionsEnabled\":\(enabled)")
        data.append(Data(",\(enabled)".utf8))
      }
      data.append(93)
    }
    try consume(",\"sha256\":\"\(sha256)\"}")
    guard cursor == bytes.count, digest(data) == sha256 else { throw invalid }
    let ids = Set(records.map(\.id))
    let changes = history ?? []
    guard ids.count == records.count, changes.allSatisfy({ ids.contains($0.topic) }) else {
      throw invalid
    }
    let grouped = Dictionary(grouping: changes, by: \.topic)
    let items = try records.filter(\.visible).map { record -> Record in
      var copy = try record.checked()
      copy.history = grouped[record.id]
      copy.status = nil
      copy.tokenUsage = nil
      return copy
    }
    guard !items.isEmpty else { throw Problem("备份里没有可恢复的主题") }
    return ImportBatch(records: items, name: name, skipped: records.count - items.count)
  }
}
