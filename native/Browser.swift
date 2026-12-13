import Cocoa
import QuartzCore
import WebKit

@MainActor private final class ToolbarButton: NSButton {
  private var hovered = false
  private var tracking: NSTrackingArea?

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    wantsLayer = true
    layer?.cornerRadius = 6
  }
  required init?(coder: NSCoder) { fatalError() }

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    if let tracking { removeTrackingArea(tracking) }
    let area = NSTrackingArea(
      rect: bounds, options: [.mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect],
      owner: self, userInfo: nil)
    addTrackingArea(area)
    tracking = area
  }

  override func mouseEntered(with event: NSEvent) {
    hovered = true
    updateHover()
  }

  override func mouseExited(with event: NSEvent) {
    hovered = false
    updateHover()
  }

  private func updateHover() {
    let color = hovered && isEnabled ? NSColor.labelColor.withAlphaComponent(0.08).cgColor : NSColor.clear.cgColor
    if window != nil && !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
      NSAnimationContext.runAnimationGroup { ctx in
        ctx.duration = 0.12
        ctx.allowsImplicitAnimation = true
        layer?.backgroundColor = color
      }
    } else {
      layer?.backgroundColor = color
    }
  }
}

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
  private let progressBar = NSView()
  private var progressWidth: NSLayoutConstraint!
  private let note = NSTextField(
    wrappingLabelWithString: "Enter a web address or preview a local project.")
  private var observation: NSKeyValueObservation?
  private var titles: NSKeyValueObservation?
  private var progressObs: NSKeyValueObservation?

  // Capture runtime console errors, warnings, uncaught exceptions and fetch/XHR
  // requests in-page without adding any WKScriptMessageHandler or touching credentials.
  private static let diagnosticsScript = """
    (() => {
      const cKey = Symbol.for('latent.diagnostics');
      const nKey = Symbol.for('latent.network');
      const sKey = Symbol.for('latent.diagState');
      if (window[cKey]) return;
      const entries = [];
      const requests = [];
      const state = { errSeq: 0, netErrSeq: 0, seenErr: 0, seenNetErr: 0 };
      const cleanUrl = (raw) => {
        try {
          const u = new URL(String(raw), location.href);
          u.username = '';
          u.password = '';
          for (const k of Array.from(u.searchParams.keys())) {
            if (/token|key|secret|password|auth|sig|cookie/i.test(k)) u.searchParams.set(k, '[redacted]');
          }
          return u.href.slice(0, 260);
        } catch {
          return String(raw || '').slice(0, 260);
        }
      };
      const pushConsole = (level, parts) => {
        try {
          const text = parts.map((p) => {
            if (p instanceof Error) return p.stack || p.message || String(p);
            if (typeof p === 'string') return p;
            try { return JSON.stringify(p); } catch { return String(p); }
          }).join(' ').slice(0, 600);
          entries.push({ level, text });
          if (entries.length > 60) entries.shift();
          if (level !== 'warn') state.errSeq++;
        } catch {}
      };
      const pushNet = (item) => {
        try {
          requests.push(item);
          if (requests.length > 60) requests.shift();
          if (!item.ok) state.netErrSeq++;
        } catch {}
      };
      Object.defineProperty(window, cKey, { value: entries, enumerable: false, configurable: false });
      Object.defineProperty(window, nKey, { value: requests, enumerable: false, configurable: false });
      Object.defineProperty(window, sKey, { value: state, enumerable: false, configurable: false });
      for (const level of ['error', 'warn']) {
        const orig = console[level];
        if (typeof orig === 'function') {
          console[level] = function(...args) {
            pushConsole(level, args);
            return orig.apply(this, args);
          };
        }
      }
      window.addEventListener('error', (e) => {
        const loc = e.filename ? ` (${e.filename}:${e.lineno || 0})` : '';
        pushConsole('uncaught', [e.error || e.message || 'Script error', loc]);
      });
      window.addEventListener('unhandledrejection', (e) => {
        pushConsole('rejection', [e.reason || 'Unhandled promise rejection']);
      });
      if (typeof window.fetch === 'function') {
        const origFetch = window.fetch.bind(window);
        window.fetch = function(input, init) {
          const started = performance.now();
          const method = ((init && init.method) || (input && typeof input === 'object' && input.method) || 'GET').toUpperCase();
          const url = cleanUrl(typeof input === 'string' ? input : (input && input.url) || input);
          return origFetch(input, init).then(
            (res) => {
              pushNet({ kind: 'fetch', method, url, status: res.status, ok: res.ok, ms: Math.round(performance.now() - started) });
              return res;
            },
            (err) => {
              pushNet({ kind: 'fetch', method, url, status: 0, ok: false, ms: Math.round(performance.now() - started), error: String(err && err.message || err || 'Network error').slice(0, 140) });
              throw err;
            }
          );
        };
      }
      if (typeof XMLHttpRequest === 'function' && XMLHttpRequest.prototype) {
        const origOpen = XMLHttpRequest.prototype.open;
        const origSend = XMLHttpRequest.prototype.send;
        XMLHttpRequest.prototype.open = function(method, url) {
          this.__latentReq = { method: String(method || 'GET').toUpperCase(), url: cleanUrl(url) };
          return origOpen.apply(this, arguments);
        };
        XMLHttpRequest.prototype.send = function() {
          const meta = this.__latentReq || { method: 'GET', url: '' };
          const started = performance.now();
          const record = (failed) => {
            const status = Number(this.status || 0);
            const ok = !failed && status >= 200 && status < 400;
            pushNet({ kind: 'xhr', method: meta.method, url: meta.url, status, ok, ms: Math.round(performance.now() - started), error: failed ? 'XHR error' : undefined });
          };
          this.addEventListener('load', () => record(false), { once: true });
          this.addEventListener('error', () => record(true), { once: true });
          this.addEventListener('timeout', () => record(true), { once: true });
          return origSend.apply(this, arguments);
        };
      }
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
      let button = ToolbarButton(image: icon, target: self, action: action)
      button.toolTip = title
      button.bezelStyle = .accessoryBarAction
      button.isBordered = false
      button.widthAnchor.constraint(equalToConstant: 26).isActive = true
      button.heightAnchor.constraint(equalToConstant: 26).isActive = true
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
    progressBar.wantsLayer = true
    progressBar.layer?.backgroundColor = NSColor.controlAccentColor.cgColor
    progressBar.alphaValue = 0
    note.alignment = .center
    note.textColor = .secondaryLabelColor
    note.font = .systemFont(ofSize: 14)
    for child in [tabBar, toolbar, note, page, progressBar] {
      addSubview(child)
      child.translatesAutoresizingMaskIntoConstraints = false
    }
    progressWidth = progressBar.widthAnchor.constraint(equalToConstant: 0)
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
      progressBar.topAnchor.constraint(equalTo: toolbar.bottomAnchor, constant: 2),
      progressBar.leadingAnchor.constraint(equalTo: leadingAnchor),
      progressBar.heightAnchor.constraint(equalToConstant: 2),
      progressWidth,
      note.centerYAnchor.constraint(equalTo: centerYAnchor),
      note.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 24),
      note.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -24),
    ])
    titles = page.observe(\.title, options: [.new]) { [weak self] _, _ in
      Task { @MainActor in self?.group?.visible?.updateTabs() }
    }
    progressObs = page.observe(\.estimatedProgress, options: [.new]) { [weak self] _, _ in
      Task { @MainActor in self?.updateProgress() }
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
  private func updateProgress() {
    let p = page.estimatedProgress
    let done = !page.isLoading || p >= 1.0
    let targetWidth = bounds.width * CGFloat(done ? 1.0 : max(0.08, p))
    let reduceMotion = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    guard window != nil, !reduceMotion else {
      progressWidth.constant = done ? 0 : targetWidth
      progressBar.alphaValue = done ? 0 : 0.85
      return
    }
    NSAnimationContext.runAnimationGroup { ctx in
      ctx.duration = done ? 0.24 : 0.16
      ctx.timingFunction = CAMediaTimingFunction(controlPoints: 0.16, 1.0, 0.3, 1.0)
      ctx.allowsImplicitAnimation = true
      progressWidth.animator().constant = targetWidth
      progressBar.animator().alphaValue = done ? 0 : 0.85
    }
  }
  func open(_ url: URL) {
    guard Self.allowed(url) else {
      show("This address can’t be opened here.")
      return
    }
    let wasHidden = page.isHidden
    lastLoadError = nil
    page.isHidden = false
    if wasHidden, window != nil, !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
      page.wantsLayer = true
      page.alphaValue = 0
      NSAnimationContext.runAnimationGroup { ctx in
        ctx.duration = 0.18
        ctx.timingFunction = CAMediaTimingFunction(controlPoints: 0.16, 1.0, 0.3, 1.0)
        ctx.allowsImplicitAnimation = true
        page.animator().alphaValue = 1
      }
    }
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
