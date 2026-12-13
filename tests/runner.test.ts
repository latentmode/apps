import { test, expect, afterEach, beforeEach } from "bun:test"
import { Library } from "../apps/runner/db"
import { Runner } from "../apps/runner/runner"
import { serve } from "../apps/runner/http"
import { project, changes } from "../apps/runner/projects"
import { argsFor, transcript } from "../apps/runner/sessions"
import { history, instructions, localModels } from "../apps/runner/providers"
import {
  cursor,
  mergeReply,
  type Character,
  type Story,
  type Send,
  type Thread,
  uid,
} from "../packages/protocol"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs"
import { createHmac } from "node:crypto"

let tmp: string
let db: Library
const char: Character = {
  id: "",
  kind: "character",
  title: "Eli",
  updated: 0,
  portrait: "",
  bio: "Keeper of the lighthouse",
  color: 0,
  scenario: "Storm",
  voice: "Calm",
  greeting: "Good evening",
}
const story: Story = {
  id: "",
  kind: "story",
  title: "The lantern",
  updated: 0,
  cast: [],
  notes: "Harbor",
  text: "The ferry was late.",
}
const send: Send = {
  app: "chat",
  prompt: "Hi",
  choice: { engine: "openrouter", model: "fixture" },
}
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "latent-test-"))
  db = new Library(":memory:")
})
afterEach(() => {
  db.close()
  rmSync(tmp, { recursive: true, force: true })
})
test("loopback, host, origin, authentication, CSP and one-use browser tickets", async () => {
  const key = "a".repeat(64),
    server = serve(new Runner(db), key, ".", 0)
  const url = "http://127.0.0.1:" + server.port
  const ticket = (headers: Record<string, string> = {}) =>
    fetch(url + "/api/ticket", {
      method: "POST",
      body: "{}",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + key, ...headers },
    })
  try {
    expect(server.hostname).toBe("127.0.0.1")
    expect((await fetch(url + "/scenes")).status).toBe(200)
    expect((await fetch(url + "/scenes/other")).status).toBe(404)
    const nonce = uid()
    const r = await fetch(url + "/health?challenge=" + nonce)
    expect(((await r.json()) as { proof: string }).proof).toBe(
      createHmac("sha256", key)
        .update("latent-launch:" + nonce)
        .digest("hex"),
    )
    expect((await ticket({ Origin: "https://example.org" })).status).toBe(403)
    expect((await ticket({ Host: "localhost:" + server.port })).status).toBe(403)
    expect((await ticket({ Authorization: "" })).status).toBe(401)
    expect((await ticket({ "Content-Type": "text/plain" })).status).toBe(415)
    const page = await fetch(url + "/chat")
    expect(page.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'")
    expect(page.headers.has("access-control-allow-origin")).toBe(false)
    expect((await fetch(url + "/apps/runner/main.ts")).status).toBe(404)
    const res = await ticket({ Origin: url })
    const { key: token } = (await res.json()) as { key: string }
    const open = () =>
      fetch(url + "/api/redeem", { method: "POST", headers: { Authorization: "Ticket " + token } })
    expect((await open()).status).toBe(200)
    expect((await open()).status).toBe(401)
  } finally {
    await server.stop(true)
  }
})
test("windows share Flint discovery while new turns validate model changes immediately", async () => {
  const oldPort = process.env.FLINT_PORT
  const oldKey = process.env.FLINT_API_KEY
  let checks = 0
  let id = "local/old"
  const flint = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      checks++
      if (new URL(req.url).pathname !== "/v1/models" || req.headers.get("Authorization") !== "Bearer test")
        return new Response(null, { status: 401 })
      return Response.json({ data: [{ id, context_length: 1048576 }, { id }, { id: "" }, { id: " " }] })
    },
  })
  let observedLimit: number | undefined
  const runner = new Runner(db, async ({ text, contextLimit }) => {
    observedLimit = contextLimit
    text("Ready")
  })
  const server = serve(runner, "token", ".", 0)
  const discover = async () =>
    (
      await fetch("http://127.0.0.1:" + server.port + "/api/models", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer token" },
        body: JSON.stringify({ localOnly: true }),
      })
    ).json()
  try {
    process.env.FLINT_PORT = String(flint.port)
    process.env.FLINT_API_KEY = "test"
    expect(await localModels()).toEqual([id])
    const snapshot = () => ({ flint: [id], windows: { [id]: 1048576 }, budgets: {} })
    expect(await Promise.all([discover(), discover()])).toEqual([snapshot(), snapshot()])
    expect(checks).toBe(1)
    const request: Send = { ...send, choice: { engine: "flint", model: id } }
    id = "local/new"
    await expect(runner.begin(request)).rejects.toThrow("model changed")
    expect(await discover()).toEqual(snapshot())
    request.choice.model = id
    expect((await runner.begin(request)).choice).toEqual(request.choice)
    expect(checks).toBe(3)
    expect(observedLimit).toBe(131072)
    runner.configureBudgets({ ["flint/" + id]: 262144, ["openrouter/" + id]: 64000 })
    await runner.begin(request)
    expect(observedLimit).toBe(262144)
    runner.configureBudgets({ ["flint/" + id]: 2097152 })
    await runner.begin(request)
    expect(observedLimit).toBe(1048576)
    runner.configureBudgets({ ["flint/" + id]: null })
    await runner.begin(request)
    expect(observedLimit).toBe(131072)
    expect(db.budgets()).toEqual({ ["openrouter/" + id]: 64000 })
    expect(() => runner.configureBudgets({ "flint/bad": -1 })).toThrow()
    await Bun.sleep(5)
  } finally {
    if (oldPort === undefined) delete process.env.FLINT_PORT
    else process.env.FLINT_PORT = oldPort
    if (oldKey === undefined) delete process.env.FLINT_API_KEY
    else process.env.FLINT_API_KEY = oldKey
    server.stop(true)
    flint.stop(true)
  }
})
test("characters and manuscripts survive editing, reject stale versions and detach deleted cast", async () => {
  const runner = new Runner(db)
  const c = (await runner.save(char)) as Character
  const a = (await runner.save({ ...story, cast: [c.id] })) as Story
  const saved = (await runner.save({ ...a, text: "A new paragraph." })) as Story
  expect(instructions(undefined, saved, [c])).toContain("Keeper of the lighthouse")
  expect(instructions(undefined, saved, [c])).toContain("A new paragraph.")
  await expect(runner.save(a)).rejects.toThrow("another window")
  runner.remove(c.id)
  expect((db.get(a.id) as Story).cast).toEqual([])
})
test("stream updates, greetings, branching and interrupted reply recovery", async () => {
  const runner = new Runner(db, async (r) => {
    r.text("It ")
    r.text("rained.")
  })
  const c = await runner.save(char)
  const request: Send = { ...send, app: "scenes", character: c.id }
  const a = await runner.begin(request)
  await Bun.sleep(1)
  expect(runner.read(a.id).messages.map((m) => m.text)).toEqual([char.greeting, "Hi", "It rained."])
  const b = await runner.begin({ ...request, prompt: "Again", thread: a.id, fork: 1 })
  await Bun.sleep(1)
  expect(b.id).not.toBe(a.id)
  expect(runner.read(a.id).messages[1].text).toBe("Hi")
  expect(runner.read(b.id).messages[1].text).toBe("Again")
  const file = join(tmp, "library.sqlite")
  const copy = new Library(file)
  b.messages.at(-1)!.status = "running"
  copy.put(b)
  copy.close()
  const after = new Library(file)
  try {
    expect((after.get(b.id) as Thread).messages.at(-1)?.status).toBe("stopped")
  } finally {
    after.close()
  }
})
test("cancel prevents duplicates and does not remove other generations", async () => {
  const runner = new Runner(
    db,
    async (r) => new Promise<void>((resolve) => r.signal.addEventListener("abort", () => resolve())),
  )
  const t = await runner.begin(send),
    t2 = await runner.begin(send)
  await expect(runner.begin({ ...send, thread: t.id })).rejects.toThrow("Already responding")
  expect(() => runner.remove(t.id)).toThrow()
  runner.active.get(t.id)!.abort()
  await Bun.sleep(1)
  expect(runner.read(t.id).messages.at(-1)?.status).toBe("stopped")
  expect(runner.active.has(t2.id)).toBe(true)
  runner.active.get(t2.id)!.abort()
  await Bun.sleep(1)
})
test("connecting an existing folder makes no files and keeps chat context scoped to it", async () => {
  const folder = join(tmp, "First project")
  mkdirSync(folder)
  const p = project("~/First project", tmp)
  expect(p.path).toBe(realpathSync(folder))
  expect(() => project("../escape", tmp)).toThrow()
  expect(() => project("~/missing", tmp)).toThrow("Can’t open")
  expect(() => project("~/", tmp)).toThrow("specific")
  expect(() => project("/", tmp)).toThrow("specific")
  expect(readdirSync(tmp)).toEqual(["First project"])
  const runner = new Runner(db, async (r) => r.text(r.cwd!))
  const row = runner.addProject(p.path)
  expect(runner.addProject(folder).id).toBe(row.id)
  expect(runner.projectStatus(row.id).git).toBe(false)
  expect((await runner.review(row.id)).diff).toBe("")
  const request: Send = {
    ...send,
    app: "agent",
    project: row.id,
    access: "ask",
    choice: { engine: "codex", model: "" },
  }
  const t = await runner.begin(request)
  await Bun.sleep(1)
  expect(runner.read(t.id).messages.at(-1)?.text).toBe(p.path)
  const second = runner.addProject(tmp)
  await expect(runner.begin({ ...request, thread: t.id, project: second.id })).rejects.toThrow(
    "different context",
  )
  expect(readdirSync(p.path)).toEqual([])
})
test("old create requests cannot make a folder or initialize Git", async () => {
  const key = uid()
  const server = serve(new Runner(db), key, ".", 0)
  try {
    const input = join(tmp, "missing")
    const response = await fetch("http://127.0.0.1:" + server.port + "/api/project", {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({ input, create: true }),
    })
    expect(response.status).toBe(400)
    expect(existsSync(input)).toBe(false)
    expect(db.all()).toEqual([])
  } finally {
    await server.stop(true)
  }
})
test("existing Git repositories show changes and scope access to the selected agent", async () => {
  const p = project(tmp)
  expect(Bun.spawnSync(["git", "init", "-q"], { cwd: p.path }).exitCode).toBe(0)
  await Bun.write(join(p.path, "note.txt"), "a sentence\n")
  expect(() => project(join(p.path, "note.txt"))).toThrow("specific")
  Bun.spawnSync(["git", "add", "note.txt"], { cwd: p.path })
  expect((await changes(p)).diff).toContain("+a sentence")
  const runner = new Runner(db, async (r) => {
    r.text(r.access || "answer")
  })
  const row = runner.addProject(p.path)
  expect(runner.projectStatus(row.id).git).toBe(true)
  const request: Send = {
    ...send,
    app: "agent",
    project: row.id,
    choice: { engine: "codex", model: "" },
  }
  await expect(runner.begin(request)).rejects.toThrow("access mode")
  await expect(runner.begin({ ...request, access: "other" as never })).rejects.toThrow("access mode")
  await expect(runner.begin({ ...request, app: "chat", access: "full" })).rejects.toThrow()
  await expect(runner.begin({ ...request, choice: send.choice, access: "full" })).rejects.toThrow()
  const t = await runner.begin({ ...request, access: "full" })
  await Bun.sleep(1)
  expect(runner.read(t.id).messages.at(-1)?.text).toBe("full")
  runner.remove(row.id)
  expect(db.get(t.id)).toBeUndefined()
  expect(statSync(p.path).isDirectory()).toBe(true)
})
test("the current prompt sets the task and travels over stdin", () => {
  expect(argsFor("codex", "auto")).toContain("app-server")
  expect(argsFor("claude", "ask")).toContain("default")
  expect(argsFor("claude", "full")).toContain("bypassPermissions")
  expect(argsFor("claude", "auto")).toContain("auto")
  expect(argsFor("agy", "full")).toContain("acp")
  const lines = history([
    { role: "user", text: "Hello" },
    { role: "assistant", status: "error", text: "Error", error: "No model" },
  ])
  expect(transcript(lines)).toBe("Hello")
  expect(transcript([...lines, { role: "user", text: "Continue" }])).toBe(
    "Previous conversation:\nuser: Hello\n\nCurrent request:\nContinue",
  )
})

