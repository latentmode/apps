import { lookup } from "node:dns/promises"
import { isIPv4 } from "node:net"
import { parse, type DefaultTreeAdapterTypes as DOM } from "parse5"
import { Type } from "typebox"
import type { Tool } from "@earendil-works/pi-ai"
import type { WebSource } from "../../packages/protocol"
import { ToolError } from "./project-edit"

export const webTools: Tool[] = [
  {
    name: "websearch",
    description:
      "Search the public web with Exa. Send only a public query, never private project data. Use webfetch to verify results.",
    parameters: Type.Object({ query: Type.String() }),
  },
  {
    name: "webfetch",
    description:
      "Read a public HTTPS page and its links as markdown (default), text or raw html. Continue at a character offset. On direct .epub and .pdf links check the file signature without saving. For live DOM use browser.",
    parameters: Type.Object({
      url: Type.String(),
      format: Type.Optional(Type.String()),
      offset: Type.Optional(Type.Integer({ minimum: 0 })),
      timeout: Type.Optional(Type.Integer({ minimum: 1, maximum: 120 })),
    }),
  },
  {
    name: "download_file",
    description:
      "Save a direct HTTPS file (including binary EPUB or PDF, up to 25 MiB) to a new project-relative path. Only when the user requests saving a file. Never overwrites.",
    parameters: Type.Object({ url: Type.String(), path: Type.String() }),
  },
]

const MiB = 1024 * 1024
export const downloadLimit = 25 * MiB
export const pageLimit = 3 * MiB
const unsafe =
  /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]|(?:bearer\s+\S+|(?:api[_-]?key|access[_-]?token|password|secret|signature|token)\s*[:=]|sk-[a-z\d_-]{16,})/i
export function publicQuery(v: unknown) {
  if (
    typeof v !== "string" ||
    !v.trim() ||
    v.length > 420 ||
    unsafe.test(v) ||
    /\/(?:Users|home)\/|PRIVATE KEY/.test(v)
  )
    throw new ToolError("Provide a short public search query without secrets or local paths.")
  return v.trim()
}
export function publicURL(v: unknown, base?: URL) {
  const fail = new ToolError("Use a public HTTPS URL without credentials or custom ports.")
  if (typeof v !== "string" || !v.trim() || v.length > 2048 || unsafe.test(v)) throw fail
  let u: URL
  try {
    u = new URL(v, base)
  } catch {
    throw fail
  }
  if (
    u.protocol !== "https:" ||
    u.username ||
    u.password ||
    u.port ||
    !validHost(u.hostname) ||
    unsafe.test(u.searchParams.toString()) ||
    u.href.length > 2048
  )
    throw fail
  u.hash = ""
  return u
}
function validHost(host: string) {
  return (
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]+$/i.test(host) &&
    !/\.(localhost|local|internal|invalid|test|home|lan|arpa|onion)$/i.test(host)
  )
}

// Use IPv4 only. The exact public address that passed validation is pinned
// for that hop. curl still validates TLS against the original DNS hostname.
export function publicAddress(address: string) {
  if (!isIPv4(address)) return false
  const [a, b, c] = address.split(".").map(Number)
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  )
}
async function readBounded(stream: ReadableStream<Uint8Array>, limit: number) {
  const reader = stream.getReader()
  const parts: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return Buffer.concat(parts, size)
      size += value.length
      if (size > limit) throw new ToolError("Web response exceeds the size limit.")
      parts.push(value)
    }
  } finally {
    void reader.cancel().catch(() => {})
  }
}

type Hop = { status: number; type: string; location?: string; data: Buffer }
async function get(url: URL, address: string, limit: number, signal: AbortSignal): Promise<Hop> {
  signal.throwIfAborted()
  // No shell, curlrc, netrc, proxies, cookies or automatic redirect following.
  const child = Bun.spawn(
    [
      "/usr/bin/curl",
      "-q",
      "--silent",
      "--globoff",
      "--proto",
      "=https",
      "--noproxy",
      "*",
      "--resolve",
      url.hostname + ":443:" + address,
      "--max-filesize",
      String(limit),
      "--max-time",
      "120",
      "--connect-timeout",
      "10",
      "--user-agent",
      "LatentAgent/0.1",
      "--write-out",
      "%{stderr}%{http_code}\n%{content_type}\n%{redirect_url}",
      "--config",
      "-",
    ],
    {
      env: {},
      stdin: Buffer.from("url = " + JSON.stringify(url.href) + "\n"),
      stdout: "pipe",
      stderr: "pipe",
    },
  )
  const stop = () => {
    if (child.exitCode === null) child.kill()
  }
  signal.addEventListener("abort", stop, { once: true })
  try {
    const [data, meta, code] = await Promise.all([
      readBounded(child.stdout, limit),
      readBounded(child.stderr, 8192),
      child.exited,
    ])
    signal.throwIfAborted()
    if (code !== 0)
      throw new ToolError(
        code === 63
          ? "Web response exceeds the size limit."
          : "Could not connect to the HTTPS site. Check the address or try a different source.",
      )
    const [status, type, location] = meta.toString().split("\n")
    return { status: Number(status), type: type.split(";")[0].trim().toLowerCase(), location, data }
  } finally {
    signal.removeEventListener("abort", stop)
    stop()
  }
}

