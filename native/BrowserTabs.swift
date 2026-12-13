import Cocoa
import QuartzCore
import WebKit

/// Stable tab order, independent of selection. Each Agent conversation owns a group.
@MainActor final class BrowserTabs {
  static let maximum = 8
  private(set) var tabs: [Browser] = []
  private(set) var selected: Browser?
  private(set) var hidden = false
  var lastTabFrames: [String: NSRect] = [:]
  var lastTabOrder: [String] = []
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

@MainActor private final class TabPillView: NSBox {
  let tabID: String
  let label: NSButton
  let close: NSButton
  private var selectedState = false
  private var hovered = false
  private var tracking: NSTrackingArea?

  init(tabID: String, target: AnyObject, selectAction: Selector, closeAction: Selector) {
    self.tabID = tabID
    label = NSButton(title: "", target: target, action: selectAction)
    label.isBordered = false
    label.alignment = .left
    label.lineBreakMode = .byTruncatingTail
    label.identifier = .init(tabID)
    close = NSButton(
      image: NSImage(systemSymbolName: "xmark", accessibilityDescription: "Close tab")!,
      target: target, action: closeAction)
    close.image = close.image?.withSymbolConfiguration(.init(pointSize: 10, weight: .medium))
    close.toolTip = "Close tab"
    close.isBordered = false
    close.contentTintColor = .secondaryLabelColor
    close.identifier = .init(tabID)
    super.init(frame: .zero)
    wantsLayer = true
    boxType = .custom
    borderWidth = 0
    cornerRadius = 7
    contentViewMargins = .zero
    for button in [label, close] {
      button.translatesAutoresizingMaskIntoConstraints = false
      addSubview(button)
    }
    NSLayoutConstraint.activate([
      label.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 10),
      label.centerYAnchor.constraint(equalTo: centerYAnchor),
      label.trailingAnchor.constraint(equalTo: close.leadingAnchor, constant: -3),
      label.heightAnchor.constraint(equalToConstant: 26),
      close.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -5),
      close.widthAnchor.constraint(equalToConstant: 18),
      close.heightAnchor.constraint(equalToConstant: 22),
      close.centerYAnchor.constraint(equalTo: centerYAnchor),
    ])
    applyAppearance(animated: false)
  }
  required init?(coder: NSCoder) { fatalError() }

  func configure(title: String, selected: Bool, animated: Bool) {
    label.title = title
    label.font = .systemFont(ofSize: 12, weight: selected ? .medium : .regular)
    label.contentTintColor = selected ? .labelColor : .secondaryLabelColor
    label.toolTip = title
    label.setAccessibilityLabel((selected ? "Current tab, " : "Switch to tab, ") + title)
    close.setAccessibilityLabel("Close tab, " + title)
    let changed = selectedState != selected
    selectedState = selected
    applyAppearance(animated: animated && changed)
  }

  private func applyAppearance(animated: Bool) {
    let targetFill = NSColor.labelColor.withAlphaComponent(
      selectedState ? 0.12 : (hovered ? 0.065 : 0.025))
    let targetCloseAlpha: CGFloat = (selectedState || hovered) ? 0.95 : 0.48
    let reduceMotion = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    if animated && window != nil && !reduceMotion {
      NSAnimationContext.runAnimationGroup { ctx in
        ctx.duration = 0.14
        ctx.timingFunction = CAMediaTimingFunction(controlPoints: 0.22, 1.0, 0.36, 1.0)
        ctx.allowsImplicitAnimation = true
        self.animator().fillColor = targetFill
        self.close.animator().alphaValue = targetCloseAlpha
      }
    } else {
      fillColor = targetFill
      close.alphaValue = targetCloseAlpha
    }
  }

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
    applyAppearance(animated: true)
  }

  override func mouseExited(with event: NSEvent) {
    hovered = false
    applyAppearance(animated: true)
  }
}

@MainActor final class BrowserTabStrip: NSScrollView {
  private let row = NSView()
  private var pills: [TabPillView] = []
  private var pillsByID: [String: TabPillView] = [:]
  private var active = 0
  private var reveal = false
  private var pendingTransition = false
  private var removedFrames: [NSRect] = []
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
    let currentIDs = group.tabs.map(\.tabID)
    let currentSet = Set(currentIDs)
    if !group.lastTabOrder.isEmpty && group.lastTabOrder != currentIDs {
      pendingTransition = true
      removedFrames = group.lastTabOrder.compactMap { id in
        currentSet.contains(id) ? nil : group.lastTabFrames[id]
      }
    } else {
      removedFrames = []
    }

