// Repeatable transport benchmark. No real project, library, CLI or inference request.
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Library } from "../apps/runner/db"
import { Runner } from "../apps/runner/runner"
import { serve } from "../apps/runner/http"
import { uid, cursor, mergeReply, type Item, type Thread } from "../packages/protocol"
import type { Run } from "../apps/runner/providers"
import assert from "node:assert/strict"

const tmp = mkdtempSync(join(tmpdir(), "latent-bench-"))
class BenchLibrary extends Library {
  writes = 0
  override put<T extends Item>(item: T) {
    this.writes++
    return super.put(item)
  }
}
const db = new BenchLibrary(join(tmp, "bench.sqlite"))
let output!: Run, finish!: () => void
const runner = new Runner(
  db,
  async (r) =>
    new Promise<void>((resolve) => {
      output = r
      finish = resolve
    }),
)
const token = uid()
const server = serve(runner, token, "./dist", 0)
try {
  const project = runner.addProject(tmp, false).id
  const choice = { engine: "codex", model: "" } as const
  const sample = db.put<Thread>({
    kind: "thread",
    app: "agent",
    id: uid(),
    title: "Sample",
    project,
    choice,
    updated: 0,
    messages: Array.from({ length: 80 }, (_, i) => ({
      role: i % 2 ? "assistant" : "user",
      text: String(i).padEnd(1024, "x"),
    })),
  })
  const initial = db.writes
  let view = await runner.begin({
    app: "agent",
    thread: sample.id,
    project,
    choice,
    access: "ask",
    prompt: "Test",
  })
  let bytes = 0,
    elapsed = 0
  async function poll() {
    const start = performance.now()
    const res = await fetch("http://127.0.0.1:" + server.port + "/api/poll", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify(cursor(view)),
    })
    assert(res.ok)
    const data = await res.arrayBuffer()
    bytes += data.byteLength
    const next = JSON.parse(new TextDecoder().decode(data))
    if (next) view = mergeReply(view, next)
    elapsed += performance.now() - start
  }
  const chunk = "Some streamed text. ".repeat(6)
  for (let i = 0; i < 20; i++) {
    await Bun.sleep(125)
    output.text(chunk)
    await poll()
  }
  finish()
  while (runner.active.size) await Bun.sleep(1)
  await poll()
  assert.equal(view.messages.at(-1)?.text, chunk.repeat(20))
  assert.equal(view.messages.at(-1)?.status, "done")
  console.log({
    polls: 21,
    responseBytes: bytes,
    sqliteChanges: db.writes - initial,
    requestAndMergeMs: Math.round(elapsed * 10) / 10,
  })
} finally {
  server.stop(true)
  db.close()
  rmSync(tmp, { recursive: true, force: true })
}
