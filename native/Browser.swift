import Cocoa
import WebKit

/// A disposable browsing context with no Latent message handler or shared data store.
@MainActor final class Browser: NSView, WKNavigationDelegate, WKUIDelegate, NSTextFieldDelegate {
  let address = NSTextField()
  let page: WKWebView
  let tabID = String(UUID().uuidString.prefix(8)).lowercased()
  private(set) var documentID = UUID().uuidString
  private(set) var lastLoadError: String?
  weak var group: BrowserTabs?
  private let strip = BrowserTabStrip(frame: .zero)
  private var addTab: NSButton!
  private let note = NSTextField(
    wrappingLabelWithString: "Enter a web address or preview a local project.")
  private var observation: NSKeyValueObservation?
  private var titles: NSKeyValueObservation?

  // Capture runtime console errors, warnings and uncaught exceptions in-page
  // without adding any WKScriptMessageHandler or touching runner credentials.
  private static let diagnosticsScript = """
    (() => {
      const key = Symbol.for('latent.diagnostics');
      if (window[key]) return;
      const entries = [];
      const push = (level, parts) => {
        try {
          const text = parts.map((p) => {
            if (p instanceof Error) return p.stack || p.message || String(p);
            if (typeof p === 'string') return p;
            try { return JSON.stringify(p); } catch { return String(p); }
          }).join(' ').slice(0, 600);
          entries.push({ level, text });
          if (entries.length > 60) entries.shift();
        } catch {}
      };
      Object.defineProperty(window, key, { value: entries, enumerable: false, configurable: false });
      for (const level of ['error', 'warn']) {
        const orig = console[level];
        if (typeof orig === 'function') {
          console[level] = function(...args) {
            push(level, args);
            return orig.apply(this, args);
          };
        }
      }
      window.addEventListener('error', (e) => {
        const loc = e.filename ? ` (${e.filename}:${e.lineno || 0})` : '';
        push('uncaught', [e.error || e.message || 'Script error', loc]);
      });
      window.addEventListener('unhandledrejection', (e) => {
        push('rejection', [e.reason || 'Unhandled promise rejection']);
      });
    })();
    """

