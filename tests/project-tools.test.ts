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
import { projectCommand } from "../apps/runner/project-command"
import type { Access } from "../packages/protocol"
import { trimProjectContext } from "../apps/runner/providers"
import type { Context } from "@earendil-works/pi-ai"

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
    await expect(
      r.begin({ ...job, app: "chat", project: undefined, shareProject: true, access: "full" }),
    ).rejects.toThrow()
  } finally {
    db.close()
  }
})

test("context trimming preserves the current request and matched calls with their results", () => {
  const messages = [
    { role: "user", content: "old".repeat(10000) },
    { role: "assistant", content: [{ type: "text", text: "ok" }] },
    { role: "user", content: "Fix the parser" },
    ...Array.from({ length: 14 }, (_, i) => [
      {
        role: "assistant",
        content: [{ type: "toolCall", name: "read_file", id: String(i), arguments: { path: i + ".ts" } }],
      },
      { role: "toolResult", toolCallId: String(i), content: [{ type: "text", text: "x".repeat(6000) }] },
    ]).flat(),
  ] as Context["messages"]
  trimProjectContext({ messages })
  expect(messages[0].content).toContain("Fix the parser")
  expect(messages[0].content).toContain("omitted")
  expect(messages.length).toBeLessThan(20)
  expect(messages.at(-1)).toMatchObject({ role: "toolResult", toolCallId: "13" })
  for (let i = 1; i < messages.length; i += 2) {
    const call = messages[i]
    if (call.role !== "assistant" || call.content[0].type !== "toolCall") throw Error("Unpaired tool result")
    expect(messages[i + 1]).toMatchObject({ role: "toolResult", toolCallId: call.content[0].id })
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

function actions(calls: { name: string; args: Record<string, string> }[]) {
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
