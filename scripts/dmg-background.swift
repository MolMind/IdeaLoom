import AppKit

// Dimensions are Finder points. The background and the icon coordinates in
// dmg-settings.py share the same origin at the top left of the content area.
let out = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
let wordmark = NSImage(contentsOfFile: "resources/installer-wordmark.svg")!
let size = NSSize(width: 680, height: 416)
func color(_ rgb: Int, _ opacity: CGFloat = 1) -> NSColor {
    NSColor(srgbRed: CGFloat((rgb >> 16) & 255)/255, green: CGFloat((rgb >> 8) & 255)/255,
            blue: CGFloat(rgb & 255)/255, alpha: opacity)
}
func label(_ text: String, _ y: CGFloat, _ font: NSFont, _ tint: NSColor) {
    let line = NSAttributedString(string: text, attributes: [.font: font, .foregroundColor: tint])
    line.draw(at: CGPoint(x: (size.width-line.size().width)/2, y: y))
}
func draw(scale: Int) -> NSBitmapImageRep {
    let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width)*scale,
        pixelsHigh: Int(size.height)*scale, bitsPerSample: 8, samplesPerPixel: 4,
        hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    let c = NSGraphicsContext(bitmapImageRep: bitmap)!.cgContext
    NSGraphicsContext.saveGraphicsState()
    defer { NSGraphicsContext.restoreGraphicsState() }
    c.scaleBy(x: CGFloat(scale), y: CGFloat(scale))
    c.translateBy(x: 0, y: size.height)
    c.scaleBy(x: 1, y: -1)
    NSGraphicsContext.current = NSGraphicsContext(cgContext: c, flipped: true)
    c.setFillColor(color(0xfdfcff).cgColor)
    c.fill(CGRect(origin: .zero, size: size))
    func wash(_ center: CGPoint, radius: CGFloat, tint: Int, strength: CGFloat) {
        let colors = [color(tint, strength).cgColor, color(tint, 0).cgColor] as CFArray
        let gradient = CGGradient(colorsSpace: CGColorSpace(name: CGColorSpace.sRGB), colors: colors, locations: [0, 1])!
        c.drawRadialGradient(gradient, startCenter: center, startRadius: 0, endCenter: center, endRadius: radius, options: [])
    }
    wash(CGPoint(x: 0, y: 416), radius: 325, tint: 0xc6b0ff, strength: 0.49)
    wash(CGPoint(x: 688, y: 380), radius: 310, tint: 0xb5c8ff, strength: 0.52)
    wash(CGPoint(x: 320, y: -74), radius: 250, tint: 0xd9ceff, strength: 0.46)
    for x in stride(from: 10, through: 680, by: 20) {
        for y in stride(from: 8, through: 416, by: 20) {
            let fade = min(1, max(0, (abs(CGFloat(x-340))-80)/200))
            c.setFillColor(color(0x8574ba, 0.14 * fade).cgColor)
            c.fillEllipse(in: CGRect(x: CGFloat(x)-0.8, y: CGFloat(y)-0.8, width: 1.6, height: 1.6))
        }
    }
    c.setLineCap(.round)
    c.setLineJoin(.round)
    // The two strands meet below the instructions, leaving the drag path open.
    for i in 0...13 {
        let a = CGFloat(i)
        c.setStrokeColor(color(i < 7 ? 0x8654ed : 0x536ce5, 0.18).cgColor)
        c.setLineWidth(0.85)
        c.move(to: CGPoint(x: -10, y: 264+6*a))
        c.addCurve(to: CGPoint(x: 332, y: 398+a*2.2), control1: CGPoint(x: 115, y: 292+12*a), control2: CGPoint(x: 85+a*6, y: 455-a*4))
        c.addCurve(to: CGPoint(x: 695, y: 341-6*a), control1: CGPoint(x: 490-a*4, y: 356+7*a), control2: CGPoint(x: 583, y: 425-8*a))
        c.strokePath()
    }
    func star(_ x: CGFloat, _ y: CGFloat, _ r: CGFloat, _ tint: Int) {
        c.setFillColor(color(tint).cgColor)
        c.move(to: CGPoint(x: x, y: y-r))
        for (dx, dy) in [(0.82, 0.0), (0, 1), (-0.82, 0), (0, -1)] {
            c.addQuadCurve(to: CGPoint(x: x+dx*r, y: y+dy*r), control: CGPoint(x: x, y: y))
        }
        c.fillPath()
    }
    star(221, 70, 10, 0x9381ef)
    star(453, 42, 12, 0x7556da)
    star(467, 54, 5, 0x9789ec)
    star(92, 336, 8, 0x866fd2)
    star(592, 364, 8, 0x7c89ed)
    wordmark.draw(in: NSRect(x: 250, y: 37, width: 180, height: 54),
                  from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
    for x in [172, 508] {
        let center = CGPoint(x: x, y: 188)
        wash(center, radius: 110, tint: 0xafa5fa, strength: 0.25)
        c.setStrokeColor(color(0xa493e8, 0.46).cgColor)
        c.setLineWidth(1)
        c.setLineDash(phase: 0, lengths: [1.2, 5])
        c.addArc(center: center, radius: 72, startAngle: .pi*0.76, endAngle: .pi*2.24, clockwise: false)
        c.strokePath()
    }
    c.setLineDash(phase: 0, lengths: [])
    c.setStrokeColor(color(0x7257d9).cgColor)
    c.setLineWidth(3.8)
    c.move(to: CGPoint(x: 285, y: 197))
    c.addCurve(to: CGPoint(x: 395, y: 185), control1: CGPoint(x: 320, y: 198), control2: CGPoint(x: 324, y: 154))
    c.strokePath()
    c.move(to: CGPoint(x: 381, y: 166))
    c.addQuadCurve(to: CGPoint(x: 397, y: 186), control: CGPoint(x: 390, y: 178))
    c.addQuadCurve(to: CGPoint(x: 372, y: 195), control: CGPoint(x: 382, y: 190))
    c.strokePath()
    label("Drag IdeaLoom to Applications", 309, .systemFont(ofSize: 19, weight: .semibold), color(0x302851))
    label("将 IdeaLoom 拖入「应用程序」文件夹", 340, .systemFont(ofSize: 14, weight: .medium), color(0x726987))
    c.flush()
    bitmap.size = size
    return bitmap
}

// Preserve both representations at the same logical size on Retina displays.
let images = [draw(scale: 1), draw(scale: 2)]
let data = NSBitmapImageRep.representationOfImageReps(in: images, using: .tiff,
    properties: [.compressionMethod: NSBitmapImageRep.TIFFCompression.lzw.rawValue])!
try data.write(to: out.appendingPathComponent("art.tiff"))
