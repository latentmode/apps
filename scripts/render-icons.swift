import AppKit

// The SVGs include the rounded tile. Leave the same outer margin as Flint.
let art = NSRect(x: 88, y: 88, width: 848, height: 848)

for app in ["chat", "agent", "scenes"] {
  let mark = NSImage(contentsOfFile: "public/assets/\(app).svg")!
  let icon = NSBitmapImageRep(
    bitmapDataPlanes: nil, pixelsWide: 1024, pixelsHigh: 1024, bitsPerSample: 8,
    samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
    bytesPerRow: 0, bitsPerPixel: 0)!
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: icon)!
  mark.draw(in: art)
  NSGraphicsContext.restoreGraphicsState()

  let file = URL(fileURLWithPath: "native/icons/\(app).png")
  try icon.representation(using: .png, properties: [:])!.write(to: file)
}
