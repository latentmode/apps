import Cocoa
import WebKit

/// Stable tab order, independent of selection. Each Agent conversation owns a group.
@MainActor final class BrowserTabs {
  static let maximum = 8
  private(set) var tabs: [Browser] = []
  private(set) var selected: Browser?
  private(set) var hidden = false
  var visible: Browser? { hidden ? nil : selected }
  var changed: (() -> Void)?

  @discardableResult func add(_ url: URL? = nil) -> Browser? {
    guard tabs.count < Self.maximum else { return nil }
    let tab = Browser(frame: .zero)
    tab.group = self
    tabs.append(tab)
    select(tab)
    if let url { tab.open(url) }
    return tab
  }

  func select(_ tab: Browser) {
    guard tabs.contains(tab) else { return }
    selected = tab
    hidden = false
    changed?()
  }

  func move(_ delta: Int) {
    guard let selected, let index = tabs.firstIndex(of: selected) else { return }
    select(tabs[(index + delta + tabs.count) % tabs.count])
  }

  func hide() {
    hidden = true
    changed?()
  }

  func close(_ tab: Browser) {
    guard let index = tabs.firstIndex(of: tab) else { return }
    tab.group = nil
    tab.page.stopLoading()
    tabs.remove(at: index)
    if tab === selected {
      selected = tabs.isEmpty ? nil : tabs[min(index, tabs.count - 1)]
    }
    changed?()
  }

  func dispose() {
    changed = nil
    for tab in tabs { close(tab) }
  }
}

@MainActor final class BrowserTabStrip: NSScrollView {
  private let row = NSView()
  private var buttons: [NSView] = []
  private var active = 0
  private var reveal = false
  weak var group: BrowserTabs?

  override init(frame: NSRect) {
    super.init(frame: frame)
    documentView = row
    drawsBackground = false
    hasVerticalScroller = false
    hasHorizontalScroller = true
    scrollerStyle = .overlay
    autohidesScrollers = true
    setAccessibilityLabel("Browser tabs")
  }
  required init?(coder: NSCoder) { fatalError() }

  func update(_ group: BrowserTabs) {
    self.group = group
    for button in buttons { button.removeFromSuperview() }
    buttons.removeAll()
    for (index, tab) in group.tabs.enumerated() {
      let selected = tab === group.selected
      if selected { active = index }
      let title = tab.page.title?.nonEmpty ?? tab.page.url?.host ?? "New tab"
      let label = NSButton(title: title, target: self, action: #selector(choose(_:)))
      label.isBordered = false
      label.alignment = .left
      label.lineBreakMode = .byTruncatingTail
      label.font = .systemFont(ofSize: 12, weight: selected ? .medium : .regular)
      label.contentTintColor = selected ? .labelColor : .secondaryLabelColor
      label.toolTip = title
      label.setAccessibilityLabel((selected ? "Current tab, " : "Switch to tab, ") + title)
      label.identifier = .init(tab.tabID)
      let close = NSButton(
        image: NSImage(systemSymbolName: "xmark", accessibilityDescription: "Close tab")!,
        target: self, action: #selector(removeTab(_:)))
      close.image = close.image?.withSymbolConfiguration(.init(pointSize: 10, weight: .medium))
      close.toolTip = "Close tab"
      close.setAccessibilityLabel("Close tab, " + title)
      close.isBordered = false
      close.contentTintColor = .secondaryLabelColor
      close.identifier = .init(tab.tabID)
      let box = NSBox()
      box.boxType = .custom
      box.borderWidth = 0
      box.cornerRadius = 7
      box.fillColor = .labelColor.withAlphaComponent(selected ? 0.11 : 0.025)
      box.contentViewMargins = .zero
      for button in [label, close] {
        button.translatesAutoresizingMaskIntoConstraints = false
        box.addSubview(button)
      }
      NSLayoutConstraint.activate([
        label.leadingAnchor.constraint(equalTo: box.leadingAnchor, constant: 10),
        label.centerYAnchor.constraint(equalTo: box.centerYAnchor),
        label.trailingAnchor.constraint(equalTo: close.leadingAnchor, constant: -3),
        label.heightAnchor.constraint(equalToConstant: 26),
        close.trailingAnchor.constraint(equalTo: box.trailingAnchor, constant: -5),
        close.widthAnchor.constraint(equalToConstant: 18),
        close.heightAnchor.constraint(equalToConstant: 22),
        close.centerYAnchor.constraint(equalTo: box.centerYAnchor),
      ])
      buttons.append(box)
      row.addSubview(box)
    }
    reveal = true
    needsLayout = true
  }

  override func layout() {
    super.layout()
    guard !buttons.isEmpty, bounds.width > 0 else { return }
    let count = CGFloat(buttons.count)
    let width = max(112, min(184, floor((bounds.width + 4) / count) - 4))
    let size = NSSize(width: max(bounds.width, count * (width + 4) - 4), height: 30)
    if row.frame.size != size { row.setFrameSize(size) }
    for (index, button) in buttons.enumerated() {
      button.frame = NSRect(x: CGFloat(index) * (width + 4), y: 1, width: width, height: 28)
    }
    if reveal {
      reveal = false
      row.scrollToVisible(buttons[active].frame)
    }
  }

  @objc private func choose(_ button: NSButton) {
    if let tab = group?.tabs.first(where: { $0.tabID == button.identifier?.rawValue }) {
      group?.select(tab)
    }
  }
  @objc private func removeTab(_ button: NSButton) {
    if let tab = group?.tabs.first(where: { $0.tabID == button.identifier?.rawValue }) {
      group?.close(tab)
    }
  }
}

extension String {
  fileprivate var nonEmpty: String? { isEmpty ? nil : self }
}
