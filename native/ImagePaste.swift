import Cocoa
import WebKit

/// WebKit may offer no files in a plain textarea for an image-only Mac pasteboard.
/// Only use this path on explicit Paste in the app view. Keep normal text and
/// file URL pastes on the responder chain, including pastes inside browser tabs.
@MainActor enum ImagePaste {
  static func png(from board: NSPasteboard) -> Data? {
    guard board.availableType(from: [.string, .fileURL]) == nil else { return nil }
    if let png = board.data(forType: .png) { return png }
    guard let tiff = board.data(forType: .tiff), let bitmap = NSBitmapImageRep(data: tiff)
    else { return nil }
    return bitmap.representation(using: .png, properties: [:])
  }

  static func insert(_ data: Data, into view: WKWebView, fallback: @escaping () -> Void) {
    view.callAsyncJavaScript(
      """
      const target = document.activeElement;
      if (!target?.matches('.composer textarea')) return false;
      return !target.dispatchEvent(new CustomEvent('latent-image-paste', {
        bubbles: true, cancelable: true, detail: png
      }));
      """, arguments: ["png": data.base64EncodedString()], in: nil, in: .page
    ) { result in
      if case .success(let handled) = result, handled as? Bool == true { return }
      fallback()
    }
  }
}
