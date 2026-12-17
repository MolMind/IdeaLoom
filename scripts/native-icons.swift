// Build the desktop resources from the same SVG paths used by the native application.
import AppKit

let resources = URL(fileURLWithPath: CommandLine.arguments[1])
let icons = resources.appendingPathComponent("Icons")
let iconset = resources.deletingLastPathComponent().deletingLastPathComponent()
  .deletingLastPathComponent().appendingPathComponent("AppIcon.iconset")
for folder in [icons, iconset] {
  try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
}

func render(_ svg: String, _ size: Int, _ target: URL) throws {
  let source = svg.replacingOccurrences(of: "currentColor", with: "#202328")
  guard let image = NSImage(data: Data(source.utf8)),
    let bitmap = NSBitmapImageRep(
      bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size, bitsPerSample: 8,
      samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
      bytesPerRow: 0, bitsPerPixel: 0)
  else { fatalError(target.path) }
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
  image.draw(in: NSRect(x: 0, y: 0, width: size, height: size))
  NSGraphicsContext.restoreGraphicsState()
  try bitmap.representation(using: .png, properties: [:])!.write(to: target)
}
let sprite = try String(contentsOfFile: "resources/tabler-icons.svg", encoding: .utf8)
let license = sprite.components(separatedBy: "<!--")[1].components(separatedBy: "-->")[0]
try license.write(
  to: icons.appendingPathComponent("Tabler-LICENSE.txt"), atomically: true, encoding: .utf8)
for symbol in sprite.components(separatedBy: "<symbol id=\"").dropFirst() {
  let name = String(symbol.prefix(while: { $0 != "\"" }))
  let parts = symbol.components(separatedBy: "</symbol>")[0]
  let body = String(parts.drop(while: { $0 != ">" }).dropFirst())
  let svg = """
    <svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 24 24" fill="none" stroke="#202328" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">\(body)</svg>
    """
  try render(svg, 96, icons.appendingPathComponent(name + ".png"))
}
for name in ["idealoom", "deepseek", "codex", "grok-build", "claude-code"] {
  let source = try String(contentsOfFile: "resources/" + name + ".svg", encoding: .utf8)
  try render(source, 128, icons.appendingPathComponent(name + ".png"))
  if name == "idealoom" {
    for width in [16, 32, 128, 256, 512] {
      for scale in [1, 2] {
        let suffix = scale == 1 ? "" : "@2x"
        try render(
          source, width * scale,
          iconset.appendingPathComponent("icon_\(width)x\(width)\(suffix).png"))
      }
    }
  }
}
