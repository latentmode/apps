import Cocoa
import WebKit

@main @MainActor
struct BrowserCheck {
  static func main() {
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    Task { @MainActor in
      do {
        let pane = Browser(frame: NSRect(x: 0, y: 0, width: 800, height: 600))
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
        let title = try await run("evaluate", ["script": "document.title"])
        precondition(title == "Fixture")
        let secret = try await run(
          "evaluate", ["script": "typeof window.webkit?.messageHandlers?.latent"])
        precondition(secret == "undefined")
        _ = try await run("fill", ["selector": "input", "value": "value ' \""])
        _ = try await run("click", ["selector": "button"])
        let text = try await run("snapshot", ["selector": "#result"])
        precondition(text == "value ' \"")
        let value = try await run(
          "evaluate",
          [
            "script":
              "await Promise.resolve(); window.counter = (window.counter||0)+1; return { count: window.counter, result: document.querySelector('p').textContent }"
          ])
        precondition(value.contains("\"count\":1"))
        _ = try await run("navigate", ["url": address + "?changed"])
        do {
          _ = try await run("evaluate", ["script": "1+1"])
          fatalError("Allowed a stale document")
        } catch PaneError.changed {}
        print(
          "WebKit passed. Rendered DOM, click, fill, page JavaScript, async result, stale document and bridge isolation."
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