test("long tasks preserve the first instruction, recent progress and the complete current request", () => {
  const query = "Review the new tests. " + "x".repeat(43000)
  const text = transcript([
    { role: "user", text: "Keep the existing API." },
    { role: "assistant", text: "a".repeat(60000) },
    { role: "user", text: "Fix the parser." },
    { role: "assistant", text: "Updated parser.ts." },
    { role: "user", text: query },
  ])
  expect(text).toContain("Keep the existing API.")
  expect(text).toContain("Earlier context omitted")
  expect(text).toContain("Updated parser.ts.")
  expect(text.endsWith(query)).toBe(true)
  expect(text.length).toBeLessThan(40100 + query.length)
})

test("Agent polling streams only new text and recovers when another turn starts", async () => {
  let output!: import("../apps/runner/providers").Run
  let done!: () => void
  const runner = new Runner(
    db,
    async (r) =>
      new Promise<void>((resolve) => {
        output = r
        done = resolve
      }),
  )
  const project = runner.addProject(tmp).id
  const request: Send = {
    ...send,
    app: "agent",
    project,
    access: "auto",
    choice: { engine: "codex", model: "" },
  }
  const view = await runner.begin(request)
  expect(runner.poll(cursor(view))).toBeNull()
  output.text("Hello 👋")
  const first = runner.poll(cursor(view))!
  expect(first.kind).toBe("update")
  const mid = mergeReply(view, first)
  expect(mid.messages.at(-1)?.text).toBe("Hello 👋")
  expect(mergeReply(mid, first)).toBe(mid)
  expect(runner.poll(cursor(mid))).toBeNull()
  output.fallback!("missing", "available")
  output.activity("Running a command")
  output.text(" world")
  const more = runner.poll(cursor(mid))!
  if (more.kind !== "update") throw Error("Expected an incremental update")
  expect(more.line.text).toBe(" world")
  const final = mergeReply(mid, more)
  expect(final.messages[0]).toBe(view.messages[0])
  expect(final.messages.at(-1)?.fallback?.used).toBe("available")
  expect(final.messages.at(-1)?.activityOffsets).toEqual(["Hello 👋".length])
  expect(runner.poll({ id: view.id })?.kind).toBe("thread")
  expect(runner.poll({ ...cursor(mid), offset: 1000 })?.kind).toBe("thread")
  done()
  await Bun.sleep(1)
  expect(mergeReply(final, runner.poll(cursor(final))!)).toEqual(db.get(view.id) as Thread)
  await runner.begin({ ...request, thread: view.id })
  expect(runner.poll(cursor(final))?.kind).toBe("thread")
  output.text("Next")
  expect(runner.read(view.id).messages.at(-1)?.text).toBe("Next")
  await Bun.sleep(800)
  expect((db.get(view.id) as Thread).messages.at(-1)?.text).toBe("Next")
  done()
  await Bun.sleep(1)
})

