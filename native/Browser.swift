import Cocoa
import WebKit

/// A disposable browsing context with no Latent message handler or shared data store.
@MainActor final class Browser: NSView, WKNavigationDelegate, WKUIDelegate, NSTextFieldDelegate {
  let address = NSTextField()
  let page: WKWebView
  private let note = NSTextField(
    wrappingLabelWithString: "Enter a web address or preview a local project.")
  var dismiss: (() -> Void)?
  private var observation: NSKeyValueObservation?

  override init(frame: NSRect) {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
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
    let toolbar = NSStackView(views: [
      button("chevron.left", "Back", #selector(back)),
      button("chevron.right", "Forward", #selector(forward)),
      address, button("arrow.clockwise", "Reload", #selector(reload)),
      button("xmark", "Close browser", #selector(closeBrowser)),
    ])
    toolbar.spacing = 6
    note.alignment = .center
    note.textColor = .secondaryLabelColor
    note.font = .systemFont(ofSize: 14)
    for child in [toolbar, note, page] {
      addSubview(child)
      child.translatesAutoresizingMaskIntoConstraints = false
    }
    NSLayoutConstraint.activate([
      toolbar.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 12),
      toolbar.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -12),
      toolbar.topAnchor.constraint(equalTo: topAnchor, constant: 32),
      toolbar.heightAnchor.constraint(equalToConstant: 40),
      address.heightAnchor.constraint(equalToConstant: 28),
      page.topAnchor.constraint(equalTo: toolbar.bottomAnchor, constant: 10),
      page.leadingAnchor.constraint(equalTo: leadingAnchor),
      page.trailingAnchor.constraint(equalTo: trailingAnchor),
      page.bottomAnchor.constraint(equalTo: bottomAnchor),
      note.centerYAnchor.constraint(equalTo: centerYAnchor),
      note.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 24),
      note.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -24),
    ])
    observation = page.observe(\.url, options: [.new]) { [weak self] _, _ in
      Task { @MainActor in
        guard let self, self.address.currentEditor() == nil else { return }
        self.address.stringValue = self.page.url?.absoluteString ?? ""
      }
    }
  }
  required init?(coder: NSCoder) { fatalError() }
  @objc func back() { page.goBack() }
  @objc func forward() { page.goForward() }
  @objc func reload() { if page.isHidden { go() } else { page.reload() } }
  @objc func closeBrowser() {
    page.stopLoading()
    dismiss?()
  }
  @objc func go() {
    let input = address.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !input.isEmpty else { return }
    let host = input.split(separator: "/").first?.split(separator: ":").first?.lowercased()
    let scheme = ["127.0.0.1", "localhost"].contains(host ?? "") ? "http://" : "https://"
    let full = input.contains("://") ? input : scheme + input
    guard let url = URL(string: full), allowed(url) else {
      show("Use a valid HTTP or HTTPS address outside the runner.")
      return
    }
    open(url)
  }
  private func allowed(_ url: URL) -> Bool {
    ["https", "http"].contains(url.scheme?.lowercased() ?? "") && url.host != nil
      && url.user == nil && url.password == nil && url.port != 3300
  }
  func open(_ url: URL) {
    guard allowed(url) else {
      show("This address can’t be opened here.")
      return
    }
    page.isHidden = false
    window?.makeFirstResponder(page)
    address.stringValue = url.absoluteString
    page.load(URLRequest(url: url))
  }
  private func show(_ text: String) {
    page.isHidden = true
    note.stringValue = text
  }
  func webView(
    _ view: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    guard let url = action.request.url, allowed(url) else {
      decisionHandler(.cancel)
      return
    }
    if action.targetFrame == nil {
      decisionHandler(.cancel)
      if action.navigationType == .linkActivated { open(url) }
    } else {
      decisionHandler(.allow)
    }
  }
  func webView(
    _ view: WKWebView, didFailProvisionalNavigation: WKNavigation!, withError error: Error
  ) {
    if (error as NSError).code != NSURLErrorCancelled { show(error.localizedDescription) }
  }
  func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
    if address.currentEditor() == nil { address.stringValue = view.url?.absoluteString ?? "" }
  }
}
