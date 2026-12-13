import Cocoa
import CryptoKit
import QuartzCore
import UniformTypeIdentifiers
import WebKit

@main @MainActor
final class Latent: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKScriptMessageHandler,
  WKUIDelegate, NSSplitViewDelegate, WKScriptMessageHandlerWithReply
{
  private let surface = Bundle.main.object(forInfoDictionaryKey: "LatentSurface") as! String
  private var name: String { Bundle.main.object(forInfoDictionaryKey: "CFBundleName") as! String }
  private let origin = "http://127.0.0.1:3300"
  private let home = FileManager.default.homeDirectoryForCurrentUser
  private var window: NSWindow!
  private let split = NSSplitView()
  private var browser: Browser?
  private var closingBrowser: Browser?
  private var animatingBrowser = false
  private var browserAnimationToken = 0
  private var lastBrowserDivider: CGFloat?
  private var browserSession = ""
  private var tabs: [String: BrowserTabs] = [:]
  private var browserTabs: BrowserTabs {
    if let group = tabs[browserSession] { return group }
    let group = BrowserTabs()
    group.changed = { [weak self, weak group] in
      guard let self, let group, self.tabs[self.browserSession] === group else { return }
      self.display(group.visible)
    }
    tabs[browserSession] = group
    return group
  }
  private var content: WKWebView!
  private var process: Process?
  private lazy var updater = UpdateController(surface: surface)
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
    updater.onChange = { [weak self] state in self?.pushUpdateState(state) }
    updater.onNotice = { [weak self] message in self?.pushNotice(message) }
    updater.start()
    Task { await connect() }
  }
  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
  func applicationWillTerminate(_ notification: Notification) {
    updater.applyStagedOnQuitIfNeeded()
  }

  // Only hand off the credential after the localhost process proves possession of the file.
  private func authenticate() async -> (key: String, appVersion: String?)? {
    let nonce = UUID().uuidString
    guard
      let key = try? String(
        contentsOf: home.appendingPathComponent(".latent/runner.key"), encoding: .utf8),
      key.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil,
      let url = URL(string: origin + "/health?challenge=" + nonce),
      let (data, response) = try? await session.data(from: url), response.url == url,
      let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      let proofValue = json["proof"] as? String
    else { return nil }
    let proof = HMAC<SHA256>.authenticationCode(
      for: Data(("latent-launch:" + nonce).utf8),
      using: SymmetricKey(data: Data(key.utf8))
    ).map { String(format: "%02x", $0) }.joined()
    guard proofValue == proof else { return nil }
    return (key: key, appVersion: json["appVersion"] as? String)
  }
  private func stopOlderRunner(key: String, runnerVersion: String?) async -> Bool {
    guard let url = URL(string: origin + "/api/shutdown") else { return false }
    var req = URLRequest(url: url)
    req.httpMethod = "POST"
    req.setValue("Bearer " + key, forHTTPHeaderField: "Authorization")
    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    req.httpBody = Data("{}".utf8)
    if let (data, response) = try? await session.data(for: req),
      let http = response as? HTTPURLResponse
    {
      if http.statusCode == 200,
        let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
        json["ok"] as? Bool == true
      {
        return true
      }
      // Runners built before 0.1.17 lacked /api/shutdown and appVersion.
      if http.statusCode == 404 && runnerVersion == nil {
        _ = try? LatentUpdater.runTool("/usr/bin/pkill", ["-x", "LatentRunner"])
        return true
      }
    }
    return false
  }
  private func startRunner() throws {
    guard let runner = Bundle.main.url(forAuxiliaryExecutable: "LatentRunner"),
      let resources = Bundle.main.resourceURL
    else {
      throw CocoaError(.fileNoSuchFile)
    }
    let p = Process()
    p.executableURL = runner
    p.arguments = [resources.appendingPathComponent("dist").path]
    p.currentDirectoryURL = resources
    var env = ProcessInfo.processInfo.environment
    let existingNoProxy = env["NO_PROXY"] ?? env["no_proxy"] ?? ""
    let loopback = ["127.0.0.1", "localhost", "::1"]
    let parts = existingNoProxy.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    let merged = (parts + loopback.filter { !parts.contains($0) }).joined(separator: ",")
    env["NO_PROXY"] = merged
    env["no_proxy"] = merged
    p.environment = env
    p.standardInput = FileHandle.nullDevice
    p.standardOutput = FileHandle.nullDevice
    p.standardError = FileHandle.nullDevice
    try p.run()
    process = p
  }
  private func connect() async {
    var auth = await authenticate()
    let bundleVersion = LatentUpdater.resolveCurrentVersion()
    if let existing = auth,
      LatentUpdater.isVersion(bundleVersion, newerThan: existing.appVersion ?? "0.0.0")
    {
      if await stopOlderRunner(key: existing.key, runnerVersion: existing.appVersion) {
        for _ in 0..<24 {
          try? await Task.sleep(nanoseconds: 100_000_000)
          if await authenticate() == nil { break }
        }
        auth = await authenticate()
      }
    }
    if auth == nil {
      do { try startRunner() } catch {
        errorPanel("The bundled runner couldn’t start. Reinstall \(name) and try again.")
        return
      }
      for _ in 0..<40 {
        try? await Task.sleep(nanoseconds: 125_000_000)
        auth = await authenticate()
        if auth != nil { break }
      }
    }
    guard let key = auth?.key else {
      errorPanel("The local runner couldn’t start or be verified. Check port 3300 on this Mac.")
      return
    }
    let config = WKWebViewConfiguration.latent()
    config.userContentController.add(self, name: "latent")
    if surface == "agent" {
      config.userContentController.addScriptMessageHandler(
        self, contentWorld: .page, name: "agentPane")
    }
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
  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    guard webView === content, trusted(webView.url) else { return }
    pushUpdateState(updater.state)
  }
  private func pushUpdateState(_ state: UpdateState) {
    guard let content, trusted(content.url),
      let data = try? JSONEncoder().encode(state),
      let json = String(data: data, encoding: .utf8)
    else { return }
    content.callAsyncJavaScript(
      "window.latentUpdate?.(JSON.parse(json))", arguments: ["json": json], in: nil, in: .page,
      completionHandler: nil)
  }
  private func pushNotice(_ message: String) {
    guard let content, trusted(content.url) else { return }
    content.callAsyncJavaScript(
      "window.latentNotice?.(message)", arguments: ["message": message], in: nil, in: .page,
      completionHandler: nil)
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
    case "browserForget":
      guard surface == "agent", let session = data["session"] else { return }
      tabs.removeValue(forKey: session)?.dispose()
      if session == browserSession { display(nil) }
    case "browserSession":
      guard surface == "agent", let session = data["session"], session != browserSession else {
        return
      }
      if let previous = data["previous"], previous == browserSession, previous.hasPrefix("draft:"),
        tabs[session] == nil
      {
        tabs[session] = tabs.removeValue(forKey: previous)
      }
      browserSession = session
      display(tabs[session]?.visible)
    case "theme":
      window.appearance = NSAppearance(named: data["theme"] == "dark" ? .darkAqua : .aqua)
    case "updateState":
      pushUpdateState(updater.state)
    case "checkForUpdates":
      updater.checkForUpdates(userInitiated: true)
    case "installUpdate":
      updater.installOrRestart()
    case "setAutoUpdate":
      updater.setAutoUpdate(data["value"] == "true")
    case "openReleaseNotes":
      updater.openReleaseNotes()
    case "browser":
      if let link = data["url"], let url = URL(string: link) {
        if Browser.allowed(url), browserTabs.add(url) == nil { NSSound.beep() }
      } else if browser != nil {
        browserTabs.hide()
      } else {
        focusAddress()
      }
    case "folder":
      let panel = NSOpenPanel()
      panel.canChooseFiles = false
      panel.canChooseDirectories = true
      panel.canCreateDirectories = true
      panel.prompt = "Choose Folder"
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

  private func focusBrowser(_ pane: Browser) {
    if pane.page.isHidden {
      pane.address.selectText(nil)
    } else {
      window.makeFirstResponder(pane.page)
    }
  }

  private func display(_ pane: Browser?) {
    guard browser !== pane else {
      pane?.updateTabs()
      return
    }
    let reduceMotion = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    let previous = browser
    browserAnimationToken += 1
    let token = browserAnimationToken

    if previous == nil, let pane {
      let width = split.bounds.width
      let preferred = lastBrowserDivider ?? floor(width * 0.56)
      let target = max(390, min(preferred, max(390, width - 335)))
      var startDivider = width
      if let closing = closingBrowser {
        startDivider = closing.frame.minX
        if closing !== pane {
          closing.removeFromSuperview()
          closing.alphaValue = 1
        }
        closingBrowser = nil
      }
      browser = pane
      pane.wantsLayer = true
      if pane.superview !== split {
        split.addArrangedSubview(pane)
      }
      pane.updateTabs()
      if reduceMotion || width <= 420 {
        animatingBrowser = false
        pane.alphaValue = 1
        split.adjustSubviews()
        split.setPosition(target, ofDividerAt: 0)
        focusBrowser(pane)
        return
      }
      animatingBrowser = true
      split.adjustSubviews()
      split.setPosition(startDivider, ofDividerAt: 0)
      if startDivider >= width - 2 {
        pane.alphaValue = 0
      }
      split.layoutSubtreeIfNeeded()
      focusBrowser(pane)
      NSAnimationContext.runAnimationGroup(
        { ctx in
          ctx.duration = 0.24
          ctx.timingFunction = CAMediaTimingFunction(controlPoints: 0.16, 1.0, 0.3, 1.0)
          ctx.allowsImplicitAnimation = true
          split.animator().setPosition(target, ofDividerAt: 0)
          pane.animator().alphaValue = 1
        },
        completionHandler: { [weak self, weak pane] in
          Task { @MainActor in
            guard let self, self.browserAnimationToken == token, let pane else { return }
            self.animatingBrowser = false
            pane.alphaValue = 1
            self.split.setPosition(target, ofDividerAt: 0)
          }
        })
      return
    }

    if let old = previous, pane == nil {
      let width = split.bounds.width
      let currentDivider = old.frame.minX
      if currentDivider >= 390 && currentDivider <= width - 335 {
        lastBrowserDivider = currentDivider
      }
      browser = nil
      window.makeFirstResponder(content)
      if reduceMotion || width <= 420 {
        animatingBrowser = false
        old.removeFromSuperview()
        old.alphaValue = 1
        closingBrowser = nil
        split.adjustSubviews()
        return
      }
      closingBrowser = old
      animatingBrowser = true
      old.wantsLayer = true
      NSAnimationContext.runAnimationGroup(
        { ctx in
          ctx.duration = 0.20
          ctx.timingFunction = CAMediaTimingFunction(controlPoints: 0.22, 1.0, 0.36, 1.0)
          ctx.allowsImplicitAnimation = true
          split.animator().setPosition(width, ofDividerAt: 0)
          old.animator().alphaValue = 0
        },
        completionHandler: { [weak self, weak old] in
          Task { @MainActor in
            guard let self, self.browserAnimationToken == token else { return }
            old?.removeFromSuperview()
            old?.alphaValue = 1
            self.closingBrowser = nil
            self.animatingBrowser = false
            self.split.adjustSubviews()
          }
        })
      return
    }

    if let old = previous, let pane {
      if let closing = closingBrowser, closing !== old {
        closing.removeFromSuperview()
        closing.alphaValue = 1
        closingBrowser = nil
      }
      let divider = old.frame.minX
      if divider >= 390 && divider <= split.bounds.width - 335 {
        lastBrowserDivider = divider
      }
      animatingBrowser = false
      old.removeFromSuperview()
      old.alphaValue = 1
      browser = pane
      pane.wantsLayer = true
      split.addArrangedSubview(pane)
      split.adjustSubviews()
      split.setPosition(divider, ofDividerAt: 0)
      pane.updateTabs()
      if !reduceMotion {
        pane.page.wantsLayer = true
        pane.page.alphaValue = 0.92
        NSAnimationContext.runAnimationGroup { ctx in
          ctx.duration = 0.14
          ctx.timingFunction = CAMediaTimingFunction(controlPoints: 0.16, 1.0, 0.3, 1.0)
          ctx.allowsImplicitAnimation = true
          pane.page.animator().alphaValue = 1
        }
      }
      focusBrowser(pane)
    }
  }

  // Only the authenticated Agent UI has this message handler. The inspected
  // page lives in a separate WKWebView, with no handlers or runner credential.
  func userContentController(
    _ controller: WKUserContentController, didReceive message: WKScriptMessage,
    replyHandler: @escaping (Any?, String?) -> Void
  ) {
    guard surface == "agent", message.name == "agentPane", message.webView === content,
      message.frameInfo.isMainFrame, trusted(content.url),
      let args = message.body as? [String: String], let session = args["session"],
      session == browserSession,
      !session.isEmpty, let op = args["action"]
    else {
      replyHandler(nil, "This desktop chat is no longer attached.")
      return
    }
    let group = browserTabs.tabs
    if op == "tabs.list" {
      replyHandler(
        Browser.encode(
          group.map { tab in
            var info = tab.info
            if tab === browser { info["active"] = "true" }
            return info
          }), nil)
      return
    }
    let pane: Browser
    if op == "tabs.open", let value = args["url"], let url = URL(string: value),
      Browser.allowed(url)
    {
      guard let created = browserTabs.add(url) else {
        replyHandler(nil, "Close a browser tab first.")
        return
      }
      pane = created
    } else {
      guard let selected = group.first(where: { $0.tabID == args["tabID"] }) else {
        replyHandler(nil, "Tab unavailable. Call tabs.list in the current chat.")
        return
      }
      pane = selected
      if op == "inspect" {
        replyHandler(Browser.encode(pane.info), nil)
        return
      }
      guard pane.documentID == args["documentID"] else {
        replyHandler(nil, "The page changed. Inspect the tab again.")
        return
      }
      if op == "tabs.close" {
        browserTabs.close(pane)
        replyHandler("Closed", nil)
        return
      }
      if op == "tabs.focus" {
        browserTabs.select(pane)
        replyHandler(Browser.encode(pane.info), nil)
        return
      }
    }
    Task { @MainActor in
      do {
        guard session == browserSession, tabs[session]?.tabs.contains(pane) == true else {
          throw PaneError.detached
        }
        let result = try await pane.performAgentAction(args)
        guard session == browserSession, tabs[session]?.tabs.contains(pane) == true else {
          throw PaneError.detached
        }
        replyHandler(result, nil)
      } catch {
        replyHandler(nil, String(error.localizedDescription.prefix(400)))
      }
    }
  }
  func splitView(
    _ splitView: NSSplitView, constrainMinCoordinate proposed: CGFloat, ofSubviewAt index: Int
  ) -> CGFloat { 390 }
  func splitView(
    _ splitView: NSSplitView, constrainMaxCoordinate proposed: CGFloat, ofSubviewAt index: Int
  ) -> CGFloat {
    animatingBrowser ? splitView.bounds.width : splitView.bounds.width - 335
  }
  func splitViewDidResizeSubviews(_ notification: Notification) {
    guard !animatingBrowser, let browser, browser.superview === split else { return }
    let pos = browser.frame.minX
    if pos >= 390 && pos <= split.bounds.width - 335 {
      lastBrowserDivider = pos
    }
  }
  @objc private func focusAddress() {
    guard content != nil else { return }
    if let selected = browserTabs.selected {
      browserTabs.select(selected)
      selected.address.selectText(nil)
    } else {
      newBrowserTab()
    }
  }
  @objc private func newBrowserTab() {
    guard content != nil else { return }
    if browserTabs.add() == nil { NSSound.beep() }
  }
  @objc private func closeTabOrWindow() {
    if let browser { browserTabs.close(browser) } else { window.performClose(nil) }
  }
  @objc private func nextTab() { browserTabs.move(1) }
  @objc private func previousTab() { browserTabs.move(-1) }
  @objc private func toggleBrowser() {
    if browser != nil { browserTabs.hide() } else { focusAddress() }
  }
  @objc private func checkForUpdatesMenu() {
    updater.checkForUpdates(userInitiated: true)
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
  @objc private func pasteIntoApp(_ sender: NSMenuItem) {
    func standardPaste() { NSApp.sendAction(#selector(NSText.paste(_:)), to: nil, from: sender) }
    guard NSApp.keyWindow === window, let content, trusted(content.url),
      let focus = window.firstResponder as? NSView,
      focus === content || focus.isDescendant(of: content),
      let png = ImagePaste.png(from: .general), png.count <= 32 * 1024 * 1024
    else { return standardPaste() }
    ImagePaste.insert(png, into: content) { [weak window] in
      if NSApp.keyWindow === window && window?.firstResponder === focus { standardPaste() }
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
    app.addItem(
      withTitle: "Check for Updates…", action: #selector(checkForUpdatesMenu), keyEquivalent: ""
    ).target = self
    app.addItem(.separator())
    app.addItem(
      withTitle: "Hide " + name, action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
    app.addItem(
      withTitle: "Quit " + name, action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    let file = menu("File")
    shortcut(file, surface == "scenes" ? "New Story" : "New Chat", "n")
    if surface == "agent" { shortcut(file, "Open Folder…", "o") }
    file.addItem(
      withTitle: "Open in Default Browser", action: #selector(openInBrowser), keyEquivalent: ""
    ).target = self
    file.addItem(withTitle: "New Browser Tab", action: #selector(newBrowserTab), keyEquivalent: "t")
      .target = self
    file.addItem(
      withTitle: "Close Tab or Window", action: #selector(closeTabOrWindow), keyEquivalent: "w"
    ).target = self
    file.addItem(
      withTitle: "Close Window", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "W")
    let edit = menu("Edit")
    for (title, action, key) in [
      ("Undo", "undo:", "z"), ("Redo", "redo:", "Z"), ("Cut", "cut:", "x"),
      ("Copy", "copy:", "c"), ("Paste", "paste:", "v"), ("Select All", "selectAll:", "a"),
    ] {
      if key == "v" {
        edit.addItem(withTitle: title, action: #selector(pasteIntoApp(_:)), keyEquivalent: key).target = self
      } else {
        edit.addItem(withTitle: title, action: Selector(action), keyEquivalent: key)
      }
    }
    let view = menu("View")
    shortcut(view, "Search", "k")
    shortcut(view, "Toggle Sidebar", "b")
    view.addItem(withTitle: "Open Location…", action: #selector(focusAddress), keyEquivalent: "l")
      .target = self
    view.addItem(withTitle: "Reload", action: #selector(reloadPage), keyEquivalent: "r").target =
      self
    view.addItem(
      withTitle: "Show or Hide Browser", action: #selector(toggleBrowser), keyEquivalent: ""
    ).target = self
    view.addItem(withTitle: "Previous Tab", action: #selector(previousTab), keyEquivalent: "{")
      .target = self
    view.addItem(withTitle: "Next Tab", action: #selector(nextTab), keyEquivalent: "}").target =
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
