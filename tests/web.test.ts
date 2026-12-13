import { test, expect } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, existsSync, readFileSync, realpathSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BrowserChannel, browserAction, type BrowserAction } from "../apps/runner/browser"
import {
  publicURL,
  publicAddress,
  publicQuery,
  searchResults,
  checkDownload,
  pageText,
  retrieve,
} from "../apps/runner/web"
import { projectTools } from "../apps/runner/project-tools"

const url = new URL("https://example.com/guide/title")
test("browser output identifies its action and tab without losing the observed value", async () => {
  const options = {
    signal: new AbortController().signal,
    path: "",
    activity: () => {},
    access: "full" as const,
    approve: async () => false,
  }
  expect(projectTools("/unused", options).tools.some((t) => t.name === "browser")).toBe(false)
  const tools = projectTools("/unused", {
    ...options,
    browser: async (c) =>
      c.action === "inspect" ? JSON.stringify({ documentID: "doc", url: url.href }) : "9841",
  })
  const result = await tools.execute({
    type: "toolCall",
    id: "eval",
    name: "browser",
    arguments: { action: "evaluate", tabID: "a1", script: "window.testCount" },
  })
  expect(result.content[0]).toMatchObject({
    text: expect.stringMatching(/browser\.evaluate on tab a1[\s\S]*9841/),
  })
})
const page = {
  url,
  type: "text/html",
  data: Buffer.from(
    '<h1>Guide</h1><script>hidden()</script><a href="./a.epub">EPUB</a><a href="javascript:void(0)">bad</a><div hidden>trap</div>',
  ),
}
const results = {
  result: {
    content: [
      {
        type: "text",
        text: "Title: Guide\nURL: https://example.com/guide/title\nHighlights:\nSome text\nTitle: Other\nURL: https://example.net/\nText: Other results",
      },
    ],
  },
}
const epub = Buffer.from("PK\x03\x04\0mimetypeapplication/epub+zip\0")

test("web results support JSON and SSE, resolve links, keep raw source separate", () => {
  const raw = JSON.stringify(results)
  const found = searchResults("event: message\ndata: " + raw + "\n\n")
  expect(found.sources).toHaveLength(2)
  expect(searchResults(raw)).toEqual(found)
  expect(pageText(page, "markdown")).toContain("https://example.com/guide/a.epub")
  expect(pageText(page, "markdown")).not.toMatch(/hidden|trap|javascript:/)
  expect(pageText(page, "html")).toContain("<script>")
  expect(() => checkDownload("a.epub", page)).toThrow("HTML")
  expect(() =>
    checkDownload("a.epub", { ...page, type: "application/epub+zip", data: Buffer.from("bad") }),
  ).toThrow("signature")
  expect(() => publicQuery("token=123")).toThrow()
  expect(() => publicQuery("/Users/me/temp")).toThrow()
})

test("reject local targets, hidden credentials, redirects to private networks and oversized bodies", async () => {
  for (const addr of [
    "0.0.0.0",
    "127.0.0.1",
    "10.0.0.1",
    "192.168.1.1",
    "172.18.3.1",
    "169.254.169.254",
    "100.100.0.2",
    "::1",
  ]) {
    expect(publicAddress(addr)).toBe(false)
  }
  for (const input of [
    "https://name:x@example.org",
    "https://localhost:3300",
    "https://2130706433/",
    "https://[::1]/",
    "https://server.local",
    "file:///tmp",
    "http://example.org",
    "https://example.org?access_token=x",
  ]) {
    expect(() => publicURL(input)).toThrow()
  }
  const signal = new AbortController().signal
  let count = 0
  await expect(
    retrieve(
      url,
      1000,
      signal,
      30,
      async () => [++count === 1 ? "93.184.216.34" : "127.0.0.1"],
      async (u, ip) => {
        expect(ip).toBe("93.184.216.34")
        return { ...page, status: 302, location: "https://different.example.org" }
      },
    ),
  ).rejects.toThrow("public")
  expect(count).toBe(2)
  await expect(
    retrieve(
      url,
      4,
      signal,
      30,
      async () => ["93.184.216.34"],
      async () => ({ ...page, status: 200 }),
    ),
  ).rejects.toThrow("oversized")
})

