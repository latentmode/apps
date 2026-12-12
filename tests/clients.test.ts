import { expect, test } from "bun:test"
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { client, clientError, codexPolicy } from "../apps/runner/clients"
import { askProfile } from "../apps/runner/sessions"
import type { Run } from "../apps/runner/providers"
import type { Access, Engine } from "../packages/protocol"

function fixture(engine: Engine, access: Access = "ask", allow = false) {
  const writes: Record<string, any>[] = [],
    requests: string[] = [],
    output: string[] = []
  const run: Run = {
    thread: {
      kind: "thread",
      app: "agent",
      id: "t",
      updated: 0,
      title: "Test",
      choice: { engine, model: "" },
      messages: [],
    },
    signal: new AbortController().signal,
    cwd: "/sample",
    access,
    activity: () => {},
    text: (s) => output.push(s),
    approve: async (title, detail) => {
      requests.push(title + " " + detail)
      return allow
    },
  }
  const c = client(run, "hello", (m) => writes.push(m))
  c.start()
  return { writes, requests, output, run, receive: c.receive }
}

test("Antigravity negotiates ACP, sends the prompt over stdio, and streams only visible text", async () => {
  const { writes, receive, output } = fixture("agy", "auto")
  expect(writes[0].method).toBe("initialize")
  await receive({ id: 1, result: { protocolVersion: 1 } })
  expect(writes.at(-1)?.params.cwd).toBe("/sample")
  await receive({
    id: 2,
    result: { sessionId: "s", modes: { availableModes: [{ id: "default" }, { id: "auto" }] } },
  })
  expect(writes.at(-1)?.params.modeId).toBe("auto")
  await receive({ id: 3, result: {} })
  expect(writes.at(-1)?.params.prompt[0].text).toBe("hello")
  const update = (sessionUpdate: string, text: string) =>
    receive({
      method: "session/update",
      params: { update: { sessionUpdate, content: { type: "text", text } } },
    })
  await update("agent_thought_chunk", "private")
  await update("agent_message_chunk", "Hel")
  await update("agent_message_chunk", "lo")
  expect(await receive({ id: 4, result: { stopReason: "end_turn" } })).toBe(true)
  expect(output.join("")).toBe("Hello")
})

test("Antigravity decisions never select permanent grants or answer unrelated questions", async () => {
  for (const allow of [true, false]) {
    const { writes, receive, requests } = fixture("agy", "ask", allow)
    const options = ["allow_always", "allow_once", "reject_once"].map((kind, index) => ({
      kind,
      optionId: String(index),
    }))
    const send = (o: typeof options) =>
      receive({
        method: "session/request_permission",
        id: 1,
        params: { toolCall: { title: "Write file", rawInput: { path: "notes.md" } }, options: o },
      })
    await send(options)
    expect(requests[0]).toContain("notes.md")
    expect(writes.at(-1)?.result.outcome.optionId).toBe(allow ? "1" : "2")
    await send([options[0]])
    expect(writes.at(-1)?.result.outcome.outcome).toBe("cancelled")
    expect(requests).toHaveLength(1)
  }
})

test("Antigravity shows the actual target and contents for a single-file write", async () => {
  const { receive, requests } = fixture("agy")
  await receive({
    method: "session/request_permission",
    id: 3,
    params: {
      toolCall: {
        rawInput: { Path: "/sample/src/a.ts", Content: "export const n = 3" },
        locations: [{ path: "/sample/src/a.ts" }],
      },
      options: [{ kind: "allow_once", optionId: "1" }],
    },
  })
  expect(requests).toEqual(["Write src/a.ts? export const n = 3"])
  await receive({
    method: "session/request_permission",
    id: 4,
    params: {
      toolCall: {
        rawInput: { Path: "/sample/note.txt", Content: "hello", Overwrite: true },
        locations: [{ path: "/sample/note.txt" }],
      },
      options: [{ kind: "allow_once", optionId: "1" }],
    },
  })
  expect(requests[1]).toBe("Write note.txt? This will replace any existing file.\n\nhello")
})

