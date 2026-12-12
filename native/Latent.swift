import Cocoa
import CryptoKit
import UniformTypeIdentifiers
import WebKit

@main @MainActor
final class Latent: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKScriptMessageHandler,
  WKUIDelegate, NSSplitViewDelegate
{
  private let surface = Bundle.main.object(forInfoDictionaryKey: "LatentSurface") as! String
  private var name: String { Bundle.main.object(forInfoDictionaryKey: "CFBundleName") as! String }
  private let origin = "http://127.0.0.1:3300"
  private let home = FileManager.default.homeDirectoryForCurrentUser
  private var window: NSWindow!
  private let split = NSSplitView()
  private var browser: Browser?
  private var content: WKWebView!
  private var process: Process?
  private let session: URLSession = {
    let config = URLSessionConfiguration.ephemeral
    config.connectionProxyDictionary = [:]
    config.timeoutIntervalForRequest = 1
    return URLSession(configuration: config)
  }()

  static func main() {
    let app = NSApplication.shared
    let delegate = Latent()
    app.delegate = delegate
    app.setActivationPolicy(.regular)
    withExtendedLifetime(delegate) { app.run() }
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    makeMenu()
    window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 1120, height: 760),
      styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
      backing: .buffered, defer: false)
    window.title = name
    window.titlebarAppearsTransparent = true
    window.titleVisibility = .hidden
    window.titlebarSeparatorStyle = .none
    window.isReleasedWhenClosed = false
    window.minSize = NSSize(width: 760, height: 530)
    window.appearance = NSAppearance(named: .darkAqua)
    window.center()
    window.setFrameAutosaveName(name)
    split.isVertical = true
    split.dividerStyle = .thin
    split.delegate = self
    window.contentView = split
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
    Task { await connect() }
  }
  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

  // Only hand off the credential after the localhost process proves possession of the file.
  private func authenticate() async -> String? {
    let nonce = UUID().uuidString
    guard
      let key = try? String(
        contentsOf: home.appendingPathComponent(".latent/runner.key"), encoding: .utf8),
      key.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil,
      let url = URL(string: origin + "/health?challenge=" + nonce),
      let (data, response) = try? await session.data(from: url), response.url == url,
      let json = try? JSONSerialization.jsonObject(with: data) as? [String: String]
    else { return nil }
    let proof = HMAC<SHA256>.authenticationCode(
      for: Data(("latent-launch:" + nonce).utf8),
      using: SymmetricKey(data: Data(key.utf8))
    ).map { String(format: "%02x", $0) }.joined()
    return json["proof"] == proof ? key : nil
  }
  private func startRunner() throws {
    let path = [home.path + "/.bun/bin/bun", "/opt/homebrew/bin/bun", "/usr/local/bin/bun"]
      .first(where: FileManager.default.isExecutableFile(atPath:))
    guard let path, let resources = Bundle.main.resourceURL else {
      throw CocoaError(.fileNoSuchFile)
    }
    let p = Process()
    p.executableURL = URL(fileURLWithPath: path)
    p.arguments = [
      resources.appendingPathComponent("runner.js").path,
      resources.appendingPathComponent("dist").path,
    ]
    p.currentDirectoryURL = resources
    p.standardInput = FileHandle.nullDevice
    p.standardOutput = FileHandle.nullDevice
    p.standardError = FileHandle.nullDevice
    try p.run()
    process = p
  }
  private func connect() async {
    var key = await authenticate()
    if key == nil {
      do { try startRunner() } catch {
        errorPanel("Install Bun or run the local runner from the Latent project.")
        return
      }
      for _ in 0..<40 {
        try? await Task.sleep(nanoseconds: 125_000_000)
        key = await authenticate()
        if key != nil { break }
      }
    }
    guard let key else {
      errorPanel("The local runner couldn’t start or be verified. Check port 3300 on this Mac.")
      return
    }
    let config = WKWebViewConfiguration()
    config.userContentController.add(self, name: "latent")
    let initScript =
      "if (location.origin === '\(origin)') sessionStorage.setItem('access','\(key)')"
    config.userContentController.addUserScript(
      WKUserScript(source: initScript, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    content = WKWebView(frame: split.bounds, configuration: config)
    content.navigationDelegate = self
    content.uiDelegate = self
    split.addArrangedSubview(content)
    split.adjustSubviews()
    content.load(URLRequest(url: URL(string: origin + "/" + surface)!))
    window.makeFirstResponder(content)
  }
  private func errorPanel(_ message: String) {
    let panel = NSAlert()
    panel.messageText = name
    panel.informativeText = message
    panel.runModal()
    NSApp.terminate(nil)
  }
  private func trusted(_ url: URL?) -> Bool {
    url?.absoluteString == origin + "/" + surface
  }
  func webView(
    _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    decisionHandler(
      action.targetFrame?.isMainFrame == true && trusted(action.request.url) ? .allow : .cancel)
  }
  func webView(
    _ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
    initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void
  ) {
    guard frame.isMainFrame && trusted(webView.url) else {
      completionHandler(nil)
      return
    }
    let panel = NSOpenPanel()
    panel.canChooseDirectories = false
    panel.beginSheetModal(for: window) { result in
      completionHandler(result == .OK ? panel.urls : nil)
    }
  }
  func userContentController(
    _ controller: WKUserContentController, didReceive message: WKScriptMessage
  ) {
    guard message.webView === content, message.frameInfo.isMainFrame, trusted(content.url),
      let data = message.body as? [String: String]
    else { return }
    switch data["action"] {
    case "theme":
      window.appearance = NSAppearance(named: data["theme"] == "dark" ? .darkAqua : .aqua)
    case "browser":
      if let link = data["url"], let url = URL(string: link) {
        showBrowser().open(url)
      } else if let browser {
        browser.closeBrowser()
      } else {
        focusAddress()
      }
    case "folder":
      let panel = NSOpenPanel()
      panel.canChooseFiles = false
      panel.canChooseDirectories = true
      panel.beginSheetModal(for: window) { [weak self] result in
        guard result == .OK, let path = panel.url?.path else { return }
        self?.content.callAsyncJavaScript(
          "window.latentFolder?.(path)", arguments: ["path": path], in: nil, in: .page,
          completionHandler: nil)
      }
    case "export":
      guard let text = data["text"] else { return }
      let panel = NSSavePanel()
      panel.nameFieldStringValue =
        (data["name"] ?? "Story").replacingOccurrences(of: "/", with: "-") + ".md"
      panel.beginSheetModal(for: window) { result in
        guard result == .OK, let file = panel.url else { return }
        do { try text.write(to: file, atomically: true, encoding: .utf8) } catch {
          NSApp.presentError(error)
        }
      }
    default: break
    }
  }

  private func showBrowser() -> Browser {
    if let browser { return browser }
    let browser = Browser(frame: split.bounds)
    browser.dismiss = { [weak self] in
      guard let self, let pane = self.browser else { return }
      pane.removeFromSuperview()
      self.browser = nil
      self.split.adjustSubviews()
      self.window.makeFirstResponder(self.content)
    }
    self.browser = browser
    split.addArrangedSubview(browser)
    split.setPosition(floor(split.bounds.width * 0.56), ofDividerAt: 0)
    return browser
  }
  func splitView(
    _ splitView: NSSplitView, constrainMinCoordinate proposed: CGFloat, ofSubviewAt index: Int
  ) -> CGFloat { 390 }
  func splitView(
    _ splitView: NSSplitView, constrainMaxCoordinate proposed: CGFloat, ofSubviewAt index: Int
  ) -> CGFloat {
    splitView.bounds.width - 335
  }
  @objc private func focusAddress() {
    guard content != nil else { return }
    showBrowser().address.selectText(nil)
  }
  @objc private func command(_ sender: NSMenuItem) {
    guard let key = sender.representedObject as? String else { return }
    window.makeFirstResponder(content)
    content?.callAsyncJavaScript(
      "window.dispatchEvent(new KeyboardEvent('keydown',{key,metaKey:true}))",
      arguments: ["key": key], in: nil, in: .page, completionHandler: nil)
  }
  @objc private func openInBrowser() {
    guard let content, trusted(content.url) else { return }
    content.callAsyncJavaScript(
      """
      const reply = await fetch('/api/ticket', {
        method:'POST', redirect:'error', body:'{}',
        headers:{Authorization:'Bearer '+sessionStorage.getItem('access'), 'Content-Type':'application/json'}
      })
      return (await reply.json()).key
      """, arguments: [:], in: nil, in: .page
    ) { [weak self] value in
      guard let self, case .success(let raw) = value, let ticket = raw as? String,
        ticket.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil,
        let url = URL(string: self.origin + "/" + self.surface + "#ticket=" + ticket)
      else {
        NSSound.beep()
        return
      }
      NSWorkspace.shared.open(url)
    }
  }
  @objc private func reloadPage() {
    if let browser, let view = window.firstResponder as? NSView, view.isDescendant(of: browser) {
      browser.reload()
    } else {
      content?.reload()
    }
  }
  private func makeMenu() {
    let bar = NSMenu()
    func menu(_ title: String) -> NSMenu {
      let item = NSMenuItem()
      bar.addItem(item)
      let menu = NSMenu(title: title)
      item.submenu = menu
      return menu
    }
    func shortcut(_ menu: NSMenu, _ title: String, _ key: String) {
      let item = menu.addItem(withTitle: title, action: #selector(command(_:)), keyEquivalent: key)
      item.target = self
      item.representedObject = key
    }
    let app = menu(name)
    shortcut(app, "Settings…", ",")
    app.addItem(.separator())
    app.addItem(
      withTitle: "Hide " + name, action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
    app.addItem(
      withTitle: "Quit " + name, action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    let file = menu("File")
    let newTitle = ["chat": "New Chat", "agent": "New Task", "scenes": "New Story"]
    shortcut(file, newTitle[surface] ?? "New", "n")
    file.addItem(
      withTitle: "Open in Default Browser", action: #selector(openInBrowser), keyEquivalent: ""
    ).target = self
    file.addItem(
      withTitle: "Close Window", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
    let edit = menu("Edit")
    for (title, action, key) in [
      ("Undo", "undo:", "z"), ("Redo", "redo:", "Z"), ("Cut", "cut:", "x"),
      ("Copy", "copy:", "c"), ("Paste", "paste:", "v"), ("Select All", "selectAll:", "a"),
    ] {
      edit.addItem(withTitle: title, action: Selector(action), keyEquivalent: key)
    }
    let view = menu("View")
    shortcut(view, "Search", "k")
    shortcut(view, "Toggle Sidebar", "b")
    view.addItem(withTitle: "Open Location…", action: #selector(focusAddress), keyEquivalent: "l")
      .target = self
    view.addItem(withTitle: "Reload", action: #selector(reloadPage), keyEquivalent: "r").target =
      self
    let windows = menu("Window")
    windows.addItem(
      withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
    windows.addItem(
      withTitle: "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
    NSApp.windowsMenu = windows
    NSApp.mainMenu = bar
  }
}