    for (id, pill) in pillsByID where !currentSet.contains(id) {
      pill.removeFromSuperview()
      pillsByID.removeValue(forKey: id)
    }

    var nextPills: [TabPillView] = []
    for (index, tab) in group.tabs.enumerated() {
      let selected = tab === group.selected
      if selected { active = index }
      let title = tab.page.title?.nonEmpty ?? tab.page.url?.host ?? "New tab"
      let pill: TabPillView
      let isExisting: Bool
      if let existing = pillsByID[tab.tabID] {
        pill = existing
        isExisting = true
      } else {
        pill = TabPillView(
          tabID: tab.tabID, target: self, selectAction: #selector(choose(_:)),
          closeAction: #selector(removeTab(_:)))
        pillsByID[tab.tabID] = pill
        isExisting = false
      }
      pill.configure(title: title, selected: selected, animated: isExisting)
      nextPills.append(pill)
    }

    // Preserve deterministic tab subview order matching group.tabs.
    let orderMatches = pills.count == nextPills.count && zip(pills, nextPills).allSatisfy(===)
    if !orderMatches {
      for pill in nextPills { pill.removeFromSuperview() }
      for pill in nextPills { row.addSubview(pill) }
    }
    pills = nextPills
    reveal = true
    needsLayout = true
  }

  override func layout() {
    super.layout()
    guard !pills.isEmpty, bounds.width > 0 else { return }
    let count = CGFloat(pills.count)
    let width = max(112, min(184, floor((bounds.width + 4) / count) - 4))
    let size = NSSize(width: max(bounds.width, count * (width + 4) - 4), height: 30)
    if row.frame.size != size { row.setFrameSize(size) }

    let targets = pills.enumerated().map { index, _ in
      NSRect(x: CGFloat(index) * (width + 4), y: 1, width: width, height: 28)
    }
    let reduceMotion = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    let shouldAnimate = pendingTransition && window != nil && !reduceMotion
    pendingTransition = false

    if shouldAnimate, let group {
      for ghostFrame in removedFrames {
        let ghost = NSBox(frame: ghostFrame)
        ghost.wantsLayer = true
        ghost.boxType = .custom
        ghost.borderWidth = 0
        ghost.cornerRadius = 7
        ghost.fillColor = .labelColor.withAlphaComponent(0.08)
        ghost.contentViewMargins = .zero
        row.addSubview(ghost, positioned: .below, relativeTo: pills.first)
        let collapsed = NSRect(
          x: ghostFrame.minX, y: ghostFrame.minY, width: max(12, ghostFrame.width * 0.65),
          height: ghostFrame.height)
        NSAnimationContext.runAnimationGroup(
          { ctx in
            ctx.duration = 0.15
            ctx.timingFunction = CAMediaTimingFunction(controlPoints: 0.22, 1.0, 0.36, 1.0)
            ctx.allowsImplicitAnimation = true
            ghost.animator().frame = collapsed
            ghost.animator().alphaValue = 0
          },
          completionHandler: {
            Task { @MainActor in ghost.removeFromSuperview() }
          })
      }
      removedFrames = []

      for (pill, target) in zip(pills, targets) {
        if let prev = group.lastTabFrames[pill.tabID] {
          pill.frame = prev
          pill.alphaValue = 1
        } else {
          pill.frame = NSRect(
            x: max(0, target.minX - 6), y: target.minY, width: max(40, target.width * 0.78),
            height: target.height)
          pill.alphaValue = 0
        }
      }
      NSAnimationContext.runAnimationGroup { ctx in
        ctx.duration = 0.21
        ctx.timingFunction = CAMediaTimingFunction(controlPoints: 0.16, 1.0, 0.3, 1.0)
        ctx.allowsImplicitAnimation = true
        for (pill, target) in zip(pills, targets) {
          pill.animator().frame = target
          pill.animator().alphaValue = 1
        }
      }
    } else {
      removedFrames = []
      for (pill, target) in zip(pills, targets) {
        pill.frame = target
        pill.alphaValue = 1
      }
    }

    if let group {
      var snapshot: [String: NSRect] = [:]
      for (pill, target) in zip(pills, targets) { snapshot[pill.tabID] = target }
      group.lastTabFrames = snapshot
      group.lastTabOrder = pills.map(\.tabID)
    }

    if reveal {
      reveal = false
      row.scrollToVisible(targets[min(active, targets.count - 1)])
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
