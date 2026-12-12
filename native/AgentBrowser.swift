import Cocoa
import JavaScriptCore
import WebKit

enum PaneError: LocalizedError {
  case detached, missing, changed, loading, invalid
  var errorDescription: String? {
    switch self {
    case .detached: return "The browser is no longer attached to this chat."
    case .missing: return "No loaded page. Open a URL or inspect the attached tabs."
    case .changed: return "The document changed. Inspect this tab again before continuing."
    case .loading: return "Page load timed out. Inspect this tab before retrying."
    case .invalid: return "Invalid browser action or result."
    }
  }
}

extension Browser {
  static func encode(_ value: Any) -> String {
    guard
      let data = try? JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed]),
      let result = String(data: data, encoding: .utf8)
    else { return "null" }
    return result
  }

  var info: [String: String] {
    var parts = page.url.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false) }
    parts?.query = nil
    parts?.fragment = nil
    return [
      "tabID": tabID, "documentID": documentID, "title": String((page.title ?? "").prefix(160)),
      "url": String((parts?.string ?? "about:blank").prefix(1200)),
    ]
  }

  // Parse without running anything in the application process. Execute once
  // in the target WebKit page so even an expression with side effects is safe
  // from accidental retries when a JavaScript exception occurs.
  private static func functionBody(_ source: String) -> String {
    let expression = source.trimmingCharacters(
      in: .whitespacesAndNewlines.union(CharacterSet(charactersIn: ";")))
    let context = JSGlobalContextCreate(nil)
    defer { JSGlobalContextRelease(context) }
    let input = JSStringCreateWithUTF8CString("(async () => (\n\(expression)\n))")
    defer { JSStringRelease(input) }
    if JSCheckScriptSyntax(context, input, nil, 1, nil) {
      return "return (\n\(expression)\n)"
    }
    return source
  }

  func performAgentAction(_ args: [String: String]) async throws -> String {
    guard let op = args["action"] else { throw PaneError.invalid }
    if op != "tabs.open", documentID != args["documentID"] { throw PaneError.changed }
    switch op {
    case "tabs.open": break
    case "navigate":
      guard let string = args["url"], let url = URL(string: string), Self.allowed(url) else {
        throw PaneError.invalid
      }
      open(url)
    case "back": back()
    case "forward": forward()
    case "reload": reload()
    case "stop": page.stopLoading()
    default:
      guard let url = page.url, Self.allowed(url), !page.isHidden else { throw PaneError.missing }
      guard !page.isLoading else { throw PaneError.changed }
      if op == "evaluate" {
        guard let script = args["script"], script.utf16.count <= 12000 else {
          throw PaneError.invalid
        }
        let body = """
          const result = await (async () => {
          \(Self.functionBody(script))
          })();
          const text = typeof result === 'string' ? result : JSON.stringify(result, (_,v) => typeof v === 'bigint' ? String(v) : v);
          return text == null ? 'undefined' : text.length > 5400 ? text.slice(0,5400)+'… [truncated]' : text;
          """
        guard
          let answer = try await page.callAsyncJavaScript(
            body, arguments: [:], in: nil, contentWorld: .page) as? String
        else { throw PaneError.invalid }
        return answer
      }
      // Keep fixed inspection and interaction helpers in an isolated world.
      // Values and selectors are arguments, never interpolated program text.
      let body = """
        const match = () => selector ? document.querySelector(selector) : document.documentElement;
        if (op === 'wait') {
          for (let i=0; i<100 && !match(); i++) await new Promise(resolve => setTimeout(resolve,100));
        }
        if (op === 'find') {
          return JSON.stringify(Array.from(document.querySelectorAll(selector)).slice(0,15).map(el => ({
            tag:el.localName, id:el.id.slice(0,60), text:(el.innerText||el.getAttribute('aria-label')||'').slice(0,150)
          })));
        }
        const element = match();
        if (!element) throw Error('No matching element');
        switch (op) {
          case 'snapshot': {
            const source = format === 'html' ? element.outerHTML : (element.innerText || element.textContent || '');
            const start=Number(offset), end=start+4900;
            return source.slice(start,end)+(source.length>end?'\\n[Continue at offset '+end+']':'');
          }
          case 'wait': return 'Found';
          case 'click': element.click(); return 'Clicked';
          case 'scroll': element.scrollIntoView({block:'center'}); return 'Scrolled';
          case 'fill':
            if (!element.matches('input, textarea, select') || ['password','file','hidden'].includes(element.type)) throw Error('Not an editable text field');
            element.focus();
            element.value = value;
            element.dispatchEvent(new Event('input',{bubbles:true}));
            element.dispatchEvent(new Event('change',{bubbles:true}));
            return 'Filled';
          default: throw Error('Unsupported browser operation');
        }
        """
      guard
        let result = try await page.callAsyncJavaScript(
          body,
          arguments: [
            "op": op, "selector": args["selector"] ?? "", "value": args["value"] ?? "",
            "format": args["format"] ?? "text", "offset": args["offset"] ?? "0",
          ], in: nil, contentWorld: .defaultClient) as? String
      else { throw PaneError.invalid }
      return result
    }
    for _ in 0..<200 {
      if !page.isLoading { break }
      try await Task.sleep(nanoseconds: 100_000_000)
    }
    guard !page.isLoading else { throw PaneError.loading }
    guard !page.isHidden, page.url != nil else { throw PaneError.missing }
    return Self.encode(info)
  }
}