test("Ask overrides workspace write defaults without editing the user's settings", () => {
  const root = mkdtempSync(join(tmpdir(), "latent-ask-test-"))
  try {
    const settings = join(root, "settings.json")
    const original = JSON.stringify({
      agentMode: "accept-edits",
      permissions: { deny: ["read_file(private)"], ask: ["download_url(*)"], allow: ["write_file(*)"] },
    })
    writeFileSync(settings, original)
    const profile = askProfile(root)
    const rules = JSON.parse(readFileSync(join(root, profile.name, "settings.json"), "utf8")).permissions
    expect(rules.deny).toEqual(["read_file(private)"])
    expect(rules.ask).toContain("download_url(*)")
    expect(rules.ask).toContain("write_file(*)")
    expect(rules.ask).toContain("command(*)")
    expect(rules.allow).toBeUndefined()
    profile.clean()
    expect(existsSync(join(root, profile.name))).toBe(false)
    expect(readFileSync(settings, "utf8")).toBe(original)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("Codex reviews per mode, falls back only for missing account models and never duplicates streamed text", async () => {
  expect(codexPolicy("full")).toMatchObject({ sandbox: "danger-full-access", approvalPolicy: "never" })
  expect(codexPolicy("auto")).toMatchObject({ sandbox: "workspace-write", approvalsReviewer: "auto_review" })
  expect(codexPolicy("ask")).toMatchObject({
    sandbox: "read-only",
    approvalPolicy: "untrusted",
    approvalsReviewer: "user",
  })
  const { writes, receive, output } = fixture("codex")
  await receive({ id: 1, result: {} })
  expect(writes.at(-1)?.method).toBe("thread/start")
  await receive({ id: 2, result: { thread: { id: "t" }, model: "unavailable", modelProvider: "openai" } })
  await receive({ id: 4, result: { data: [{ id: "included", isDefault: true }] } })
  expect(writes.at(-1)?.params.model).toBe("included")
  await receive({
    method: "item/agentMessage/delta",
    params: { threadId: "child", itemId: "child", delta: "child output" },
  })
  expect(
    await receive({ method: "turn/completed", params: { threadId: "child", turn: { status: "completed" } } }),
  ).toBe(false)
  await receive({ method: "item/commandExecution/requestApproval", id: 3, params: { command: "git status" } })
  expect(writes.at(-1)?.result.decision).toBe("decline")
  await receive({ method: "item/agentMessage/delta", params: { itemId: "x", delta: "Hello" } })
  await receive({
    method: "item/completed",
    params: { item: { type: "agentMessage", id: "x", text: "Hello" } },
  })
  expect(output.join("")).toBe("Hello")
  expect(await receive({ method: "turn/completed", params: { turn: { status: "completed" } } })).toBe(true)
})

test("Claude replies to tool checks with the original input and preserves streaming", async () => {
  const { writes, receive, output } = fixture("claude", "ask", true)
  const input = { file_path: "note.txt", content: "sample" }
  await receive({
    type: "assistant",
    parent_tool_use_id: "child",
    message: { content: [{ type: "text", text: "child output" }] },
  })
  await receive({
    type: "control_request",
    request_id: "req",
    request: { subtype: "can_use_tool", tool_name: "Write", input },
  })
  expect(writes.at(-1)?.response).toMatchObject({
    request_id: "req",
    response: { behavior: "allow", updatedInput: input },
  })
  await receive({ type: "stream_event", event: { delta: { type: "text_delta", text: "Hello" } } })
  await receive({ type: "assistant", message: { content: [{ type: "text", text: "Hello" }] } })
  expect(await receive({ type: "result", result: "Hello" })).toBe(true)
  expect(output.join("")).toBe("Hello")
})

test("Claude and Codex activity labels include concise targets", async () => {
  const events: string[] = []
  const run: Run = {
    thread: {
      kind: "thread",
      app: "agent",
      id: "t",
      updated: 0,
      title: "Test",
      choice: { engine: "claude", model: "" },
      messages: [],
    },
    signal: new AbortController().signal,
    cwd: "/sample",
    access: "full",
    activity: (s) => events.push(s),
    text: () => {},
    approve: async () => true,
  }
  const c = client(run, "go", () => {})
  await c.receive({
    type: "assistant",
    message: { content: [{ type: "tool_use", name: "Read", input: { file_path: "/sample/src/app.ts" } }] },
  })
  expect(events).toEqual(["Read · src/app.ts"])
  const codexEvents: string[] = []
  const codexClient = client(
    {
      ...run,
      thread: { ...run.thread, choice: { engine: "codex", model: "" } },
      activity: (s) => codexEvents.push(s),
    },
    "go",
    () => {},
  )
  await codexClient.receive({
    method: "item/started",
    params: { item: { type: "commandExecution", command: "bun test" } },
  })
  await codexClient.receive({
    method: "item/completed",
    params: { item: { type: "commandExecution", command: "bun test", exitCode: 1 } },
  })
  expect(codexEvents).toEqual(["Run · bun test", "Command exited 1 · bun test"])
})
test("client failures identify a recovery action", () => {
  const { run } = fixture("agy")
  expect(clientError(run, "unauthenticated").message).toContain("agy login")
  expect(clientError(run, "resource_exhausted").message).toContain("usage limit")
  expect(clientError(run, "failure Bearer example").message).not.toContain("example")
})

test("image input uses each coding client's payload format", async () => {
  const url = "data:image/png;base64,YWJj"
  const images = new Map([["a", url]])
  const open = fixture("codex")
  open.run.images = images
  await open.receive({ id: 1, result: {} })
  await open.receive({ id: 2, result: { thread: { id: "t" } } })
  expect(open.writes.at(-1)?.params.input[1]).toEqual({ type: "image", url })
  const claude = fixture("claude")
  claude.run.images = images
  const rows: Record<string, any>[] = []
  client(claude.run, "query", (m) => rows.push(m)).start()
  expect(rows[0].message.content[0]).toEqual({
    type: "image",
    source: { type: "base64", media_type: "image/png", data: "YWJj" },
  })
  const agy = fixture("agy")
  agy.run.images = images
  await expect(agy.receive({ id: 1, result: {} })).rejects.toThrow("image input")
  await agy.receive({ id: 1, result: { agentCapabilities: { promptCapabilities: { image: true } } } })
  await agy.receive({ id: 2, result: { sessionId: "s", modes: { availableModes: [{ id: "default" }] } } })
  await agy.receive({ id: 3, result: {} })
  expect(agy.writes.at(-1)?.params.prompt[1]).toEqual({ type: "image", data: "YWJj", mimeType: "image/png" })
})
