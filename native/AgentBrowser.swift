import Cocoa
import JavaScriptCore
import WebKit

enum PaneError: LocalizedError {
  case detached, missing, changed, loading, invalid, failed(String)
  var errorDescription: String? {
    switch self {
    case .detached: return "The browser is no longer attached to this chat."
    case .missing: return "No loaded page. Open a URL or inspect the attached tabs."
    case .changed: return "The document changed. Inspect this tab again before continuing."
    case .loading: return "Page load timed out. Inspect this tab before retrying."
    case .invalid: return "Invalid browser action or result."
    case .failed(let message): return "Page load failed: \(message)"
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

  private func captureScreenshot() async throws -> String {
    if page.bounds.width <= 0 || page.bounds.height <= 0 {
      layoutSubtreeIfNeeded()
    }
    let config = WKSnapshotConfiguration()
    if page.bounds.width > 0, page.bounds.height > 0 {
      config.rect = page.bounds
      config.snapshotWidth = NSNumber(value: min(1024, Int(ceil(page.bounds.width))))
    } else {
      config.snapshotWidth = 1024
    }
    let image: NSImage = try await withCheckedThrowingContinuation { continuation in
      page.takeSnapshot(with: config) { image, error in
        if let error {
          continuation.resume(throwing: error)
        } else if let image {
          continuation.resume(returning: image)
        } else {
          continuation.resume(throwing: PaneError.invalid)
        }
      }
    }
    var rect = NSRect(origin: .zero, size: image.size)
    guard
      rect.width > 0, rect.height > 0,
      let cgImage = image.cgImage(forProposedRect: &rect, context: nil, hints: nil)
    else { throw PaneError.invalid }
    let maxEdge: CGFloat = 1024
    let srcW = cgImage.width
    let srcH = cgImage.height
    let scale = min(1.0, maxEdge / max(CGFloat(srcW), CGFloat(srcH), 1))
    let width = max(1, Int(round(CGFloat(srcW) * scale)))
    let height = max(1, Int(round(CGFloat(srcH) * scale)))
    let bitmap: NSBitmapImageRep
    if scale < 1.0,
      let resized = NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: width, pixelsHigh: height,
        bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
        colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)
    {
      NSGraphicsContext.saveGraphicsState()
      NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: resized)
      NSGraphicsContext.current?.imageInterpolation = .high
      NSImage(cgImage: cgImage, size: NSSize(width: width, height: height)).draw(
        in: NSRect(x: 0, y: 0, width: width, height: height),
        from: .zero, operation: .copy, fraction: 1.0)
      NSGraphicsContext.restoreGraphicsState()
      bitmap = resized
    } else {
      bitmap = NSBitmapImageRep(cgImage: cgImage)
    }
    guard
      let jpeg = bitmap.representation(using: .jpeg, properties: [.compressionFactor: 0.72]),
      jpeg.count <= 420_000
    else { throw PaneError.invalid }
    return Self.encode([
      "mimeType": "image/jpeg",
      "data": jpeg.base64EncodedString(),
      "width": width,
      "height": height,
      "url": info["url"] ?? "about:blank",
      "title": info["title"] ?? "",
    ])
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
      if page.isHidden, let failure = lastLoadError { throw PaneError.failed(failure) }
      guard let url = page.url, Self.allowed(url), !page.isHidden else { throw PaneError.missing }
      if page.isLoading {
        for _ in 0..<25 {
          if !page.isLoading || documentID != args["documentID"] { break }
          try await Task.sleep(nanoseconds: 80_000_000)
        }
        if documentID != args["documentID"] { throw PaneError.changed }
        guard !page.isLoading else { throw PaneError.loading }
      }
      if op == "screenshot" {
        return try await captureScreenshot()
      }
      if op == "console" {
        let body = """
          const list = window[Symbol.for('latent.diagnostics')] || [];
          const state = window[Symbol.for('latent.diagState')];
          if (state) state.seenErr = state.errSeq;
          if (!list.length) return 'No console errors or warnings recorded on this page.';
          return list.map((e, i) => `${i + 1}. [${e.level}] ${e.text}`).join('\\n').slice(-5200);
          """
        guard
          let report = try await page.callAsyncJavaScript(
            body, arguments: [:], in: nil, contentWorld: .page) as? String
        else { throw PaneError.invalid }
        return report
      }
      if op == "network" {
        let body = """
          const list = window[Symbol.for('latent.network')] || [];
          const state = window[Symbol.for('latent.diagState')];
          if (state) state.seenNetErr = state.netErrSeq;
          const q = (filter || '').trim().toLowerCase();
          const rows = q === 'errors'
            ? list.filter((r) => !r.ok)
            : q
              ? list.filter((r) => (r.url + ' ' + r.method + ' ' + r.status).toLowerCase().includes(q))
              : list;
          if (!rows.length) return q ? 'No matching network requests recorded on this page.' : 'No network requests recorded on this page.';
          return rows.map((r, i) => `${i + 1}. [${r.kind} ${r.status || 'ERR'} ${r.ms}ms] ${r.method} ${r.url}${r.error ? ' — ' + r.error : ''}`).join('\\n').slice(-5200);
          """
        guard
          let report = try await page.callAsyncJavaScript(
            body, arguments: ["filter": args["value"] ?? ""], in: nil, contentWorld: .page) as? String
        else { throw PaneError.invalid }
        return report
      }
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
        const esc = (s) => (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(s) : String(s).replace(/([^a-zA-Z0-9_-])/g, '\\\\$1');
        const visible = (el) => {
          if (!el || el.hidden) return false;
          const style = getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
          const rect = el.getBoundingClientRect();
          return rect.width > 0 || rect.height > 0 || el.tagName === 'OPTION';
        };
        const cssPath = (el) => {
          if (!el || el.nodeType !== 1) return '';
          if (el.id) {
            const byId = '#' + esc(el.id);
            if (document.querySelectorAll(byId).length === 1) return byId;
          }
          for (const attr of ['data-testid', 'name', 'aria-label']) {
            const v = el.getAttribute(attr);
            if (v && v.length <= 80) {
              const sel = el.localName + '[' + attr + '=' + JSON.stringify(v) + ']';
              try { if (document.querySelectorAll(sel).length === 1) return sel; } catch {}
            }
          }
          if (el.localName === 'a' && el.getAttribute('href')) {
            const href = el.getAttribute('href');
            if (href.length <= 120) {
              const sel = 'a[href=' + JSON.stringify(href) + ']';
              try { if (document.querySelectorAll(sel).length === 1) return sel; } catch {}
            }
          }
          const parts = [];
          let cur = el;
          for (let d = 0; cur && cur.nodeType === 1 && cur !== document.body && d < 5; d++) {
            let part = cur.localName;
            if (cur.id) { parts.unshift('#' + esc(cur.id)); break; }
            const parent = cur.parentElement;
            if (parent) {
              const same = Array.from(parent.children).filter(c => c.localName === cur.localName);
              if (same.length > 1) part += ':nth-of-type(' + (same.indexOf(cur) + 1) + ')';
            }
            parts.unshift(part);
            const candidate = parts.join(' > ');
            try { if (document.querySelectorAll(candidate).length === 1) return candidate; } catch {}
            cur = parent;
          }
          return parts.join(' > ');
        };
        const labelOf = (el) => (el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('placeholder') || el.value || '').replace(/\\s+/g, ' ').trim().slice(0, 120);
        const match = () => selector ? document.querySelector(selector) : document.documentElement;
        if (op === 'wait') {
          const check = () => {
            const el = match();
            if (!el) return false;
            if (!value) return true;
            return ((el.innerText || el.textContent || '')).includes(value);
          };
          for (let i = 0; i < 100 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 100));
          if (!check()) throw Error(value ? 'Timed out waiting for text' : 'No matching element');
          return 'Found';
        }
        if (op === 'find') {
          return JSON.stringify(Array.from(document.querySelectorAll(selector)).slice(0, 25).map(el => {
            const info = {
              selector: cssPath(el),
              tag: el.localName,
              text: labelOf(el),
            };
            if (el.id) info.id = el.id.slice(0, 60);
            if (el.getAttribute('role')) info.role = el.getAttribute('role');
            if (el.getAttribute('type')) info.type = el.getAttribute('type');
            if (el.getAttribute('name')) info.name = el.getAttribute('name');
            if (el.getAttribute('placeholder')) info.placeholder = el.getAttribute('placeholder').slice(0, 80);
            if (el.getAttribute('href')) info.href = el.getAttribute('href').slice(0, 160);
            if ('value' in el && el.type !== 'password' && el.value) info.value = String(el.value).slice(0, 80);
            if (el.disabled) info.disabled = true;
            return info;
          }));
        }
        if (op === 'press') {
          const target = selector ? document.querySelector(selector) : (document.activeElement || document.body);
          if (!target) throw Error('No matching element');
          if (selector && typeof target.focus === 'function') target.focus();
          const key = value;
          const opts = { key, bubbles: true, cancelable: true };
          const down = target.dispatchEvent(new KeyboardEvent('keydown', opts));
          target.dispatchEvent(new KeyboardEvent('keypress', opts));
          target.dispatchEvent(new KeyboardEvent('keyup', opts));
          if (key === 'Enter' && down && target.form && target.matches('input, select')) {
            if (typeof target.form.requestSubmit === 'function') target.form.requestSubmit();
            else target.form.submit();
          }
          return 'Pressed ' + key;
        }
        const element = match();
        if (!element) throw Error('No matching element');
        switch (op) {
          case 'snapshot': {
            let source;
            if (format === 'html') {
              source = element.outerHTML;
            } else if (format === 'interactive') {
              const query = 'h1,h2,h3,h4,h5,h6,a[href],button,input,textarea,select,[role="button"],[role="link"],[role="tab"],[role="textbox"],[role="checkbox"],[role="switch"],[role="alert"],[contenteditable="true"]';
              const rows = [];
              const nodes = element.querySelectorAll(query);
              for (const el of nodes) {
                if (rows.length >= 120) break;
                if (!visible(el)) continue;
                const tag = el.localName;
                const role = el.getAttribute('role');
                const type = el.getAttribute('type');
                if (type === 'hidden') continue;
                const head = '[' + tag + (role ? ' role=' + role : '') + (type ? ' type=' + type : '') + (el.disabled ? ' disabled' : '') + ']';
                const label = labelOf(el);
                const extra = [];
                if (el.getAttribute('href')) extra.push('href=' + JSON.stringify(el.getAttribute('href').slice(0, 100)));
                if (el.getAttribute('placeholder')) extra.push('placeholder=' + JSON.stringify(el.getAttribute('placeholder').slice(0, 60)));
                if ('value' in el && type !== 'password' && tag !== 'button' && el.value) extra.push('value=' + JSON.stringify(String(el.value).slice(0, 60)));
                if (type === 'checkbox' || type === 'radio') extra.push('checked=' + Boolean(el.checked));
                const sel = cssPath(el);
                rows.push(head + (label ? ' ' + JSON.stringify(label) : '') + (extra.length ? ' ' + extra.join(' ') : '') + (sel ? ' -> ' + sel : ''));
              }
              source = rows.length ? rows.join('\\n') : 'No visible interactive elements found.';
            } else {
              source = (element.innerText || element.textContent || '').replace(/\\n{3,}/g, '\\n\\n');
            }
            const start = Number(offset), end = start + 4900;
            return source.slice(start, end) + (source.length > end ? '\\n[Continue at offset ' + end + ']' : '');
          }
          case 'click':
            element.scrollIntoView({ block: 'center', inline: 'center' });
            element.click();
            return 'Clicked ' + element.localName + (labelOf(element) ? ' ' + JSON.stringify(labelOf(element).slice(0, 60)) : '');
          case 'scroll':
            element.scrollIntoView({ block: 'center', inline: 'center' });
            return 'Scrolled';
          case 'fill': {
            if (element.isContentEditable) {
              element.focus();
              element.textContent = value;
              element.dispatchEvent(new Event('input', { bubbles: true }));
              element.dispatchEvent(new Event('change', { bubbles: true }));
              return 'Filled';
            }
            if (!element.matches('input, textarea, select') || ['password', 'file', 'hidden'].includes(element.type))
              throw Error('Not an editable text field');
            element.focus();
            if (element.localName === 'select') {
              const option = Array.from(element.options).find(o => o.value === value || o.text.trim() === value);
              if (option) element.value = option.value;
              else element.value = value;
            } else {
              const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
              const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
              if (setter) setter.call(element, value);
              else element.value = value;
            }
            element.dispatchEvent(new Event('input', { bubbles: true }));
            element.dispatchEvent(new Event('change', { bubbles: true }));
            return 'Filled';
          }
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
      if ["click", "fill", "press"].contains(op) {
        let hintBody = """
          await Promise.resolve();
          const s = window[Symbol.for('latent.diagState')];
          if (!s) return '';
          const notes = [];
          const newErr = s.errSeq - s.seenErr;
          const newNet = s.netErrSeq - s.seenNetErr;
          if (newErr > 0) notes.push(newErr + ' new console error' + (newErr === 1 ? '' : 's') + ' — call browser console');
          if (newNet > 0) notes.push(newNet + ' failed network request' + (newNet === 1 ? '' : 's') + ' — call browser network');
          return notes.length ? '\\n[Note: ' + notes.join('; ') + ']' : '';
          """
        if let hint = try? await page.callAsyncJavaScript(hintBody, arguments: [:], in: nil, contentWorld: .page) as? String,
          !hint.isEmpty
        {
          return result + hint
        }
      }
      return result
    }
    for _ in 0..<200 {
      if !page.isLoading { break }
      try await Task.sleep(nanoseconds: 100_000_000)
    }
    if page.isHidden, let failure = lastLoadError { throw PaneError.failed(failure) }
    guard !page.isLoading else { throw PaneError.loading }
    guard !page.isHidden, page.url != nil else { throw PaneError.missing }
    return Self.encode(info)
  }
}