  override init(frame: NSRect) {
    let config = WKWebViewConfiguration.latent()
    config.websiteDataStore = .nonPersistent()
    config.userContentController.addUserScript(
      WKUserScript(source: Self.diagnosticsScript, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    page = WKWebView(frame: .zero, configuration: config)
    super.init(frame: frame)
    page.navigationDelegate = self
    page.uiDelegate = self
    page.allowsBackForwardNavigationGestures = true
    page.isHidden = true

    address.placeholderString = "Enter URL or localhost:port"
    address.delegate = self
    address.target = self
    address.action = #selector(go)
    address.bezelStyle = .roundedBezel
    address.font = .systemFont(ofSize: 13)
    address.lineBreakMode = .byTruncatingTail
    address.usesSingleLineMode = true
    address.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    address.setContentHuggingPriority(.defaultLow, for: .horizontal)
    func button(_ symbol: String, _ title: String, _ action: Selector) -> NSButton {
      let icon = NSImage(systemSymbolName: symbol, accessibilityDescription: title)!
      let button = NSButton(image: icon, target: self, action: action)
      button.toolTip = title
      button.bezelStyle = .accessoryBarAction
      button.isBordered = false
      button.widthAnchor.constraint(equalToConstant: 24).isActive = true
      return button
    }
    addTab = button("plus", "New tab (⌘T)", #selector(newTab))
    let tabBar = NSStackView(views: [
      strip, addTab, button("sidebar.right", "Hide browser", #selector(hideBrowser)),
    ])
    tabBar.spacing = 5
    let toolbar = NSStackView(views: [
      button("chevron.left", "Back", #selector(back)),
      button("chevron.right", "Forward", #selector(forward)),
      address, button("arrow.clockwise", "Reload", #selector(reload)),
    ])
    toolbar.spacing = 6
    note.alignment = .center
    note.textColor = .secondaryLabelColor
    note.font = .systemFont(ofSize: 14)
    for child in [tabBar, toolbar, note, page] {
      addSubview(child)
      child.translatesAutoresizingMaskIntoConstraints = false
    }
    NSLayoutConstraint.activate([
      toolbar.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 12),
      toolbar.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -12),
      tabBar.leadingAnchor.constraint(equalTo: toolbar.leadingAnchor),
      tabBar.trailingAnchor.constraint(equalTo: toolbar.trailingAnchor),
      tabBar.topAnchor.constraint(equalTo: topAnchor, constant: 32),
      strip.heightAnchor.constraint(equalToConstant: 30),
      tabBar.heightAnchor.constraint(equalToConstant: 30),
      toolbar.topAnchor.constraint(equalTo: tabBar.bottomAnchor, constant: 4),
      toolbar.heightAnchor.constraint(equalToConstant: 40),
      address.heightAnchor.constraint(equalToConstant: 28),
      page.topAnchor.constraint(equalTo: toolbar.bottomAnchor, constant: 4),
      page.leadingAnchor.constraint(equalTo: leadingAnchor),
      page.trailingAnchor.constraint(equalTo: trailingAnchor),
      page.bottomAnchor.constraint(equalTo: bottomAnchor),
      note.centerYAnchor.constraint(equalTo: centerYAnchor),
      note.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 24),
      note.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -24),
    ])
    titles = page.observe(\.title, options: [.new]) { [weak self] _, _ in
      Task { @MainActor in self?.group?.visible?.updateTabs() }
    }
    observation = page.observe(\.url, options: [.new]) { [weak self] _, _ in
      Task { @MainActor in
        guard let self else { return }
        self.documentID = UUID().uuidString
        guard self.address.currentEditor() == nil else { return }
        self.address.stringValue = self.page.url?.absoluteString ?? ""
      }
    }
  }
  required init?(coder: NSCoder) { fatalError() }
  func updateTabs() {
    guard let group else { return }
    strip.update(group)
    addTab.isEnabled = group.tabs.count < BrowserTabs.maximum
    addTab.toolTip = addTab.isEnabled ? "New tab (⌘T)" : "Close a tab first (8 tabs open)"
  }
  @objc private func newTab() {
    group?.add()?.address.selectText(nil)
  }
  @objc private func hideBrowser() { group?.hide() }
  @objc func back() { page.goBack() }
  @objc func forward() { page.goForward() }
  @objc func reload() { if page.isHidden { go() } else { page.reload() } }
  @objc func go() {
    let input = address.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !input.isEmpty else { return }
    let host = input.split(separator: "/").first?.split(separator: ":").first?.lowercased()
    let scheme = ["127.0.0.1", "localhost"].contains(host ?? "") ? "http://" : "https://"
    let full = input.contains("://") ? input : scheme + input
    guard let url = URL(string: full), Self.allowed(url) else {
      show("Use a valid HTTP or HTTPS address outside the runner.")
      return
    }
    open(url)
  }
  static func allowed(_ url: URL) -> Bool {
    ["https", "http"].contains(url.scheme?.lowercased() ?? "") && url.host != nil
      && url.user == nil && url.password == nil && url.port != 3300
  }
  func open(_ url: URL) {
    guard Self.allowed(url) else {
      show("This address can’t be opened here.")
      return
    }
    lastLoadError = nil
    page.isHidden = false
    window?.makeFirstResponder(page)
    address.stringValue = url.absoluteString
    page.load(URLRequest(url: url))
  }
  private func show(_ text: String) {
    lastLoadError = text
    page.isHidden = true
    note.stringValue = text
  }
  func webView(
    _ view: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    guard let url = action.request.url, Self.allowed(url) else {
      decisionHandler(.cancel)
      return
    }
    let inTab = action.navigationType == .linkActivated && action.modifierFlags.contains(.command)
    if action.targetFrame == nil || inTab {
      decisionHandler(.cancel)
      if action.navigationType == .linkActivated {
        if let group {
          if group.add(url) == nil { NSSound.beep() }
        } else {
          open(url)
        }
      }
    } else {
      decisionHandler(.allow)
    }
  }
  func webView(
    _ view: WKWebView, didFailProvisionalNavigation: WKNavigation!, withError error: Error
  ) {
    if (error as NSError).code != NSURLErrorCancelled { show(error.localizedDescription) }
  }
  func webView(_ view: WKWebView, didCommit navigation: WKNavigation!) {
    lastLoadError = nil
    documentID = UUID().uuidString
  }
  func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
    group?.visible?.updateTabs()
    if address.currentEditor() == nil { address.stringValue = view.url?.absoluteString ?? "" }
  }
}
