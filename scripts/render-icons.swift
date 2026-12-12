import AppKit

// Run from the repository root after replacing public/latent.svg.
// Keep a common silhouette and contrasting tiles for the three Dock icons.
let mark = NSImage(contentsOfFile: "public/latent.svg")!
let art = NSRect(x: 256, y: 256, width: 512, height: 512)
let tile = NSBezierPath(
  roundedRect: NSRect(x: 100, y: 100, width: 824, height: 824), xRadius: 184, yRadius: 184)
let backgrounds: [String: NSColor] = [
  "agent": NSColor(srgbRed: 0.985, green: 0.985, blue: 0.98, alpha: 1),
  "chat": NSColor(srgbRed: 0.09, green: 0.09, blue: 0.086, alpha: 1),
  "scenes": NSColor(srgbRed: 0.30, green: 0.22, blue: 0.48, alpha: 1),
]

for (app, background) in backgrounds {
  let icon = NSBitmapImageRep(
    bitmapDataPlanes: nil, pixelsWide: 1024, pixelsHigh: 1024, bitsPerSample: 8,
    samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
    bytesPerRow: 0, bitsPerPixel: 0)!
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: icon)!
  mark.draw(in: art)
  if app != "agent" {
    NSColor.white.setFill()
    art.fill(using: .sourceIn)
  }
  NSGraphicsContext.current!.compositingOperation = .destinationOver
  background.setFill()
  tile.fill()
  NSGraphicsContext.restoreGraphicsState()

  let file = URL(fileURLWithPath: "native/icons/\(app).png")
  try icon.representation(using: .png, properties: [:])!.write(to: file)
}
