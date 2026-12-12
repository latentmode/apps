import { afterEach, beforeEach, expect, test } from "bun:test"
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Library } from "../apps/runner/db"
import { Runner } from "../apps/runner/runner"
import { projectTools } from "../apps/runner/project-tools"

let tmp: string
let root: string
beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "latent-tools-")))
  root = join(tmp, "Brain")
  mkdirSync(join(root, "src"), { recursive: true })
  writeFileSync(join(root, "README.md"), "Project evidence 751")
  writeFileSync(join(root, "src/main.ts"), "// entry\nconst label = 'needle-123'")
})
afterEach(() => rmSync(tmp, { recursive: true, force: true }))

function workspace(signal = new AbortController().signal) {
  const tools = projectTools(root, signal, () => {})
  return async (name: string, path: string, query?: string, line?: number) => {
    const result = await tools.execute({
      id: "call",
      type: "toolCall",
      name,
      arguments: { path, ...(query ? { query } : {}), ...(line ? { line } : {}) },
    })
    const part = result.content[0]
    return { error: result.isError, text: part.type === "text" ? part.text : "" }
  }
}

test("plain folders support bounded list, read and literal search without Git", async () => {
  const inspect = workspace()
  expect((await inspect("list_files", ".")).text).toBe("README.md\nsrc/")
  expect((await inspect("list_files", "src/")).text).toBe("src/main.ts")
  const read = await inspect("read_file", "./src/main.ts", undefined, 2)
  expect(read.text).toContain("needle-123")
  expect(read.text).not.toContain("entry")
  expect((await inspect("read_file", "src/main.ts", undefined, 2)).text).not.toContain("needle-123")
  expect((await inspect("search_files", "", "NEEDLE")).text).toContain("src/main.ts:2:")
  expect((await inspect("search_files", "src", "n.*e")).text).toContain("No matches")
})

test("list, search and direct reads honor boundaries, hidden files and nested ignore rules", async () => {
  const outside = join(tmp, "outside.txt")
  writeFileSync(outside, "needle-outside")
  symlinkSync(outside, join(root, "link.txt"))
  symlinkSync(tmp, join(root, "up"))
  linkSync(outside, join(root, "hard.txt"))
  writeFileSync(join(root, ".gitignore"), "ignored/\n/root.txt\nsrc/also.txt\n")
  writeFileSync(join(root, "src/.gitignore"), "*.log\n")
  writeFileSync(join(root, "binary.txt"), "\0needle-binary")
  const paths = [
    "ignored/item.txt",
    "root.txt",
    "src/also.txt",
    "src/local.log",
    "node_modules/a.ts",
    "credentials.json",
    ".env",
    "auth.pem",
    ".git/config",
  ]
  for (const path of paths) {
    mkdirSync(join(root, path, ".."), { recursive: true })
    writeFileSync(join(root, path), "needle-private")
  }
  const listing = await workspace()("list_files", "")
  expect(listing.text).not.toMatch(
    /ignored|\.env|credentials|root\.txt|\.git|auth\.pem|link.txt|node_modules/,
  )
  for (const path of [
    ...paths,
    ".gitignore",
    "../outside.txt",
    outside,
    "up/outside.txt",
    "link.txt",
    "hard.txt",
    "binary.txt",
    "src/../../outside.txt",
  ]) {
    expect((await workspace()("read_file", path)).error, path).toBe(true)
  }
  expect((await workspace()("list_files", "up")).error).toBe(true)
  const search = await workspace()("search_files", "", "needle")
  expect(search.text).toContain("needle-123")
  expect(search.text).not.toMatch(/needle-(private|outside|binary)/)
  expect((await workspace()("shell", "")).error).toBe(true)
})

test("tool budget, output size and stop are enforced by the runner", async () => {
  const controller = new AbortController()
  const inspect = workspace(controller.signal)
  writeFileSync(join(root, "long.md"), "x".repeat(200000))
  const result = await inspect("read_file", "long.md")
  expect(result.text.length).toBeLessThan(3650)
  expect(result.text).toContain("[Truncated]")
  for (let i = 0; i < 7; i++) await inspect("list_files", "")
  expect((await inspect("read_file", "README.md")).error).toBe(true)
  controller.abort()
  await expect(inspect("read_file", "README.md")).rejects.toThrow()
})