test("decisions belong to one live request, survive reload, and clear on Stop", async () => {
  const runner = new Runner(db, async (r) =>
    r.text((await r.approve("Edit file?", "notes.md")) ? "allowed" : "denied"),
  )
  const project = runner.addProject(tmp).id
  const request: Send = {
    ...send,
    app: "agent",
    choice: { engine: "agy", model: "" },
    project,
    access: "ask",
  }
  const t = await runner.begin(request)
  const pending = runner.read(t.id).approval!
  expect(pending.detail).toBe("notes.md")
  expect(runner.items("agent")).toContainEqual(runner.read(t.id))
  expect((db.get(t.id) as Thread).approval).toBeUndefined()
  expect(() => runner.decide(t.id, "wrong", true)).toThrow()
  expect(() => runner.decide(t.id, pending.id, "true" as never)).toThrow()
  expect(runner.decide(t.id, pending.id, false).approval).toBeUndefined()
  expect(() => runner.decide(t.id, pending.id, true)).toThrow()
  await Bun.sleep(1)
  expect(runner.read(t.id).messages.at(-1)?.text).toBe("denied")
  const next = await runner.begin({ ...request, access: "auto", thread: t.id })
  const id = runner.read(next.id).approval!.id
  expect(id).not.toBe(pending.id)
  runner.active.get(next.id)!.abort()
  expect(() => runner.decide(next.id, id, true)).toThrow()
  await Bun.sleep(1)
  expect(runner.read(t.id).messages.at(-1)?.status).toBe("stopped")
  await runner.begin({ ...request, access: "full", thread: t.id })
  await Bun.sleep(1)
  expect(runner.read(t.id).messages.at(-1)?.text).toBe("allowed")
})

