import { test, expect } from "bun:test"
import { Database } from "bun:sqlite"
import { join } from "node:path"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { Library } from "../apps/runner/db"
import { Runner } from "../apps/runner/runner"
import { type Story, type Send, type Line } from "../packages/protocol"
import { patchText, proposedText } from "../packages/protocol/manuscript"
import { instructions } from "../apps/runner/providers"
import { differences } from "../apps/scenes/differences"

const initial: Story = {
  id: "",
  updated: 0,
  kind: "story",
  title: "The ferry",
  text: "Blue light.\n\nThe ship left at noon.",
  notes: "Rain",
  cast: [],
}
const request: Send = {
  app: "scenes",
  prompt: "Use green instead of blue",
  mode: "plan",
  choice: { engine: "openrouter", model: "test" },
}
const patch = (...edits: unknown[]) => JSON.stringify({ edits })
test("edit matches unique passages in the original, even for chained replacements", () => {
  expect(
    patchText("Red blue", patch({ find: "Red", replace: "blue" }, { find: "blue", replace: "gray" })),
  ).toBe("blue gray")
  expect(patchText("Ella met Ella", patch({ find: "Ella", replace: "Ivy", all: true }))).toBe("Ivy met Ivy")
  expect(() => patchText("Ella met Ella", patch({ find: "Ella", replace: "Ivy" }))).toThrow("more than once")
  expect(() =>
    patchText("A B C", patch({ find: "A B", replace: "X" }, { find: "B C", replace: "Y" })),
  ).toThrow("overlap")
  expect(() =>
    patchText("old", patch({ find: "old", replace: "new" }, { find: "missing", replace: "X" })),
  ).toThrow("match")
  expect(() => patchText("story", "A plain continuation.")).toThrow("didn’t return an edit")
  expect(() => patchText("story", patch({ find: "", replace: "Another paragraph" }))).toThrow()
})
test("selection is bounded, preserves outer whitespace and rejects incomplete replies", () => {
  const source = { ...initial, text: "🔔 today\nand tomorrow" }
  const selection: Line = {
    role: "assistant",
    status: "done",
    writing: { base: 0, mode: "selection", start: 2, end: 9 },
    text: "yesterday",
  }
  expect(proposedText(source, selection)).toEqual("🔔 yesterday\nand tomorrow")
  expect(instructions(undefined, source, [], selection.writing)).toContain("<selection> today\n</selection>")
  expect(() => proposedText(source, { ...selection, status: "stopped" })).toThrow()
  expect(() =>
    proposedText(source, { ...selection, writing: { base: 0, mode: "selection", start: -1, end: 4 } }),
  ).toThrow()
  expect(() => proposedText(source, { ...selection, writing: { base: 0, mode: "write" } })).toThrow()
  expect(proposedText(source, { ...selection, writing: { base: 0, mode: "continue" } })).toBe(
    source.text + "\n\nyesterday",
  )
})
test("proposals cannot overwrite a newer edit, replay, or change a different document", async () => {
  const db = new Library(":memory:")
  const r = new Runner(db, async (req) => req.text(patch({ find: "Blue", replace: "Green" })))
  try {
    const a = (await r.save(initial)) as Story
    const b = (await r.save(initial)) as Story
    const run = async (story: Story) => {
      const t = await r.begin({ ...request, story: story.id, writing: { base: story.updated, mode: "edit" } })
      await Bun.sleep(1)
      return r.read(t.id)
    }
    const next = await run(a)
    expect(r.revisions(a.id)).toHaveLength(1)
    expect(() => r.apply(b.id, b.updated, next.id, next.updated)).toThrow()
    const changed = r.apply(a.id, a.updated, next.id, next.updated)
    expect(changed.text).toEqual(initial.text.replace("Blue", "Green"))
    expect(() => r.apply(a.id, a.updated, next.id, next.updated)).toThrow()
    const proposed = await run(b)
    const saved = (await r.save({ ...b, text: "I typed something." })) as Story
    expect(() => r.apply(b.id, saved.updated, proposed.id, proposed.updated)).toThrow("changed")
    expect(() => r.restore(b.id, b.updated, b.updated)).toThrow("changed")
    expect(r.revisions(a.id).map((item) => item.kind)).toEqual(["edit", "created"])
    const restored = r.restore(a.id, changed.updated, a.updated)
    expect(restored.text).toBe(initial.text)
    expect(r.revisions(a.id)).toHaveLength(3)
    expect(r.compare(a.id, restored.updated).before?.text).toBe(changed.text)
    expect(r.compare(a.id, changed.updated).after.text).toBe(changed.text)
    expect(() => r.compare(a.id, saved.updated)).toThrow()
    r.remove(a.id)
    expect(db.revisions(a.id)).toHaveLength(0)
    expect(db.revisions(b.id)).toHaveLength(2)
  } finally {
    db.close()
  }
})
test("an instant reply cannot advertise a finished edit with its earlier version number", async () => {
  const db = new Library(":memory:")
  try {
    const runner = new Runner(db, async ({ text }) => text(patch({ find: "Blue", replace: "Green" })))
    const story = await runner.save(initial)
    const ticket = await runner.begin({
      ...request,
      story: story.id,
      writing: { base: story.updated, mode: "edit" },
    })
    await Bun.sleep(1)
    const reply = runner.read(ticket.id)
    expect(ticket.messages.at(-1)?.status).toBe("running")
    expect(reply.messages.at(-1)?.status).toBe("done")
    expect(reply.updated).toBeGreaterThan(ticket.updated)
    expect(runner.apply(story.id, story.updated, reply.id, reply.updated).text).toStartWith("Green")
  } finally {
    db.close()
  }
})
test("pre-upgrade stories acquire a baseline once and all revisions survive reopen", async () => {
  const root = mkdtempSync(join(tmpdir(), "latent-revisions-"))
  const filename = join(root, "older.sqlite")
  try {
    const older = new Database(filename)
    const story = { ...initial, id: "existing", updated: 123 }
    older.run("CREATE TABLE records(id TEXT PRIMARY KEY,value TEXT NOT NULL)")
    older.run("INSERT INTO records VALUES (?,?)", [story.id, JSON.stringify(story)])
    older.close()
    const first = new Library(filename)
    expect(first.revisions(story.id).map((r) => r.kind)).toEqual(["baseline"])
    const r = new Runner(first)
    await r.save(story)
    const newStory = await r.save({ ...story, title: "Two ferries", notes: "No rain", text: "你好 🌤️" })
    if (newStory.kind !== "story") throw Error("Expected a story")
    first.close()
    const second = new Library(filename)
    expect(second.revisions(story.id)).toHaveLength(2)
    const pair = second.compare(story.id, newStory.updated)
    expect(pair.before).toEqual(story)
    expect(pair.after).toEqual(newStory)
    second.close()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
test("inline diff reconstructs both versions including blank lines", () => {
  const before = "Hello  rain.\n\nGoodbye.\n",
    after = "Hello, sun.\n\nWarmly.\n\n"
  const parts = differences(before, after)
  expect(
    parts
      .filter((p) => !p.added)
      .map((p) => p.value)
      .join(""),
  ).toBe(before)
  expect(
    parts
      .filter((p) => !p.removed)
      .map((p) => p.value)
      .join(""),
  ).toBe(after)
})