// Some publishers return a zero-delay download page, with an ephemeral query
// added to the same file. Keep this URL out of argv, tool output and history.
function fileRefresh(url: URL, body: Buffer) {
  const html = parse(body.subarray(0, 32768).toString("utf8")).childNodes.find(
    (n): n is DOM.Element => "tagName" in n && n.tagName === "html",
  )
  const head = html?.childNodes.find((n): n is DOM.Element => "tagName" in n && n.tagName === "head")
  for (const n of head?.childNodes ?? []) {
    if (!("tagName" in n) || n.tagName !== "meta") continue
    const attrs = Object.fromEntries(n.attrs.map((a) => [a.name, a.value]))
    if (attrs["http-equiv"]?.toLowerCase() !== "refresh") continue
    const match = attrs.content?.match(/^\s*0\s*;\s*url\s*=\s*['"]?([^'"]+)['"]?\s*$/i)
    if (!match) continue
    const next = URL.parse(match[1], url)
    if (
      next &&
      !next.username &&
      !next.password &&
      next.origin === url.origin &&
      next.pathname === url.pathname &&
      next.search &&
      next.search !== url.search &&
      next.href.length <= 4096
    )
      return next
  }
}
export async function retrieve(
  start: URL,
  limit: number,
  parent: AbortSignal,
  seconds = 30,
  resolve = async (host: string) => (await lookup(host, { family: 4, all: true })).map((x) => x.address),
  request = get,
) {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(seconds * 1000)])
  let url = publicURL(start.href)
  let published: URL | undefined
  try {
    for (let i = 0; i <= 5; i++) {
      signal.throwIfAborted()
      const addresses = await resolve(url.hostname)
      if (!addresses.length || !addresses.every(publicAddress))
        throw new ToolError(
          "Only public websites can be fetched. Use the attached browser for a local development page.",
        )
      signal.throwIfAborted()
      const res = await request(url, addresses[0], limit, signal)
      signal.throwIfAborted()
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        url = publicURL(res.location, url)
        continue
      }
      if (res.status !== 200)
        throw new ToolError("Website returned HTTP " + res.status + ". Try another source.")
      if (!res.data.length || res.data.length > limit) throw new ToolError("Empty or oversized response.")
      if (!published && res.type.includes("html") && /\.(?:epub|pdf|zip)$/i.test(url.pathname)) {
        const next = fileRefresh(url, res.data)
        if (next) {
          published = url
          url = next
          continue
        }
      }
      return { url: published ?? url, type: res.type, data: res.data }
    }
    throw new ToolError("Too many redirects.")
  } catch (e) {
    parent.throwIfAborted()
    if (e instanceof ToolError) throw e
    throw new ToolError(signal.aborted ? "Web request timed out." : "Could not reach this public website.")
  }
}