test("separate libraries retain legacy roleplay and writing threads, IDs and timestamps", async () => {
  const runner = new Runner(db, async (r) => r.text("Still here."))
  const character = await runner.save(char),
    manuscript = await runner.save(story)
  const make = (context: Partial<Thread>) =>
    db.put<Thread>({
      id: uid(),
      kind: "thread",
      app: "chat",
      title: "Sample",
      updated: 0,
      choice: send.choice,
      messages: [
        { role: "user", text: "Hello" },
        { role: "assistant", text: "Hi", status: "done" },
      ],
      ...context,
    })
  const chat = make({})
  const roleplay = make({ character: character.id })
  const edits = make({ story: manuscript.id })
  const project = runner.addProject(tmp)
  const task = make({ app: "agent", project: project.id })
  expect(db.forApp("chat")).toEqual([chat])
  expect(db.forApp("scenes")).toEqual([
    character,
    manuscript,
    { ...roleplay, app: "scenes" },
    { ...edits, app: "scenes" },
  ])
  expect(db.forApp("agent")).toEqual([project, task])
  expect(runner.read(roleplay.id).updated).toBe(roleplay.updated)
  await expect(runner.begin({ ...send, story: manuscript.id })).rejects.toThrow("Scenes")
  await expect(runner.begin({ ...send, character: character.id })).rejects.toThrow("Scenes")
  await expect(runner.begin({ ...send, app: "scenes", project: project.id })).rejects.toThrow("Agent")
  await expect(
    runner.begin({ ...send, app: "scenes", choice: { engine: "codex", model: "" } }),
  ).rejects.toThrow("Agent")
  const next = await runner.begin({ ...send, app: "scenes", thread: roleplay.id, character: character.id })
  expect(next.id).toBe(roleplay.id)
  expect(next.app).toBe("scenes")
  await Bun.sleep(1)
  runner.remove(character.id)
  expect(db.forApp("chat")).toEqual([chat])
  expect(runner.read(roleplay.id).app).toBe("scenes")
})
