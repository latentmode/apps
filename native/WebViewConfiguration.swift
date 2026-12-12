import Cocoa
import WebKit

extension WKWebViewConfiguration {
  /// Create a separate configuration for each app view and each browser tab.
  @MainActor static func latent() -> WKWebViewConfiguration {
    let config = WKWebViewConfiguration()
    // On macOS 27 the Writing Tools panel can abort the entire app in
    // NSRemoteView when WebKit reports an empty text range. Opt out before
    // WKWebView copies the configuration, leaving other OS versions alone.
    if #available(macOS 15.0, *), ProcessInfo.processInfo.operatingSystemVersion.majorVersion == 27,
      config.responds(to: NSSelectorFromString("setWritingToolsBehavior:"))
    {
      // WebKit's header hides this public property for our macOS 14 deployment target.
      config.setValue(NSWritingToolsBehavior.none.rawValue, forKey: "writingToolsBehavior")
    }
    return config
  }
}
