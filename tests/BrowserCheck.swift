import Cocoa
import WebKit

@main @MainActor
struct BrowserCheck {
  static func main() {
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    Task { @MainActor in
      do {
        let main = WKWebView(frame: NSRect(x: 0, y: 0, width: 480, height: 300), configuration: .latent())
        let window = NSWindow(
          contentRect: main.bounds, styleMask: [.borderless], backing: .buffered, defer: false)
        window.contentView = main
        window.makeFirstResponder(main)
        main.loadHTMLString("<textarea></textarea><input>", baseURL: nil)
        for _ in 0..<100 {
          if !main.isLoading, main.url != nil { break }
          try await Task.sleep(for: .milliseconds(25))
        }
        // Exercise both empty and non-empty ranges, including clearing the composer
        // after send. Query the focused view's actual input traits, not just the config.
        for _ in 0..<10 {
          let edited = try await main.evaluateJavaScript("""
            (() => {
              document.querySelector('input').focus();
              const field = document.querySelector('textarea');
              field.focus();
              field.value = 'First line\\nSecond line';
              field.setSelectionRange(0, 5);
              field.setRangeText('Edited', 0, 5);
              return field.value;
            })()
            """)
          precondition(edited as? String == "Edited line\nSecond line")
          let cleared = try await main.evaluateJavaScript("""
            (() => {
              const field = document.querySelector('textarea');
              field.value = '';
              field.setSelectionRange(0, 0);
              return document.activeElement === field && field.selectionEnd === 0;
            })()
            """)
          precondition(cleared as? Bool == true)
          if #available(macOS 15.0, *), ProcessInfo.processInfo.operatingSystemVersion.majorVersion == 27 {
            let traits = main as? NSTextInputTraits
            precondition(traits?.writingToolsBehavior == NSWritingToolsBehavior.none)
          }
        }
        // A private pasteboard keeps the user's clipboard untouched.
        let board = NSPasteboard.withUniqueName()
        let fixture = NSImage(size: NSSize(width: 16,height: 16), flipped: false) { rect in
          NSColor.blue.setFill()
          rect.fill()
          return true
        }
        board.setData(fixture.tiffRepresentation!,forType:.tiff)
        let png = ImagePaste.png(from: board)!
        precondition(png.starts(with:[137,80,78,71]))
        board.setString("ordinary text",forType:.string)
        precondition(ImagePaste.png(from:board) == nil)
        board.releaseGlobally()
        _ = try await main.evaluateJavaScript("""
          document.body.className = 'composer';
          window.addEventListener('latent-image-paste', event => {
            event.preventDefault();
            window.imageReceived = event.detail.startsWith('iVBORw0KGgo');
          });
          """)
        ImagePaste.insert(png, into:main) { fatalError("Unexpected fallback to text paste") }
        for _ in 0..<50 {
          if try await main.evaluateJavaScript("window.imageReceived") as? Bool == true {break}
          try await Task.sleep(for: .milliseconds(20))
        }
        let received = try await main.evaluateJavaScript("window.imageReceived")
        precondition(received as? Bool == true)
        let group = BrowserTabs()
        group.changed = { [weak group] in group?.visible?.updateTabs() }
        let pane = group.add()!
        precondition(main.configuration.websiteDataStore.isPersistent)
        precondition(!pane.page.configuration.websiteDataStore.isPersistent)
        if #available(macOS 15.0, *), ProcessInfo.processInfo.operatingSystemVersion.majorVersion == 27 {
          let value = pane.page.configuration.value(forKey: "writingToolsBehavior") as? Int
          precondition(value == NSWritingToolsBehavior.none.rawValue)
        }
        pane.frame = NSRect(x: 0, y: 0, width: 390, height: 600)
        pane.layoutSubtreeIfNeeded()
        let address = CommandLine.arguments[1]
        precondition(!Browser.allowed(URL(string: "http://127.0.0.1:3300/agent")!))
        pane.open(URL(string: address)!)
        let opened = try await pane.performAgentAction(["action": "tabs.open", "url": address])
        precondition(opened.contains(pane.tabID))
        let document = pane.documentID
        func run(_ op: String, _ fields: [String: String] = [:]) async throws -> String {
          try await pane.performAgentAction(
            fields.merging(["action": op, "documentID": document]) { _, b in b })
        }
        let html = try await run("snapshot", ["format": "html", "selector": "#result"])
        precondition(html.contains("<p id=\"result\">ready</p>"))
        let interactive = try await run("snapshot", ["format": "interactive"])
        precondition(interactive.contains("[h1] \"Demo\""))
        precondition(interactive.contains("input[name=\"q\"]"))
        precondition(interactive.contains("#apply"))
        let found = try await run("find", ["selector": "input"])
        precondition(found.contains("\"selector\":\"input[name=\\\"q\\\"]\"") && found.contains("\"placeholder\":\"Type\""))
        let title = try await run("evaluate", ["script": "document.title"])
        precondition(title == "Fixture")
        let secret = try await run(
          "evaluate", ["script": "typeof window.webkit?.messageHandlers?.latent"])
        precondition(secret == "undefined")
        let cleanConsole = try await run("console")
        precondition(cleanConsole.contains("No console errors"))
        _ = try await run("fill", ["selector": "input", "value": "value ' \""])
        let clicked = try await run("click", ["selector": "button"])
        precondition(clicked.contains("new console error"))
        let text = try await run("snapshot", ["selector": "#result"])
        precondition(text == "value ' \"")
        let errs = try await run("console")
        precondition(errs.contains("[error] demo-err-42"))
        try await Task.sleep(for: .milliseconds(150))
        let net = try await run("network", ["value": "errors"])
        precondition(net.contains("fetch 404") && net.contains("/api/missing") && !net.contains("secret123"))
        _ = try await run("fill", ["selector": "input", "value": "go"])
        _ = try await run("press", ["selector": "input", "value": "Enter"])
        _ = try await run("wait", ["selector": "#result", "value": "enter:go"])
        let shot = try await run("screenshot")
        precondition(shot.contains("\"mimeType\":\"image/jpeg\"") || shot.contains("\"mimeType\":\"image\\/jpeg\""))
        precondition(shot.contains("\"/9j/") || shot.contains("\"\\/9j\\/"))
        _ = try await run("fill", ["selector": "input", "value": "value ' \""])
        _ = try await run("click", ["selector": "button"])
        let value = try await run(
          "evaluate",
          [
            "script":
              "await Promise.resolve(); window.counter = (window.counter||0)+1; return { count: window.counter, result: document.querySelector('p').textContent }"
          ])
        precondition(value.contains("\"count\":1"))
        let second = group.add(URL(string: address + "?tab=2")!)!
        _ = try await second.performAgentAction(["action": "tabs.open"])
        precondition(group.visible === second && group.tabs.count == 2)
        let empty = try await second.performAgentAction([
          "action": "evaluate", "script": "typeof window.counter", "documentID": second.documentID,
        ])
        precondition(empty == "undefined")
        group.move(-1)
        precondition(group.visible === pane && group.tabs.first === pane)
        let original = try await run("evaluate", ["script": "window.counter"])
        precondition(original == "1")
        group.hide()
        precondition(group.visible == nil && group.selected === pane)
        group.select(second)
        group.close(pane)
        precondition(group.visible === second && group.tabs.count == 1)
        for _ in 1..<BrowserTabs.maximum { _ = group.add() }
        precondition(group.add() == nil)
        group.select(second)
        second.frame = pane.frame
        second.layoutSubtreeIfNeeded()
        @MainActor func views(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(views) }
        let strip = views(second).compactMap { $0 as? BrowserTabStrip }.first!
        precondition(strip.frame.width > 210)
        let buttons = views(strip).compactMap { $0 as? NSButton }
        precondition(buttons.count == BrowserTabs.maximum * 2)
        precondition(buttons.first!.bounds.width > 40)
        buttons[2].performClick(nil)
        precondition(group.selected === group.tabs[1])
        group.close(group.selected!)
        precondition(group.selected === group.tabs[1])
        group.dispose()
        precondition(group.tabs.isEmpty && group.visible == nil)
        _ = try await run("navigate", ["url": address + "?changed"])
        do {
          _ = try await run("evaluate", ["script": "1+1"])
          fatalError("Allowed a stale document")
        } catch PaneError.changed {}
        // Verify OTA updater semver comparison, SHA256SUMS parsing, and per-app asset selection.
        precondition(LatentUpdater.isVersion("0.1.16", newerThan: "0.1.15"))
        precondition(LatentUpdater.isVersion("v0.2.0", newerThan: "0.1.99"))
        precondition(LatentUpdater.isVersion("0.1.16", newerThan: "0.1.16-rc.1"))
        precondition(!LatentUpdater.isVersion("0.1.15", newerThan: "0.1.15"))
        precondition(!LatentUpdater.isVersion("0.1.14", newerThan: "0.1.15"))
        let sums = """
          6bb2e260b5e0f70b6822b20a54d8a0000118a0953ef75454b3fa5167c1659613  LatentAgent-0.1.15-arm64.dmg
          10f659419f4a942f87dec1d1fb8537b7c474fc97397d3e26f49f58c7435eca91  LatentChat-0.1.15-arm64.dmg
          3599aaf91b9999b84eda9fd2a8089167ed6ca4653bab7b0c78d142f3abc462cb  LatentScenes-0.1.15-arm64.dmg
          """
        precondition(
          LatentUpdater.parseSha256Sums(sums, filename: "LatentAgent-0.1.15-arm64.dmg")
            == "6bb2e260b5e0f70b6822b20a54d8a0000118a0953ef75454b3fa5167c1659613")
        precondition(
          LatentUpdater.parseSha256Sums(sums, filename: "LatentChat-0.1.15-arm64.dmg")
            == "10f659419f4a942f87dec1d1fb8537b7c474fc97397d3e26f49f58c7435eca91")
        let mockAssets: [[String: Any]] = [
          [
            "name": "LatentChat-0.1.16-arm64.dmg",
            "browser_download_url": "https://example.com/LatentChat-0.1.16-arm64.dmg",
            "size": 29_000_000,
            "digest": "sha256:10f659419f4a942f87dec1d1fb8537b7c474fc97397d3e26f49f58c7435eca91",
          ],
          [
            "name": "LatentAgent-0.1.16-arm64.dmg",
            "browser_download_url": "https://example.com/LatentAgent-0.1.16-arm64.dmg",
            "size": 29_500_000,
            "digest": "sha256:6bb2e260b5e0f70b6822b20a54d8a0000118a0953ef75454b3fa5167c1659613",
          ],
          [
            "name": "SHA256SUMS",
            "browser_download_url": "https://example.com/SHA256SUMS",
          ],
        ]
        let pickedAgent = LatentUpdater.selectAsset(
          from: mockAssets, for: .forSurface("agent"))!
        precondition(pickedAgent.name == "LatentAgent-0.1.16-arm64.dmg")
        precondition(
          pickedAgent.sha256
            == "6bb2e260b5e0f70b6822b20a54d8a0000118a0953ef75454b3fa5167c1659613")
        precondition(pickedAgent.sumsURL == "https://example.com/SHA256SUMS")
        let pickedChat = LatentUpdater.selectAsset(
          from: mockAssets, for: .forSurface("chat"))!
        precondition(pickedChat.name == "LatentChat-0.1.16-arm64.dmg")
        print(
          "WebKit passed. Editing, empty selections, Writing Tools, multiple tabs, hiding, limits, DOM, click, fill, JavaScript, stale document, bridge isolation and OTA updater."
        )
        exit(0)
      } catch {
        print(error)
        exit(1)
      }
    }
    app.run()
  }
}
