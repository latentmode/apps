import { afterEach, beforeEach, expect, test } from "bun:test"
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Library } from "../apps/runner/db"
import { Runner } from "../apps/runner/runner"
import { projectTools } from "../apps/runner/project-tools"
import { commandMode, projectCommand, ProjectCommands } from "../apps/runner/project-command"
import type { Access } from "../packages/protocol"
import { compactHistory, pruneToolResults } from "../apps/runner/context"
import { LoopGuard, ParagraphDeduper } from "../apps/runner/loop-guard"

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
  const tools = projectTools(root, {
    signal,
    activity: () => {},
    approve: async () => false,
    access: "ask",
    path: process.env.PATH!,
  })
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

test("OpenRouter project access requires per-turn consent and is never carried over", async () => {
  const db = new Library(":memory:")
  const accesses: (Access | undefined)[] = []
  const r = new Runner(db, async (req) => {
    accesses.push(req.access)
    if (req.access) {
      req.thread.checkpoint = {
        text: "Private tool trace",
        count: 1,
        engine: "openrouter",
        toolContext: true,
        through: 0,
        method: "extract",
        updated: Date.now(),
      }
    } else {
      if (req.project || req.thread.checkpoint) throw Error("Unexpected project context")
    }
    req.text("ok")
  })
  try {
    const job = {
      app: "agent" as const,
      project: r.addProject(root).id,
      choice: { engine: "openrouter" as const, model: "fixture" },
      prompt: "test",
    }
    await expect(r.begin({ ...job, access: "full" })).rejects.toThrow("access mode")
    await expect(r.begin({ ...job, shareProject: true })).rejects.toThrow("access mode")
    const t = await r.begin({ ...job, shareProject: true, access: "ask" })
    while (r.active.has(t.id)) await Bun.sleep(5)
    await r.begin({ ...job, thread: t.id })
    while (r.active.has(t.id)) await Bun.sleep(5)
    expect(accesses).toEqual(["ask", undefined])
    expect(r.read(t.id).messages.at(-1)?.text).toBe("ok")
    await expect(
      r.begin({ ...job, app: "chat", project: undefined, shareProject: true, access: "full" }),
    ).rejects.toThrow()
  } finally {
    db.close()
  }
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
  expect(result.text.length).toBeLessThan(6050)
  expect(result.text).toContain("[Truncated]")
  for (let i = 0; i < 4; i++) await inspect("list_files", "")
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

async function withFlint(
  reply: (body: RequestBody) => Response | Promise<Response>,
  check: (runner: Runner) => Promise<void>,
) {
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
    access: project ? "ask" : undefined,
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
      expect(sent[0].tools?.map((t) => t.function.name)).toEqual([
        "list_files",
        "read_file",
        "search_files",
        "write_file",
        "edit_file",
        "run_command",
        "websearch",
        "webfetch",
        "download_file",
        "subagent",
        "manage_process",
      ])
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
function harness(
  access: Access,
  approve: (title: string, detail: string) => Promise<boolean> = async () => false,
  signal = new AbortController().signal,
) {
  const tools = projectTools(root, { activity: () => {}, approve, access, signal, path: process.env.PATH! })
  return async (name: string, args: Record<string, string>) => {
    const r = await tools.execute({ id: crypto.randomUUID(), type: "toolCall", name, arguments: args })
    return { error: r.isError, text: r.content[0].type === "text" ? r.content[0].text : "" }
  }
}

test("Full creates nested files and edits exactly once, preserving executable bits and CRLF", async () => {
  let prompts = 0
  const call = harness("full", async () => {
    prompts++
    return false
  })
  const path = "lib/deep/script.py",
    file = join(root, path)
  const content = "x=1\r\nx=1\r\nprint(x)\r\n"
  expect((await call("write_file", { path, content })).error).toBe(false)
  chmodSync(file, 0o755)
  expect((await call("write_file", { path, content: "overwrite" })).error).toBe(true)
  expect((await call("edit_file", { path, old_text: "x=1", new_text: "x=2" })).text).toContain(
    "Multiple matches",
  )
  expect(readFileSync(file, "utf8")).toBe(content)
  expect(
    (await call("edit_file", { path, old_text: "x=1\nprint(x)", new_text: "x=2\nprint(x)" })).error,
  ).toBe(false)
  expect(statSync(file).mode & 0o777).toBe(0o755)
  expect(readFileSync(file, "utf8")).toBe("x=1\r\nx=2\r\nprint(x)\r\n")
  expect(
    (await call("run_command", { command: "test -x lib/deep/script.py && echo verified" })).text,
  ).toContain("verified")
  expect(existsSync(join(root, ".git"))).toBe(false)
  expect(prompts).toBe(0)
})

test("the file tools cannot write through aliases or escape ignored and hidden paths", async () => {
  const external = join(tmp, "outside")
  mkdirSync(external)
  writeFileSync(join(root, ".gitignore"), "excluded/\n*.local\n")
  writeFileSync(join(root, "src/.gitignore"), "local/\n")
  symlinkSync(external, join(root, "alias"))
  const call = harness("full")
  for (const path of [
    "../bad",
    join(tmp, "bad"),
    "alias/bad",
    "excluded/bad",
    "new/src/../bad",
    "a/b.local",
    "src/local/bad",
    ".git/config",
    ".env",
    "private/key",
  ]) {
    expect((await call("write_file", { path, content: "bad" })).error, path).toBe(true)
  }
  expect(existsSync(join(tmp, "bad"))).toBe(false)
  expect(existsSync(join(external, "bad"))).toBe(false)
  expect(existsSync(join(root, "a"))).toBe(false)
  expect(existsSync(join(root, "src/local"))).toBe(false)
})

test("Ask shows a patch, detects changed content and rechecks directories after a decision", async () => {
  const path = "src/main.ts",
    file = join(root, path)
  let preview = ""
  const call = harness("ask", async (_, detail) => {
    preview = detail
    writeFileSync(file, "a human edit")
    return true
  })
  const edit = { path, old_text: "needle-123", new_text: "updated" }
  expect((await call("edit_file", edit)).text).toContain("read_file")
  await call("read_file", { path })
  expect((await call("edit_file", edit)).text).toContain("changed")
  expect(preview).toContain("-const label = 'needle-123'")
  expect(preview).toContain("+const label = 'updated'")
  expect(readFileSync(file, "utf8")).toBe("a human edit")
  const redirect = harness("ask", async () => {
    symlinkSync(tmp, join(root, "docs"))
    return true
  })
  expect((await redirect("write_file", { path: "docs/escape", content: "bad" })).error).toBe(true)
  expect(existsSync(join(tmp, "escape"))).toBe(false)
})

test("Auto applies project edits and asks for each command. A refusal ends tool execution", async () => {
  const asked: string[] = []
  const call = harness("auto", async (_, detail) => {
    asked.push(detail)
    return false
  })
  expect((await call("write_file", { path: "safe.md", content: "hi" })).error).toBe(false)
  expect(asked).toHaveLength(0)
  expect((await call("run_command", { command: "echo unwanted > marker" })).error).toBe(true)
  expect(asked).toEqual([root + "\n\necho unwanted > marker"])
  expect((await call("write_file", { path: "marker", content: "no" })).error).toBe(true)
  expect(existsSync(join(root, "marker"))).toBe(false)
})

test("commands report errors, bound output, filter the environment, time out and stop descendants", async () => {
  const command = (cmd: string, ms = 3000, signal = new AbortController().signal) =>
    projectCommand(root, cmd, process.env.PATH!, signal, ms)
  const check = await command("pwd; echo error >&2; exit 9")
  expect(check.status).toBe("Exit 9")
  expect(check.output).toContain(root)
  expect(check.output).toContain("error")
  expect(check.ok).toBe(false)
  const large = await command("yes v | head -n 12000; echo tail")
  expect(large.output.length).toBeLessThan(12100)
  expect(large.output).toContain("truncated")
  expect(large.output.endsWith("tail")).toBe(true)
  process.env.LATENT_TEST_SECRET = "must be absent"
  try {
    expect((await command('test -z "$LATENT_TEST_SECRET"')).ok).toBe(true)
  } finally {
    delete process.env.LATENT_TEST_SECRET
  }
  expect((await command("sleep 3", 80)).status).toBe("Timed out")
  const ctl = new AbortController()
  const pending = command("(sleep 0.4; touch marker) & wait", 3000, ctl.signal)
  setTimeout(() => ctl.abort(), 100)
  await expect(pending).rejects.toThrow()
  await Bun.sleep(480)
  expect(existsSync(join(root, "marker"))).toBe(false)
})

function actions(calls: { name: string; args: Record<string, string | string[] | boolean> }[]) {
  return streamReply(
    {
      tool_calls: calls.map(({ name, args }, index) => ({
        index,
        id: "call" + index,
        type: "function",
        function: { name, arguments: JSON.stringify(args) },
      })),
    },
    "tool_calls",
  )
}
test("parallel explorers have isolated contexts, read tools only and bounded reports", async () => {
  const requests: RequestBody[] = []
  let active = 0,
    peak = 0
  await withFlint(
    async (body) => {
      requests.push(body)
      const prompt = body.messages[1].content
      const latest = body.messages.at(-1)!
      if (prompt === "Parent only") {
        return latest.role === "user"
          ? actions([{ name: "subagent", args: { tasks: ["Explore A", "Explore B"] } }])
          : streamReply({ content: "Together" })
      }
      if (latest.role === "user") {
        peak = Math.max(peak, ++active)
        await Bun.sleep(120)
        active--
        return prompt === "Explore A"
          ? readCall("read")
          : actions([{ name: "write_file", args: { path: "bad", content: "unsafe" } }])
      }
      return streamReply({ content: prompt + " result" })
    },
    async (r) => {
      const t = await ask(r, "Parent only", r.addProject(root).id)
      expect(peak).toBe(2)
      const children = requests.slice(1, -1)
      expect(children).toHaveLength(4)
      for (const child of children) {
        expect(child.tools?.map((t) => t.function.name)).toEqual(["list_files", "read_file", "search_files"])
        expect(JSON.stringify(child)).not.toContain("Parent only")
      }
      expect(JSON.stringify(children)).toContain("Project evidence 751")
      expect(existsSync(join(root, "bad"))).toBe(false)
      const reports = requests.at(-1)!.messages.at(-1)!.content
      expect(reports).toContain("Explore A result")
      expect(reports).toContain("Explore B result")
      expect(reports).not.toContain("Project evidence")
      expect(t.messages.at(-1)?.activity).toHaveLength(2)
      expect(t.messages.at(-1)?.working).toBeUndefined()
      expect(r.items("agent").filter((i) => i.kind === "thread")).toHaveLength(1)
      expect(JSON.stringify(r.db.get(t.id))).not.toContain("Explore A result")
    },
  )
})

test("stopping the parent cancels the entire subagent batch without follow-up turns", async () => {
  let count = 0
  await withFlint(
    async () => {
      if (++count === 1) return actions([{ name: "subagent", args: { tasks: ["First", "Second"] } }])
      await Bun.sleep(350)
      return readCall("late")
    },
    async (r) => {
      const t = await r.begin({
        app: "agent",
        project: r.addProject(root).id,
        choice: { engine: "flint", model: "fixture" },
        access: "full",
        prompt: "explore",
      })
      while (count < 3 && r.active.has(t.id)) await Bun.sleep(5)
      expect(r.read(t.id).messages.at(-1)?.working).toHaveLength(2)
      r.active.get(t.id)?.abort()
      while (r.active.has(t.id)) await Bun.sleep(5)
      const last = r.read(t.id).messages.at(-1)!
      expect(last.status).toBe("stopped")
      expect(last.working).toBeUndefined()
      expect(count).toBe(3)
    },
  )
})

test("a per-model window passes a request beyond 32k to the provider", async () => {
  let received = 0
  await withFlint(
    (body) => {
      received = body.messages.at(-1)!.content.length
      return streamReply({ content: "Larger input received." })
    },
    async (r) => {
      r.configureBudgets({ "flint/fixture": 131072 })
      const t = await ask(r, "x".repeat(110000), r.addProject(root).id)
      expect(t.meter?.limit).toBe(131072)
      expect(t.meter!.used).toBeGreaterThan(32768)
      expect(received).toBe(110000)
    },
  )
})

test("workers use parent permissions and denial stops the queue", async () => {
  let calls = 0
  await withFlint(
    () =>
      ++calls === 1
        ? actions([{ name: "subagent", args: { mode: "work", tasks: ["First", "Second"] } }])
        : actions([{ name: "write_file", args: { path: "newfile", content: "worker text" } }]),
    async (r) => {
      const t = await r.begin({
        app: "agent",
        project: r.addProject(root).id,
        choice: { engine: "flint", model: "fixture" },
        access: "ask",
        prompt: "delegate",
      })
      while (r.active.has(t.id) && !r.read(t.id).approval) await Bun.sleep(10)
      const a = r.read(t.id).approval!
      expect(a.title).toContain("Worker 1")
      expect(a.detail).toContain("+worker text")
      expect(r.read(t.id).messages.at(-1)?.working).toHaveLength(1)
      r.decide(t.id, a.id, false)
      while (r.active.has(t.id)) await Bun.sleep(5)
      expect(calls).toBe(2)
      expect(r.read(t.id).messages.at(-1)?.permissionDenied).toBe(true)
      expect(existsSync(join(root, "newfile"))).toBe(false)
    },
  )
})

test("a missing access choice fails closed, including old read-only windows. Denying cancels the rest of a batch", async () => {
  const requests: RequestBody[] = []
  await withFlint(
    (body) => {
      requests.push(body)
      return actions([
        { name: "write_file", args: { path: "new/note", content: "private preview" } },
        { name: "run_command", args: { command: "touch marker" } },
      ])
    },
    async (r) => {
      const job = {
        app: "agent" as const,
        project: r.addProject(root).id,
        choice: { engine: "flint" as const, model: "fixture" },
        prompt: "Create a note",
      }
      await expect(r.begin(job)).rejects.toThrow("access mode")
      const t = await r.begin({ ...job, access: "ask" })
      while (r.active.has(t.id) && !r.read(t.id).approval) await Bun.sleep(10)
      const approval = r.read(t.id).approval!
      expect(approval.detail).toContain("+private preview")
      expect(JSON.stringify(r.db.get(t.id))).not.toContain("private preview")
      expect(existsSync(join(root, "new"))).toBe(false)
      r.decide(t.id, approval.id, false)
      while (r.active.has(t.id)) await Bun.sleep(5)
      expect(r.read(t.id).messages.at(-1)?.permissionDenied).toBe(true)
      expect(requests).toHaveLength(1)
      expect(existsSync(join(root, "new"))).toBe(false)
      expect(existsSync(join(root, "marker"))).toBe(false)
    },
  )
})

test("tool loop fixes a failing check, reports patches and command results without saving their raw content", async () => {
  const requests: RequestBody[] = []
  const command = { name: "run_command", args: { command: "grep 'fixed' src/main.ts && echo check-passed" } }
  await withFlint(
    (body) => {
      requests.push(body)
      switch (requests.length) {
        case 1:
          return actions([command])
        case 2:
          return actions([{ name: "read_file", args: { path: "src/main.ts" } }])
        case 3:
          return actions([
            { name: "edit_file", args: { path: "src/main.ts", old_text: "needle-123", new_text: "fixed" } },
          ])
        case 4:
          return actions([command])
        default:
          return streamReply({ content: "Tests passed." })
      }
    },
    async (r) => {
      const t = await r.begin({
        app: "agent",
        project: r.addProject(root).id,
        choice: { engine: "flint", model: "fixture" },
        access: "full",
        prompt: "Fix and test",
      })
      while (r.active.has(t.id)) await Bun.sleep(5)
      expect(requests[1].messages.at(-1)?.content).toContain("Exit 1")
      expect(requests[4].messages.at(-1)?.content).toContain("check-passed")
      expect(readFileSync(join(root, "src/main.ts"), "utf8")).toContain("fixed")
      const steps = r
        .read(t.id)
        .messages.at(-1)!
        .activity!.filter((s) => typeof s !== "string")
      expect(steps.map((s) => s.kind)).toEqual(["command", "patch", "command"])
      expect(r.preview(steps[1].id)?.body).toContain("-const label = 'needle-123'")
      expect(r.preview(steps[2].id)?.body).toContain("check-passed")
      expect(JSON.stringify(r.db.get(t.id))).not.toMatch(/check-passed|needle-123/)
      r.remove(t.id)
      expect(r.preview(steps[2].id)).toBeNull()
    },
  )
})

function summaryReply() {
  return Response.json({
    choices: [
      {
        message: {
          content: "Keep the parser changes and verify the build.\n[[PROJECT]]\nBuild with bun run build.",
        },
        finish_reason: "stop",
      },
    ],
  })
}
test("a long task compacts complete tool batches, continues editing and runs checks beyond round 20", async () => {
  const calls: RequestBody[] = []
  const summaries: RequestBody[] = []
  for (let i = 0; i < 27; i++) writeFileSync(join(root, i + ".txt"), "raw-data-" + i + " " + "x".repeat(5570))
  await withFlint(
    (body) => {
      if (!body.tools) {
        summaries.push(body)
        return summaryReply()
      }
      const n = calls.length
      calls.push(body)
      if (n < 27) return actions([{ name: "read_file", args: { path: n + ".txt" } }])
      if (n === 27) return actions([{ name: "write_file", args: { path: "result.txt", content: "done" } }])
      if (n === 28) return actions([{ name: "run_command", args: { command: "grep done result.txt" } }])
      return streamReply({ content: "Finished." })
    },
    async (r) => {
      const p = r.addProject(root)
      const job = {
        app: "agent" as const,
        choice: { engine: "flint" as const, model: "fixture" },
        access: "full" as const,
        project: p.id,
        prompt: "Finish the parser task",
      }
      const first = await r.begin(job)
      while (r.active.has(first.id)) await Bun.sleep(5)
      const t = r.read(first.id)
      expect(t.messages.at(-1)?.error).toBeUndefined()
      expect(t.messages.at(-1)?.text).toBe("Finished.")
      expect(summaries.length).toBeGreaterThanOrEqual(2)
      expect(t.checkpoint).toMatchObject({
        method: "model",
        count: summaries.length,
        through: 0,
        toolContext: true,
      })
      expect(JSON.stringify(summaries)).not.toContain("raw-data-")
      expect(calls.length).toBe(30)
      for (const call of calls) {
        expect(call.messages[0].content).toBe(calls[0].messages[0].content)
        expect(call.messages.some((m) => m.content === job.prompt)).toBe(true)
        for (const [index, msg] of call.messages.entries())
          if (msg.role === "tool") {
            expect(call.messages[index - 1]).toMatchObject({
              role: "assistant",
              tool_calls: [{ id: msg.tool_call_id }],
            })
          }
      }
      expect(calls.at(-1)!.messages.at(-1)?.content).toContain("Exit 0")
      expect(JSON.stringify(calls.at(-1))).not.toContain("raw-data-0 ")
      expect(JSON.stringify(calls.at(-1))).toContain("Keep the parser")
      expect(readFileSync(join(root, "result.txt"), "utf8")).toBe("done")
      expect(r.db.get(p.id)).toMatchObject({ learned: "Build with bun run build." })
      expect(t.meter!.used).toBeLessThan(t.meter!.limit * 0.75)
    },
  )
})

test("manual summaries keep chat history, pinned and learned notes are scoped, editable and pausable", async () => {
  const requests: RequestBody[] = []
  await withFlint(
    (body) => {
      if (!body.tools) return summaryReply()
      requests.push(body)
      return streamReply({ content: "Work complete." })
    },
    async (r) => {
      const p = r.addProject(root)
      const t = await ask(r, "Original detail", p.id)
      const result = await r.compact(t.id, t.updated)
      expect(result.thread.messages).toEqual(t.messages)
      expect(result.thread.checkpoint).toMatchObject({ method: "model", through: 2, count: 1 })
      await expect(r.compact(t.id, result.thread.updated)).rejects.toThrow("no new")
      expect(result.project.learned).toContain("bun run build")
      expect(() => r.saveMemory(p.id, p.updated, "stale", "", true)).toThrow("changed")
      const saved = r.saveMemory(p.id, result.project.updated, "Keep fixtures", "Use TypeScript", true)
      const again = await ask(new Runner(r.db), "Next request", p.id, t.id)
      expect(JSON.stringify(requests.at(-1))).toContain("Keep the parser")
      expect(JSON.stringify(requests.at(-1))).not.toContain("Original detail")
      expect((await r.compact(t.id, again.updated)).project).toEqual(saved)
      await ask(r, "New chat", p.id)
      expect(JSON.stringify(requests.at(-1))).toContain("Keep fixtures")
      expect(JSON.stringify(requests.at(-1))).toContain("Use TypeScript")
      expect(JSON.stringify(requests.at(-1))).not.toContain("Keep the parser")
      await ask(r, "Other folder", r.addProject(join(root, "src")).id)
      expect(JSON.stringify(requests.at(-1))).not.toContain("Keep fixtures")
      const fork = await r.begin({
        app: "agent",
        project: p.id,
        thread: t.id,
        fork: 0,
        choice: t.choice,
        access: "ask",
        prompt: "Different direction",
      })
      while (r.active.has(fork.id)) await Bun.sleep(5)
      expect(r.read(fork.id).checkpoint).toBeUndefined()
      expect(JSON.stringify(requests.at(-1))).not.toContain("Keep the parser")
    },
  )
})

test("earlier turns compact before generation, without a second model call after a summary failure", async () => {
  let attempts = 0
  const sent: RequestBody[] = []
  await withFlint(
    (body) => {
      if (!body.tools) {
        attempts++
        return new Response("offline", { status: 503 })
      }
      sent.push(body)
      return streamReply({ content: "Done" })
    },
    async (r) => {
      const p = r.addProject(root)
      const t = await ask(r, "Keep the CLI stable.\npassword=hidden-value", p.id)
      t.messages = Array.from({ length: 12 }, (_, i) => [
        { ...t.messages[0], text: t.messages[0].text + "\n" + String(i).repeat(3900) },
        { ...t.messages[1], text: "Tested".repeat(650) },
      ]).flat()
      r.db.put(t)
      const next = await ask(r, "Now finish", p.id, t.id)
      expect(attempts).toBe(1)
      expect(next.checkpoint?.method).toBe("extract")
      expect(next.checkpoint!.through % 2).toBe(0)
      expect(next.messages.length).toBe(26)
      expect(next.checkpoint!.text).toContain("Keep the CLI stable")
      expect(next.checkpoint!.text).not.toContain("hidden-value")
      expect(sent.at(-1)!.messages.at(-1)!.content).toBe("Now finish")
      const stop = new AbortController()
      stop.abort()
      await expect(compactHistory(next, 26, undefined, stop.signal)).rejects.toThrow()
    },
  )
})

test("a single oversized parallel read keeps all call IDs paired and bounds results", async () => {
  const calls: RequestBody[] = []
  const batch = Array.from({ length: 16 }, (_, n) => {
    const path = n + ".txt"
    writeFileSync(join(root, path), "data-".repeat(1180))
    return { name: "read_file", args: { path } }
  })
  await withFlint(
    (body) => {
      calls.push(body)
      return calls.length === 1 ? actions(batch) : streamReply({ content: "Reviewed." })
    },
    async (r) => {
      await ask(r, "Review these files", r.addProject(root).id)
      const results = calls[1].messages.filter((m) => m.role === "tool")
      expect(results.map((m) => m.tool_call_id)).toEqual(batch.map((_, i) => "call" + i))
      expect(results[0].content).toContain("Truncated for context")
      expect(JSON.stringify(calls[1]).length).toBeLessThan(80000)
    },
  )
})

test("stopping manual compaction preserves the previous transcript and unlocks the next request", async () => {
  await withFlint(
    (body) => (body.tools ? streamReply({ content: "answer" }) : summaryReply()),
    async (r) => {
      const p = r.addProject(root)
      const t = await ask(r, "Original", p.id)
      const pending = r.compact(t.id, t.updated)
      expect(r.active.has(t.id)).toBe(true)
      expect(() => r.remove(t.id)).toThrow("Stop")
      const other = r.compact(t.id, t.updated)
      r.active.get(t.id)!.abort()
      await expect(other).rejects.toThrow("Wait")
      await expect(pending).rejects.toThrow()
      expect(r.active.has(t.id)).toBe(false)
      expect(r.read(t.id)).toEqual(t)
      expect((await ask(r, "Follow-up", p.id, t.id)).messages).toHaveLength(4)
    },
  )
})

test("compacting without project sharing excludes hidden tool labels even after a provider switch", async () => {
  const input = {
    kind: "thread" as const,
    id: "sample",
    title: "Sample",
    updated: 1,
    app: "agent" as const,
    choice: { engine: "openrouter" as const, model: "sample" },
    messages: [
      { role: "user" as const, text: "What changed?" },
      {
        role: "assistant" as const,
        text: "Fixed issue.",
        activity: [{ kind: "patch" as const, id: "1", label: "Edited private/project.txt" }],
      },
    ],
  }
  const result = await compactHistory(input, 2, undefined, new AbortController().signal)
  expect(result.checkpoint.toolContext).toBe(false)
  expect(result.checkpoint.text).toContain("Fixed issue")
  expect(result.checkpoint.text).not.toContain("private/project.txt")
})

function localServer() {
  writeFileSync(
    join(root, "serve.js"),
    `
const http = require('node:http')
const server = http.createServer((req, res) => {
  console.log("request", req.url)
  res.end("healthy")
})
server.listen(0, "127.0.0.1", () => console.log("ready", server.address().port))
`,
  )
  return JSON.stringify(process.execPath) + " serve.js"
}

test("a plain server command yields a live listener, isolated logs and a scoped stop handle", async () => {
  const jobs = new ProjectCommands()
  const owner = jobs.session("one", new AbortController().signal)
  const other = jobs.session("two", new AbortController().signal)
  const cmd = localServer()
  try {
    const result = await owner.run(root, cmd, process.env.PATH!)
    const id = result.processId!
    expect(result.ok).toBe(true)
    const address = owner.read(id)!.addresses[0]
    expect(address).toStartWith("127.0.0.1:")
    const url = "http://" + address + "/health"
    expect(await (await fetch(url)).text()).toBe("healthy")
    expect(other.list()).toEqual([])
    expect(other.read(id)).toBeUndefined()
    await expect(other.stop(id)).rejects.toThrow("this chat")
    await owner.stop(id)
    expect(owner.list()).toEqual([])
    expect(owner.read(id)?.output).toContain("request /health")
    expect(owner.read(id)?.status).toBe("Stopped")
    expect(await fetch(url).catch(() => null)).toBeNull()
  } finally {
    jobs.shutdown()
  }
})

test("shell exits, redirects, aborts, failed launches and foreground checks keep their semantics", async () => {
  const jobs = new ProjectCommands()
  const ctl = new AbortController()
  const session = jobs.session("one", ctl.signal)
  const cmd = localServer()
  try {
    expect(commandMode("npm run dev")).toBe("background")
    expect(commandMode("npm run test:e2e")).toBe("foreground")
    expect(commandMode("cargo build")).toBe("foreground")
    expect(commandMode("pnpm run dev", false)).toBe("foreground")
    expect(await session.run(root, "echo failed >&2; exit 5", process.env.PATH!, true)).toMatchObject({
      ok: false,
      status: "Exit 5",
      output: "failed",
    })
    const start = await session.run(root, cmd + " >server.log 2>&1 &", process.env.PATH!)
    const job = session.read(start.processId!)!
    expect(job.running).toBe(true)
    const url = "http://" + job.addresses[0]
    expect(await (await fetch(url)).text()).toBe("healthy")
    ctl.abort()
    for (let i = 0; i < 30 && session.list().length; i++) await Bun.sleep(30)
    expect(session.list()).toEqual([])
    expect(await fetch(url).catch(() => null)).toBeNull()
    const foreground = await jobs.run(
      "two",
      root,
      cmd,
      process.env.PATH!,
      new AbortController().signal,
      "foreground",
      850,
    )
    expect(foreground.status).toBe("Timed out")
    expect(foreground.processId).toBeUndefined()
  } finally {
    jobs.shutdown()
  }
})

test("an approved server can be probed and its logs read in the same model turn, then stopped in the next", async () => {
  const command = localServer()
  const trace: string[] = []
  let id = ""
  let address = ""
  await withFlint(
    (body) => {
      const last = body.messages.at(-1)!
      trace.push(last.content)
      switch (trace.length) {
        case 1:
          return actions([{ name: "run_command", args: { command, background: true } }])
        case 2:
          id = last.content.match(/Process id: ([a-f0-9]+)/)?.[1] || ""
          address = last.content.match(/127\.0\.0\.1:\d+/)?.[0] || ""
          if (!id || !address) return streamReply({ content: "Missing process." })
          return actions([
            { name: "run_command", args: { command: "curl -fsS --max-time 2 http://" + address + "/api" } },
          ])
        case 3:
          return actions([{ name: "manage_process", args: { action: "logs", id } }])
        case 4:
          return streamReply({ content: "Verified." })
        case 5:
          return actions([{ name: "manage_process", args: { action: "stop", id } }])
        default:
          return streamReply({ content: "Stopped." })
      }
    },
    async (r) => {
      const project = r.addProject(root).id
      const params = {
        app: "agent" as const,
        project,
        choice: { engine: "flint" as const, model: "fixture" },
        access: "auto" as const,
      }
      const approvals: string[] = []
      async function finish(thread: string) {
        while (r.active.has(thread)) {
          const pending = r.read(thread).approval
          if (pending) {
            approvals.push(pending.detail)
            r.decide(thread, pending.id, true)
          }
          await Bun.sleep(10)
        }
      }
      try {
        const t = await r.begin({ ...params, prompt: "Check the server" })
        await finish(t.id)
        expect(approvals[0]).toContain(command)
        expect(approvals[1]).toContain("curl")
        expect(trace[2]).toContain("healthy")
        expect(trace[3]).toContain("request /api")
        expect(r.commands.list(t.id)).toHaveLength(1)
        expect(JSON.stringify(r.read(t.id))).not.toContain("request /api")
        expect(JSON.stringify(r.read(t.id))).not.toContain(command)
        await r.begin({ ...params, thread: t.id, prompt: "Stop it" })
        await finish(t.id)
        expect(approvals[2]).toContain(command)
        expect(trace.at(-1)).toContain("Stopped " + id)
        expect(await fetch("http://" + address).catch(() => null)).toBeNull()
        r.remove(t.id)
        expect(r.commands.read(t.id, id)).toBeUndefined()
      } finally {
        r.commands.shutdown()
      }
    },
  )
})

test("denied background commands never spawn and project removal releases live processes", async () => {
  const jobs = new ProjectCommands()
  const ctl = new AbortController()
  const session = jobs.session("thread", ctl.signal)
  const tools = projectTools(root, {
    signal: ctl.signal,
    activity: () => {},
    approve: async () => false,
    path: process.env.PATH!,
    access: "ask",
    commands: session,
  })
  const denied = await tools.execute({
    type: "toolCall",
    id: "test",
    name: "run_command",
    arguments: { command: "touch denied", background: true },
  })
  expect(denied.isError).toBe(true)
  expect(existsSync(join(root, "denied"))).toBe(false)
  expect(session.list()).toEqual([])
  const db = new Library(":memory:")
  const r = new Runner(db)
  try {
    const p = r.addProject(root)
    const thread = db.put({
      kind: "thread" as const,
      app: "agent" as const,
      project: p.id,
      id: "thread",
      title: "a",
      updated: 0,
      messages: [],
      choice: { engine: "flint" as const, model: "fixture" },
    })
    const result = await r.commands
      .session(thread.id, ctl.signal)
      .run(root, localServer(), process.env.PATH!, true)
    const job = r.commands.read(thread.id, result.processId!)!
    expect(job.running).toBe(true)
    const url = "http://" + job.addresses[0]
    expect(await (await fetch(url)).text()).toBe("healthy")
    r.remove(p.id)
    expect(r.commands.list(thread.id)).toHaveLength(0)
    await Bun.sleep(600)
    expect(await fetch(url).catch(() => null)).toBeNull()
  } finally {
    r.commands.shutdown()
    db.close()
  }
})

test("vision messages carry structured images, survive branching, and omit raw bytes from snapshots", async () => {
  const url =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="
  const sent: RequestBody[] = []
  await withFlint(
    (body) => {
      sent.push(body)
      return streamReply({ content: "Seen." })
    },
    async (r) => {
      const project = r.addProject(root).id
      const params = {
        app: "agent" as const,
        project,
        choice: { engine: "flint" as const, model: "fixture" },
        access: "ask" as const,
        prompt: "Review",
      }
      await expect(r.begin({ ...params, images: ["data:image/svg+xml;base64,abcd"] })).rejects.toThrow(
        "image",
      )
      await expect(r.begin({ ...params, images: Array(5).fill(url) })).rejects.toThrow("four")
      const t = await r.begin({
        ...params,
        images: [url],
        files: [{ name: "lib.txt", text: "attached source" }],
      })
      while (r.active.has(t.id)) await Bun.sleep(10)
      const id = t.messages[0].images![0]
      expect(JSON.stringify(r.items("agent"))).not.toContain("base64")
      expect(r.db.image(id)).toBe(url)
      expect(sent[0].messages.at(-1)?.content as unknown).toEqual([
        { type: "text", text: expect.stringContaining("attached source") },
        { type: "image_url", image_url: { url } },
      ])
      await ask(r, "Look again", project, t.id)
      expect(JSON.stringify(sent[1])).toContain(url)
      const branch = await r.begin({ ...params, thread: t.id, fork: 2 })
      while (r.active.has(branch.id)) await Bun.sleep(10)
      r.remove(t.id)
      expect(r.db.image(id)).toBe(url)
      r.remove(branch.id)
      expect(r.db.image(id)).toBeUndefined()
    },
  )
})

test("tree listing, glob/regex search, replace_all, trailing-whitespace edits and mismatch diagnostics", async () => {
  mkdirSync(join(root, "src/nested"), { recursive: true })
  writeFileSync(
    join(root, "src/nested/helper.ts"),
    "export const foo = 1\nconst bar = foo + 1   \nexport const baz = foo\n",
  )
  writeFileSync(join(root, "src/nested/big.ts"), "a\n".repeat(25000) + "deep-marker-999\n")
  writeFileSync(join(root, "src/nested/notes.md"), "deep-marker-999\n")
  const tools = projectTools(root, {
    signal: new AbortController().signal,
    activity: () => {},
    approve: async () => true,
    access: "full",
    path: process.env.PATH!,
  })
  const runTool = async (name: string, args: Record<string, string | number | boolean>) => {
    const r = await tools.execute({ id: crypto.randomUUID(), type: "toolCall", name, arguments: args })
    return { error: r.isError, text: r.content[0].type === "text" ? r.content[0].text : "" }
  }
  const tree = await runTool("list_files", { depth: 3 })
  expect(tree.text).toContain("src/nested/helper.ts")
  const matched = await runTool("list_files", { pattern: "*.ts" })
  expect(matched.text).toContain("src/main.ts")
  expect(matched.text).toContain("src/nested/helper.ts")
  expect(matched.text).not.toContain("README.md")
  const deepSearch = await runTool("search_files", { query: "deep-marker-\\d+", regex: true, glob: "*.ts" })
  expect(deepSearch.text).toContain("src/nested/big.ts:25001:")
  expect(deepSearch.text).not.toContain("notes.md")
  expect((await runTool("read_file", { path: "src" })).text).toContain("directory")
  expect((await runTool("read_file", { path: "src/missing.ts" })).text).toContain("File not found")
  const partial = await runTool("read_file", { path: "src/nested/helper.ts", line: 1, limit: 2 })
  expect(partial.text).toContain("(of 4)")
  expect(partial.text).toContain("[Continue with line 3]")
  const multi = await runTool("edit_file", { path: "src/nested/helper.ts", old_text: "foo", new_text: "qux" })
  expect(multi.error).toBe(true)
  expect(multi.text).toContain("3 occurrences at lines 1, 2, 3")
  const miss = await runTool("edit_file", {
    path: "src/nested/helper.ts",
    old_text: "export const foo = 999",
    new_text: "export const foo = 2",
  })
  expect(miss.error).toBe(true)
  expect(miss.text).toContain("Closest text near line 1")
  // Trailing whitespace difference matches cleanly when unique.
  const trimEdit = await runTool("edit_file", {
    path: "src/nested/helper.ts",
    old_text: "const bar = foo + 1\nexport const baz = foo",
    new_text: "const bar = foo + 1\nexport const baz = foo * 2",
  })
  expect(trimEdit.error).toBe(false)
  const all = await runTool("edit_file", {
    path: "src/nested/helper.ts",
    old_text: "foo",
    new_text: "qux",
    replace_all: true,
  })
  expect(all.error).toBe(false)
  expect(readFileSync(join(root, "src/nested/helper.ts"), "utf8")).toBe(
    "export const qux = 1\nconst bar = qux + 1\nexport const baz = qux * 2\n",
  )
})

test("LoopGuard catches 3-call cycles, resets after mutations, and ParagraphDeduper suppresses repeated progress", () => {
  const guard = new LoopGuard()
  const make = (script: string, out: string) => ({
    call: {
      id: script,
      type: "toolCall" as const,
      name: "browser",
      arguments: { action: "evaluate", tabID: "t1", script },
    },
    res: {
      role: "toolResult" as const,
      toolCallId: script,
      toolName: "browser",
      content: [{ type: "text" as const, text: out }],
      isError: false,
      timestamp: 0,
    },
  })
  const cycle = [make("a()", "1"), make("b()", "2"), make("c()", "3")]
  // Two cycles are allowed, third cycle triggers a strategy-change nudge.
  expect(
    guard.record(
      cycle.map((x) => x.call),
      cycle.map((x) => x.res),
    ),
  ).toBe("ok")
  expect(
    guard.record(
      cycle.map((x) => x.call),
      cycle.map((x) => x.res),
    ),
  ).toBe("ok")
  expect(
    guard.record(
      cycle.map((x) => x.call),
      cycle.map((x) => x.res),
    ),
  ).toBe("nudge")
  // A state-changing browser click clears the trace and does not trigger stop.
  const click = {
    call: {
      id: "c",
      type: "toolCall" as const,
      name: "browser",
      arguments: { action: "click", tabID: "t1", selector: "button" },
    },
    res: {
      role: "toolResult" as const,
      toolCallId: "c",
      toolName: "browser",
      content: [{ type: "text" as const, text: "Clicked" }],
      isError: false,
      timestamp: 0,
    },
  }
  expect(guard.record([click.call], [click.res])).toBe("ok")
  // Repeating the same 3-call cycle again triggers strike 2 -> stop.
  expect(
    guard.record(
      cycle.map((x) => x.call),
      cycle.map((x) => x.res),
    ),
  ).toBe("ok")
  expect(
    guard.record(
      cycle.map((x) => x.call),
      cycle.map((x) => x.res),
    ),
  ).toBe("ok")
  expect(
    guard.record(
      cycle.map((x) => x.call),
      cycle.map((x) => x.res),
    ),
  ).toBe("stop")

  const deduper = new ParagraphDeduper()
  const emitted: string[] = []
  const para =
    "Checking the embedded player DOM to verify whether the iframe source resolves cleanly without a redirect loop."
  const r1 = deduper.startRound((d) => emitted.push(d))
  r1.push(para)
  expect(r1.finish(true)).toEqual({ emitted: true, suppressed: false })
  const r2 = deduper.startRound((d) => emitted.push(d))
  r2.push(para.slice(0, 40))
  r2.push(para.slice(40))
  expect(r2.finish(true)).toEqual({ emitted: false, suppressed: true })
  const r3 = deduper.startRound((d) => emitted.push(d))
  r3.push(para + "\n\nTrying a different selector instead.")
  expect(r3.finish(true)).toEqual({ emitted: true, suppressed: true })
  expect(emitted.join("")).toBe(para + "Trying a different selector instead.")
})

test("repeated browser evaluation loop triggers strategy nudge, stops cleanly, and stores duplicate paragraph once", async () => {
  type FullBody = RequestBody & {
    temperature?: number
    repetition_penalty?: number
    presence_penalty?: number
  }
  const seenBodies: FullBody[] = []
  const repeatedPara =
    "I inspected the current browser tab and checked the embedded player frames to see whether any stream URL resolved cleanly on this page without errors."
  let rounds = 0
  await withFlint(
    (body) => {
      seenBodies.push(body as FullBody)
      rounds++
      if (!body.tools?.length) return streamReply({ content: "Stopped after detecting a repeating check." })
      return streamReply(
        {
          content: repeatedPara,
          tool_calls: [
            {
              index: 0,
              id: "c" + rounds + "a",
              type: "function",
              function: {
                name: "run_command",
                arguments: JSON.stringify({ command: "echo same-output-1" }),
              },
            },
            {
              index: 1,
              id: "c" + rounds + "b",
              type: "function",
              function: {
                name: "run_command",
                arguments: JSON.stringify({ command: "echo same-output-2" }),
              },
            },
          ],
        },
        "tool_calls",
      )
    },
    async (r) => {
      const t = await r.begin({
        app: "agent",
        project: r.addProject(root).id,
        choice: { engine: "flint", model: "fixture" },
        access: "full",
        prompt: "Check the page",
      })
      while (r.active.has(t.id)) await Bun.sleep(5)
      const saved = r.read(t.id)
      const reply = saved.messages.at(-1)!
      expect(reply.error).toBeUndefined()
      expect(seenBodies[0].temperature).toBe(0.4)
      expect(seenBodies[0].repetition_penalty).toBe(1.05)
      expect(seenBodies[0].presence_penalty).toBe(0.2)
      // Must break the loop well before 10 rounds and escalate sampling after strike 1.
      expect(seenBodies.length).toBeLessThanOrEqual(7)
      expect(seenBodies.some((b) => b.messages.some((m) => m.content.includes("Loop detected")))).toBe(true)
      expect(seenBodies.some((b) => (b.temperature ?? 0) > 0.4)).toBe(true)
      // The repeated paragraph is stored once, not once per round.
      expect(reply.text.split(repeatedPara).length - 1).toBe(1)
      expect(reply.text).toContain("Stopped after detecting a repeating check.")
    },
  )
})

test("atomic multi-edit edits_file applies all edits or rolls back cleanly, and pruneToolResults trims old batches", async () => {
  writeFileSync(join(root, "src/multi.ts"), "const a = 1\nconst b = 2\nconst c = 3\n")
  const tools = projectTools(root, {
    signal: new AbortController().signal,
    activity: () => {},
    approve: async () => true,
    access: "full",
    path: process.env.PATH!,
  })
  const exec = async (name: string, args: Record<string, unknown>) => {
    const r = await tools.execute({
      id: crypto.randomUUID(),
      type: "toolCall",
      name,
      arguments: args as never,
    })
    return { error: r.isError, text: r.content[0].type === "text" ? r.content[0].text : "" }
  }
  await exec("read_file", { path: "src/multi.ts" })
  // If any edit fails, zero bytes change on disk.
  const failed = await exec("edit_file", {
    path: "src/multi.ts",
    edits: [
      { old_text: "const a = 1", new_text: "const a = 10" },
      { old_text: "const missing = 99", new_text: "const missing = 0" },
    ],
  })
  expect(failed.error).toBe(true)
  expect(failed.text).toContain("Edit 2 of 2 failed")
  expect(readFileSync(join(root, "src/multi.ts"), "utf8")).toBe("const a = 1\nconst b = 2\nconst c = 3\n")
  // Valid atomic batch updates all targets in one diff.
  const ok = await exec("edit_file", {
    path: "src/multi.ts",
    edits: [
      { old_text: "const a = 1", new_text: "const a = 10" },
      { old_text: "const c = 3", new_text: "const c = 30" },
    ],
  })
  expect(ok.error).toBe(false)
  expect(readFileSync(join(root, "src/multi.ts"), "utf8")).toBe("const a = 10\nconst b = 2\nconst c = 30\n")

  // Micro-compaction prunes old tool results & screenshots while keeping recent batches intact.
  const ctx: import("@earendil-works/pi-ai").Context = {
    messages: [
      { role: "user", content: "Inspect", timestamp: 0 },
      ...Array.from({ length: 5 }, (_, i) => [
        {
          role: "assistant" as const,
          api: "openai-completions" as const,
          provider: "flint",
          model: "fixture",
          content: [{ type: "text" as const, text: "step " + i }],
          stopReason: "toolUse" as const,
          timestamp: i,
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
        },
        {
          role: "toolResult" as const,
          toolCallId: "c" + i,
          toolName: i === 0 ? "browser" : "read_file",
          content:
            i === 0
              ? [
                  { type: "text" as const, text: "shot\n" + "z".repeat(500) },
                  { type: "image" as const, mimeType: "image/jpeg", data: "abc" },
                ]
              : [{ type: "text" as const, text: `file-${i}.ts\n` + "x".repeat(600) }],
          isError: false,
          timestamp: i,
        },
      ]).flat(),
    ],
  }
  expect(pruneToolResults(ctx, 1, 2)).toBe(true)
  const oldest = ctx.messages[2]
  const latest = ctx.messages.at(-1)!
  expect(oldest.role === "toolResult" && oldest.content.every((p) => p.type === "text")).toBe(true)
  expect(
    oldest.role === "toolResult" && oldest.content[0].type === "text" && oldest.content[0].text,
  ).toContain("pruned for context")
  expect(
    latest.role === "toolResult" && latest.content[0].type === "text" && latest.content[0].text,
  ).toContain("file-4.ts")
})

test("Flint thinking effort sends reasoning_effort, streams thinking deltas, and passes cache_salt", async () => {
  const oldPort = process.env.FLINT_PORT
  const db = new Library(":memory:")
  const seen: Record<string, unknown>[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      if (new URL(req.url).pathname === "/v1/models") {
        return Response.json({
          data: [
            { id: "qwen4", context_length: 131072, reasoning: { thinks: true, efforts: ["low", "high"] } },
          ],
        })
      }
      seen.push((await req.json()) as Record<string, unknown>)
      const chunk1 = {
        id: "chatcmpl-1",
        object: "chat.completion.chunk",
        created: 1,
        model: "qwen4",
        choices: [
          { index: 0, delta: { role: "assistant", reasoning_content: "Plan step 1." }, finish_reason: null },
        ],
      }
      const chunk2 = {
        id: "chatcmpl-1",
        object: "chat.completion.chunk",
        created: 1,
        model: "qwen4",
        choices: [{ index: 0, delta: { content: "Final answer." }, finish_reason: "stop" }],
      }
      return new Response(
        `data: ${JSON.stringify(chunk1)}\n\ndata: ${JSON.stringify(chunk2)}\n\ndata: [DONE]\n\n`,
        {
          headers: { "Content-Type": "text/event-stream" },
        },
      )
    },
  })
  try {
    process.env.FLINT_PORT = String(server.port)
    const r = new Runner(db)
    const t = await r.begin({
      app: "agent",
      project: r.addProject(root).id,
      access: "full",
      thinking: "high",
      choice: { engine: "flint", model: "qwen4" },
      prompt: "Analyze",
    })
    while (r.active.has(t.id)) await Bun.sleep(5)
    const saved = r.read(t.id)
    expect(seen[0].reasoning_effort).toBe("high")
    expect(seen[0].chat_template_kwargs).toEqual({ enable_thinking: true })
    expect(typeof seen[0].cache_salt).toBe("string")
    expect(saved.messages.at(-1)?.thinking).toBe("Plan step 1.")
    expect(saved.messages.at(-1)?.text).toBe("Final answer.")
  } finally {
    if (oldPort === undefined) delete process.env.FLINT_PORT
    else process.env.FLINT_PORT = oldPort
    server.stop(true)
    db.close()
  }
})

test("thinking defaults ON using model default across Chat and Scenes, and turns OFF when requested", async () => {
  const oldPort = process.env.FLINT_PORT
  const db = new Library(":memory:")
  const seen: Record<string, unknown>[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      if (new URL(req.url).pathname === "/v1/models") {
        return Response.json({
          data: [
            {
              id: "qwen4-think",
              context_length: 131072,
              reasoning: { thinks: true, efforts: ["low", "high", "xhigh"], default: "high" },
            },
          ],
        })
      }
      seen.push((await req.json()) as Record<string, unknown>)
      const chunks = [
        {
          id: "c1",
          object: "chat.completion.chunk",
          created: 1,
          model: "qwen4-think",
          choices: [
            {
              index: 0,
              delta: { role: "assistant", reasoning_content: "Deep thought." },
              finish_reason: null,
            },
          ],
        },
        {
          id: "c1",
          object: "chat.completion.chunk",
          created: 1,
          model: "qwen4-think",
          choices: [{ index: 0, delta: { content: "Reply." }, finish_reason: "stop" }],
        },
      ]
      return new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n", {
        headers: { "Content-Type": "text/event-stream" },
      })
    },
  })
  try {
    process.env.FLINT_PORT = String(server.port)
    const r = new Runner(db)
    const chatDefault = await r.begin({
      app: "chat",
      choice: { engine: "flint", model: "qwen4-think" },
      prompt: "Hello",
    })
    while (r.active.has(chatDefault.id)) await Bun.sleep(5)
    expect(seen[0].reasoning_effort).toBe("high")
    expect(seen[0].chat_template_kwargs).toEqual({ enable_thinking: true })
    expect(r.read(chatDefault.id).messages.at(-1)?.thinking).toBe("Deep thought.")

    const chatOff = await r.begin({
      app: "chat",
      choice: { engine: "flint", model: "qwen4-think" },
      thinking: "off",
      prompt: "Fast answer",
    })
    while (r.active.has(chatOff.id)) await Bun.sleep(5)
    expect(seen[1].reasoning_effort).toBeUndefined()
    expect(seen[1].chat_template_kwargs).toEqual({ enable_thinking: false })
  } finally {
    if (oldPort === undefined) delete process.env.FLINT_PORT
    else process.env.FLINT_PORT = oldPort
    server.stop(true)
    db.close()
  }
})