function streamReply(delta: Record<string, unknown>, reason = "stop") {
  const chunk = {
    id: "chatcmpl-1",
    object: "chat.completion.chunk",
    created: 1,
    model: "fixture",
    choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: reason }],
  }
  return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
    headers: { "Content-Type": "text/event-stream" },
  })
}

type RequestBody = {
  messages: { role: string; content: string; tool_call_id?: string }[]
  tools?: { function: { name: string } }[]
}

async function withFlint(reply: (body: RequestBody) => Response, check: (runner: Runner) => Promise<void>) {
  const oldPort = process.env.FLINT_PORT
  const db = new Library(":memory:")
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      if (new URL(req.url).pathname === "/v1/models") return Response.json({ data: [{ id: "fixture" }] })
      return reply((await req.json()) as RequestBody)
    },
  })
  try {
    process.env.FLINT_PORT = String(server.port)
    await check(new Runner(db))
  } finally {
    if (oldPort === undefined) delete process.env.FLINT_PORT
    else process.env.FLINT_PORT = oldPort
    server.stop(true)
    db.close()
  }
}

async function ask(r: Runner, prompt: string, project?: string, thread?: string) {
  const t = await r.begin({
    app: project ? "agent" : "chat",
    project,
    thread,
    choice: { engine: "flint", model: "fixture" },
    prompt,
  })
  while (r.active.has(t.id)) await Bun.sleep(5)
  const result = r.read(t.id)
  expect(result.messages.at(-1)?.error).toBeUndefined()
  return result
}
function readCall(id: string) {
  return streamReply(
    {
      tool_calls: [
        {
          index: 0,
          id,
          type: "function",
          function: { name: "read_file", arguments: JSON.stringify({ path: "README.md" }) },
        },
      ],
    },
    "tool_calls",
  )
}

test("Flint only sees files on demand, raw results stay out of follow-ups and Chat", async () => {
  const sent: RequestBody[] = []
  await withFlint(
    (body) => {
      sent.push(body)
      return sent.length === 1 || sent.length === 4
        ? readCall("call1")
        : streamReply({ content: "A music project." })
    },
    async (r) => {
      const project = r.addProject(root).id
      const t = await ask(r, "What do you understand from this project", project)
      expect(sent[0].messages[0].content).toContain("Brain")
      expect(sent[0].tools?.map((t) => t.function.name)).toEqual(["list_files", "read_file", "search_files"])
      expect(JSON.stringify(sent[0])).not.toContain("Project evidence")
      expect(sent[1].messages.at(-1)).toMatchObject({
        role: "tool",
        tool_call_id: "call1",
        content: expect.stringContaining("Project evidence 751"),
      })
      expect(t.messages.at(-1)?.activity).toEqual(["Read README.md"])
      expect(JSON.stringify(t)).not.toContain("Project evidence")
      await ask(r, "Thanks", project, t.id)
      expect(sent[2].messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"])
      expect(sent[2].messages[0]).toEqual(sent[0].messages[0])
      expect(JSON.stringify(sent[2])).not.toContain("Project evidence")
      writeFileSync(join(root, "README.md"), "Project evidence 872")
      await ask(r, "Check again", project, t.id)
      expect(sent[4].messages.at(-1)?.content).toContain("Project evidence 872")
      await ask(r, "Hi")
      expect(sent[5].tools).toBeUndefined()
      expect(sent[5].messages.map((m) => m.role)).toEqual(["user"])
    },
  )
})

test("repeated tool requests terminate with a bounded final pass", async () => {
  let requests = 0
  await withFlint(
    (body) => {
      requests++
      if (requests > 6) return new Response("Too many", { status: 400 })
      return body.tools?.length ? readCall("call" + requests) : streamReply({ content: "Done." })
    },
    async (r) => {
      const t = await ask(r, "Explain", r.addProject(root).id)
      expect(requests).toBeLessThanOrEqual(6)
      expect(t.messages.at(-1)?.text).toBe("Done.")
      expect(t.messages.at(-1)?.activity).toEqual(["Read README.md"])
    },
  )
})