export type WebPage = Awaited<ReturnType<typeof retrieve>>
function compact(s: string) {
  return s.replace(/\s+/g, " ").trim()
}
export function pageText(page: WebPage, format: string) {
  const { url, type, data } = page
  if (!/^(text\/|application\/(?:[\w.+-]*\+)?(?:json|xml)$)/.test(type) || data.includes(0))
    throw new ToolError("This is a binary file. Use download_file if the user wants it saved.")
  const raw = data.toString("utf8")
  if (format === "html" || !type.includes("html")) return raw
  const out: string[] = []
  const links = new Map<string, string>()
  function visit(n: DOM.Node, depth: number) {
    if (depth > 90) return
    if ("value" in n) {
      out.push(n.value.replace(/\s+/g, " "))
      return
    }
    if (!("childNodes" in n)) return
    const tag = "tagName" in n ? n.tagName : ""
    if (/^(script|style|noscript|svg|iframe|template|canvas|nav|footer|form)$/.test(tag)) return
    if (
      "attrs" in n &&
      n.attrs.some((a) => a.name === "hidden" || (a.name === "aria-hidden" && a.value === "true"))
    )
      return
    const block = /^(h[1-6]|title|p|div|section|article|li|tr|br|pre)$/.test(tag)
    if (block) out.push("\n")
    if (format === "markdown") {
      if (/^h[1-6]$/.test(tag)) out.push("#".repeat(Number(tag[1])) + " ")
      if (tag === "li") out.push("- ")
    }
    const begin = out.length
    for (const child of n.childNodes) visit(child, depth + 1)
    if (tag === "a" && "attrs" in n && format === "markdown") {
      const href = n.attrs.find((a) => a.name === "href")?.value
      if (href && !href.startsWith("#")) {
        try {
          const link = publicURL(href, url).href
          const label = compact(out.slice(begin).join(" ")).slice(0, 120) || "Link"
          links.set(link, label)
          out.push(" (" + link + ")")
        } catch {
          /* Keep the label for unsupported links. */
        }
      }
    }
    if (block) out.push("\n")
  }
  visit(parse(raw), 0)
  const files = [...links]
    .filter(([href]) => /\.(epub|pdf|zip|gz|csv|mp3)(?:$|\?)/i.test(href))
    .slice(0, 8)
    .map(([url, title]) => `[${title}](${url})`)
  return [
    ...files,
    out
      .join("")
      .replace(/[ \t]*\n[\s\n]*/g, "\n")
      .trim(),
  ].join("\n")
}
export function checkDownload(path: string, page: WebPage) {
  const { data, type } = page
  const html =
    type.includes("html") || /^(?:<!doctype html|<html\b)/i.test(data.subarray(0, 512).toString().trim())
  if (html && !/\.html?$/i.test(path))
    throw new ToolError(
      "This URL returned an HTML page. Inspect it with webfetch and use a direct file link.",
    )
  if (
    /\.epub$/i.test(path) &&
    (!data.subarray(0, 4).equals(Buffer.from("PK\x03\x04")) ||
      !data.subarray(0, 256).includes("application/epub+zip"))
  )
    throw new ToolError("The response lacks the EPUB file signature. Check the direct download URL.")
  if (/\.pdf$/i.test(path) && !data.subarray(0, 8).toString().startsWith("%PDF-"))
    throw new ToolError("The response lacks the PDF file signature.")
}

export function searchResults(raw: string) {
  const sources: WebSource[] = []
  const passages: string[] = []
  const events = raw.startsWith("{")
    ? [raw]
    : raw
        .split(/\r?\n/)
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trim())
  for (const event of events) {
    if (!event || event === "[DONE]") continue
    const packet = JSON.parse(event)
    if (packet.error || packet.result?.isError)
      throw new ToolError("Exa search failed or reached its rate limit. Try a direct public URL.")
    for (const part of packet.result?.content ?? []) {
      if (typeof part.text !== "string") continue
      for (const entry of part.text.split(/(?=^Title: )/m)) {
        const hit = entry.match(/^Title: (.+?)\r?\nURL: (\S+)([\s\S]*)$/)
        if (!hit || sources.length >= 6) continue
        let url: string
        try {
          url = publicURL(hit[2]).href
        } catch {
          continue
        }
        if (sources.some((s) => s.url === url)) continue
        const title = compact(hit[1]).slice(0, 160)
        sources.push({ title, url })
        const excerpt = compact(
          hit[3].replace(/^(?:Author|Published):.*$/gm, "").replace(/^(?:Highlights|Text):/gm, ""),
        ).slice(0, 390)
        passages.push([title, url, excerpt].join("\n"))
      }
    }
  }
  if (!sources.length)
    throw new ToolError("No usable public HTTPS search results. Try another query or a direct URL.")
  return { sources, text: passages.join("\n\n") }
}

export async function websearch(query: string, signal: AbortSignal) {
  try {
    const res = await fetch("https://mcp.exa.ai/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "web_search_exa", arguments: { query, numResults: 6, contextMaxCharacters: 5500 } },
      }),
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
    })
    if (!res.ok || !res.body)
      throw new ToolError("Exa search returned HTTP " + res.status + ". Try a direct URL.")
    return searchResults((await readBounded(res.body, MiB)).toString().trim())
  } catch (e) {
    signal.throwIfAborted()
    if (e instanceof ToolError) throw e
    throw new ToolError("Exa search unavailable. Try a direct URL or retry later.")
  }
}
