import type { Tool } from "@earendil-works/pi-ai"
import { Type } from "typebox"
import { uid, type BrowserCommand } from "../../packages/protocol"
import { ToolError } from "./project-edit"
import { publicURL } from "./web"

export type BrowserAction = Omit<BrowserCommand, "id">
export type BrowserCall = (action: BrowserAction) => Promise<string>
export type Authorize = (title: string, detail: string, confirmAuto?: boolean) => Promise<void>

// One-use, in-memory requests bound to the desktop that sent the turn.
// No arguments are broadcast through state, stored in SQLite or replayed.
export class BrowserChannel {
  private pending = new Map<
    string,
    {
      owner: string
      command: BrowserCommand
      sent: boolean
      finish: (value?: string, error?: string) => void
    }
  >()
  connect(thread: string, owner: string, signal: AbortSignal, notify: () => void): BrowserCall {
    return async (action) => {
      signal.throwIfAborted()
      if (this.pending.has(thread)) throw new ToolError("Another browser command is running.")
      return new Promise<string>((resolve, reject) => {
        const command = { ...action, id: uid() }
        const cancel = () => finish(undefined, "Browser action stopped.")
        const timer = setTimeout(
          () => finish(undefined, "The attached browser timed out. Inspect the tab before retrying."),
          30000,
        )
        const finish = (value?: string, error?: string) => {
          clearTimeout(timer)
          signal.removeEventListener("abort", cancel)
          this.pending.delete(thread)
          if (error) reject(new ToolError(error.slice(0, 500)))
          else resolve(value ?? "")
        }
        signal.addEventListener("abort", cancel, { once: true })
        this.pending.set(thread, { owner, command, sent: false, finish })
        notify()
      })
    }
  }
  claim(id: string, owner?: string) {
    const p = this.pending.get(id)
    if (!p || p.owner !== owner || p.sent) return
    p.sent = true
    return p.command
  }
  respond(data: { id: string; browser: string; request: string; value?: string; error?: string }) {
    const p = this.pending.get(data.id)
    if (!p?.sent || p.owner !== data.browser || p.command.id !== data.request) return false
    const limit = p.command.action === "screenshot" ? 600_000 : 24_000
    if (typeof data.error === "string" && data.error) p.finish(undefined, data.error)
    else if (typeof data.value === "string" && data.value.length <= limit) p.finish(data.value)
    else p.finish(undefined, "Invalid browser response. Request a smaller result.")
    return true
  }
}

const actions = [
  "tabs.list",
  "tabs.open",
  "tabs.focus",
  "tabs.close",
  "navigate",
  "back",
  "forward",
  "reload",
  "stop",
  "snapshot",
  "find",
  "console",
  "network",
  "screenshot",
  "evaluate",
  "click",
  "fill",
  "press",
  "scroll",
  "wait",
]
export const browserTool: Tool = {
  name: "browser",
  description:
    "Control the attached Mac WebKit pane. Call tabs.list for existing tabs or tabs.open with url. Pass the returned tabID on every other call. snapshot returns rendered text, format interactive (visible controls and headings with CSS selectors), or format html (optional selector and offset). console lists page console errors, warnings and uncaught exceptions. network lists fetch/XHR requests (optional value='errors' or URL substring filter). screenshot captures the tab for vision models. find returns matching elements with selectors and attributes. click, fill, press (value=key, optional selector), scroll and wait (selector and/or value text) interact with the page. evaluate runs script as a JS expression or async function body with return. Never access secrets, accounts or unrelated pages.",
  parameters: Type.Object({
    action: Type.Unsafe<string>({ type: "string", enum: actions }),
    tabID: Type.Optional(Type.String()),
    url: Type.Optional(Type.String()),
    selector: Type.Optional(Type.String()),
    format: Type.Optional(Type.String()),
    offset: Type.Optional(Type.Integer({ minimum: 0 })),
    value: Type.Optional(Type.String()),
    script: Type.Optional(Type.String()),
  }),
}
function field(v: unknown, limit: number, label: string, empty = false) {
  if (
    typeof v !== "string" ||
    (!empty && !v.trim()) ||
    v.length > limit ||
    /[\x00\u202a-\u202e\u2066-\u2069]/.test(v)
  )
    throw new ToolError("Provide a valid " + label + ".")
  return v
}
function pageURL(input: unknown) {
  const url = URL.parse(field(input, 2048, "URL"))
  if (!url || url.username || url.password || url.port === "3300") throw new ToolError("Invalid page URL.")
  if (
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
    ["http:", "https:"].includes(url.protocol)
  )
    return url.href
  publicURL(url.href)
  return url.href
}
export async function browserAction(args: Record<string, unknown>, call: BrowserCall, authorize: Authorize) {
  const action = field(args.action, 24, "browser action")
  if (!actions.includes(action)) throw new ToolError("Unknown browser operation. Start with tabs.list.")
  const command: BrowserAction = { action }
  if (action === "navigate" || action === "tabs.open") command.url = pageURL(args.url)
  if (action === "evaluate") command.script = field(args.script, 12000, "script")
  if (action === "fill") command.value = field(args.value, 4000, "value", true)
  if (action === "press") command.value = field(args.value, 64, "key value")
  if (action === "wait" && args.value !== undefined) command.value = field(args.value, 500, "text value")
  if (action === "network" && args.value !== undefined)
    command.value = field(args.value, 200, "network filter")
  if (
    ["find", "click", "fill", "scroll"].includes(action) ||
    (["snapshot", "press", "wait"].includes(action) && args.selector !== undefined)
  )
    command.selector = field(args.selector, 500, "CSS selector")
  if (action === "wait" && !command.selector && !command.value)
    throw new ToolError("Provide a CSS selector or text value to wait for.")
  if (action === "snapshot") {
    command.format = args.format === "html" ? "html" : args.format === "interactive" ? "interactive" : "text"
    if (args.offset !== undefined) {
      if (!Number.isSafeInteger(args.offset) || Number(args.offset) < 0)
        throw new ToolError("Use a nonnegative character offset.")
      command.offset = String(args.offset)
    }
  }
  let target = ""
  if (action !== "tabs.list" && action !== "tabs.open") {
    command.tabID = field(args.tabID, 80, "tabID from tabs.list or tabs.open")
    const meta = JSON.parse(await call({ action: "inspect", tabID: command.tabID }))
    command.documentID = field(meta.documentID, 80, "current document ID")
    target = field(meta.url, 2048, "current page URL")
  }
  const mutation = !["tabs.list", "snapshot", "find", "wait", "console", "network", "screenshot"].includes(
    action,
  )
  await authorize(
    action === "evaluate" ? "Run JavaScript in this tab?" : "Allow browser " + action + "?",
    [target, command.url, command.selector, command.value, command.script].filter(Boolean).join("\n\n") ||
      "List the attached tabs in this conversation.",
    mutation,
  )
  return call(command)
}