test("web tools get approvals, preserve binary files and never replace a file or traverse links", async () => {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "latent-web-test-")))
  const root = join(tmp, "project")
  mkdirSync(root)
  try {
    symlinkSync(tmp, join(root, "alias"))
    const calls: string[] = []
    const prompts: string[] = []
    const web = {
      websearch: async (q: string) => {
        calls.push(q)
        return searchResults(JSON.stringify(results))
      },
      retrieve: async (u: URL) => {
        calls.push(u.pathname)
        return u.pathname.endsWith(".epub") ? { url: u, data: epub, type: "application/epub+zip" } : page
      },
    }
    const tools = (allow: boolean) =>
      projectTools(
        root,
        {
          path: "",
          signal: new AbortController().signal,
          access: "auto",
          activity: () => {},
          approve: async (title) => {
            prompts.push(title)
            return allow
          },
        },
        web,
      )
    const call = (name: string, args: Record<string, string>, allow = true) =>
      tools(allow).execute({ type: "toolCall", id: "1", name, arguments: args })
    expect((await call("websearch", { query: "a book" }, false)).isError).toBe(true)
    expect(calls).toHaveLength(0)
    expect((await call("websearch", { query: "a book" })).isError).toBe(false)
    expect((await call("webfetch", { url: url.href })).isError).toBe(false)
    const file = { url: "https://example.com/guide/a.epub", path: "books/a.epub" }
    expect((await call("webfetch", { url: file.url })).content[0]).toMatchObject({
      text: expect.stringContaining("signature matched"),
    })
    expect(existsSync(join(root, "books"))).toBe(false)
    expect((await call("download_file", file, false)).isError).toBe(true)
    expect(existsSync(join(root, "books"))).toBe(false)
    expect((await call("download_file", file)).isError).toBe(false)
    expect(readFileSync(join(root, file.path))).toEqual(epub)
    for (const path of [file.path, "../a.epub", "alias/a.epub", ".hidden/file", "env.txt", "/tmp/foo"]) {
      expect((await call("download_file", { ...file, path })).isError).toBe(true)
    }
    expect(calls).toHaveLength(4)
    expect(prompts).toHaveLength(6)
    expect(existsSync(join(tmp, "a.epub"))).toBe(false)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test("download landing page may refresh only to the same file and keeps temporary links private", async () => {
  const published = new URL("https://example.org/book.epub")
  const refresh = async (link: string) => {
    const first = Buffer.from('<meta http-equiv="refresh" content="0; url=' + link + '">')
    const res = await retrieve(
      published,
      1024,
      new AbortController().signal,
      20,
      async () => ["93.184.216.34"],
      async (u) =>
        u.search
          ? { status: 200, type: "application/epub+zip", data: epub }
          : { status: 200, type: "text/html", data: first },
    )
    expect(res.url.href).toEqual(published.href)
    return res
  }
  expect((await refresh("/book.epub?download-token=temporary")).data).toEqual(epub)
  expect((await refresh("https://other.example.org/book.epub?t=2")).type).toBe("text/html")
  expect((await refresh("/different.epub?t=1")).type).toBe("text/html")
})

test("pane commands bind to the sending window and thread, cannot replay, and stop cleanly", async () => {
  const channel = new BrowserChannel()
  const ctl = new AbortController()
  const execute = channel.connect("thread", "desktop", ctl.signal, () => {})
  const result = execute({ action: "tabs.list" })
  expect(channel.claim("thread", "other")).toBeUndefined()
  expect(channel.claim("other", "desktop")).toBeUndefined()
  const command = channel.claim("thread", "desktop")!
  expect(channel.claim("thread", "desktop")).toBeUndefined()
  const response = { id: "thread", request: command.id, browser: "desktop", value: "[]" }
  expect(channel.respond({ ...response, browser: "other" })).toBe(false)
  expect(channel.respond({ ...response, request: "stale" })).toBe(false)
  expect(channel.respond(response)).toBe(true)
  expect(await result).toBe("[]")
  expect(channel.respond(response)).toBe(false)
  const pending = execute({ action: "tabs.list" })
  ctl.abort()
  await expect(pending).rejects.toThrow("stopped")
  expect(channel.claim("thread", "desktop")).toBeUndefined()
})

test("browser evaluation checks its document, exposes the exact script for consent and refuses stale access", async () => {
  const calls: BrowserAction[] = []
  const run = async (action: BrowserAction) => {
    calls.push(action)
    return action.action === "inspect" ? JSON.stringify({ documentID: "d1", url: url.href }) : "Title"
  }
  const evaluate = { action: "evaluate", tabID: "t1", script: "document.title" }
  await expect(
    browserAction(evaluate, run, async (title, detail, auto) => {
      expect(detail).toBe(url.href + "\n\ndocument.title")
      expect(auto).toBe(true)
      throw Error("declined")
    }),
  ).rejects.toThrow("declined")
  expect(calls.map((x) => x.action)).toEqual(["inspect"])
  const allow = async () => {}
  expect(await browserAction(evaluate, run, allow)).toBe("Title")
  expect(calls.at(-1)).toEqual({ ...evaluate, documentID: "d1" })
  await expect(browserAction({ action: "evaluate", script: "1" }, run, allow)).rejects.toThrow("tabID")
  await expect(
    browserAction({ action: "tabs.open", url: "http://localhost:3300" }, run, allow),
  ).rejects.toThrow()
  await expect(
    browserAction({ action: "tabs.open", url: "javascript:void(0)" }, run, allow),
  ).rejects.toThrow()
  expect(await browserAction({ action: "tabs.open", url: "http://localhost:5173" }, run, allow)).toBe("Title")
  await expect(browserAction({ action: "inspect" }, run, allow)).rejects.toThrow("Unknown")
  expect(await browserAction({ action: "snapshot", tabID: "t1", format: "interactive" }, run, allow)).toBe(
    "Title",
  )
  expect(calls.at(-1)).toMatchObject({ action: "snapshot", format: "interactive" })
  expect(await browserAction({ action: "console", tabID: "t1" }, run, allow)).toBe("Title")
  expect(await browserAction({ action: "network", tabID: "t1", value: "errors" }, run, allow)).toBe("Title")
  expect(calls.at(-1)).toMatchObject({ action: "network", value: "errors" })
  expect(await browserAction({ action: "press", tabID: "t1", value: "Enter" }, run, allow)).toBe("Title")
  expect(await browserAction({ action: "wait", tabID: "t1", value: "Ready" }, run, allow)).toBe("Title")
  await expect(browserAction({ action: "wait", tabID: "t1" }, run, allow)).rejects.toThrow("selector or text")
})

test("browser screenshot attaches image content for vision models and rejects text-only models", async () => {
  const shot = JSON.stringify({
    mimeType: "image/jpeg",
    data: "/9j/4AAQSkZJRg==",
    width: 640,
    height: 480,
    url: url.href,
  })
  const activities: { msg: string; body?: string }[] = []
  const make = (textOnly: boolean) =>
    projectTools("/unused", {
      signal: new AbortController().signal,
      path: "",
      activity: (msg, detail) => activities.push({ msg, body: detail?.body }),
      access: "auto",
      approve: async () => false,
      textOnly,
      browser: async (c) =>
        c.action === "inspect" ? JSON.stringify({ documentID: "doc", url: url.href }) : shot,
    })
  const rejected = await make(true).execute({
    type: "toolCall",
    id: "s1",
    name: "browser",
    arguments: { action: "screenshot", tabID: "a1" },
  })
  expect(rejected.isError).toBe(true)
  expect(rejected.content[0]).toMatchObject({ text: expect.stringContaining("only supports text") })
  const ok = await make(false).execute({
    type: "toolCall",
    id: "s2",
    name: "browser",
    arguments: { action: "screenshot", tabID: "a1" },
  })
  expect(ok.isError).toBe(false)
  expect(ok.content).toEqual([
    { type: "text", text: expect.stringContaining("640×480") },
    { type: "image", mimeType: "image/jpeg", data: "/9j/4AAQSkZJRg==" },
  ])
  expect(activities.at(-1)?.body).not.toContain("/9j/")
})
