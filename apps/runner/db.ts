import { Database } from "bun:sqlite"
import type { Revision, RevisionKind } from "../../packages/protocol/manuscript"
import { words, type Story, type Item, type Thread, type Surface, surfaces } from "../../packages/protocol"

// Older versions saved character and manuscript threads under Chat.
// Route them on read so IDs, revision timestamps and original records remain intact.
function decodeItem(value: string): Item {
  const item: Item = JSON.parse(value)
  if (
    item.kind === "thread" &&
    item.app === "chat" &&
    (item.character || item.story || item.messages.some((line) => line.writing))
  ) {
    item.app = "scenes"
  }
  return item
}

export class Library {
  private db: Database
  private last = 0
  constructor(file: string) {
    this.db = new Database(file, { create: true, strict: true })
    this.db.exec(
      "PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3500; CREATE TABLE IF NOT EXISTS records (id TEXT PRIMARY KEY, value TEXT NOT NULL)",
    )
    this.db.exec(`CREATE TABLE IF NOT EXISTS story_versions (
      story TEXT NOT NULL, version INTEGER NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL,
      words INTEGER NOT NULL, snapshot BLOB NOT NULL, PRIMARY KEY(story,version)
    )`)
    this.db.exec("CREATE TABLE IF NOT EXISTS model_budgets (model TEXT PRIMARY KEY, tokens INTEGER NOT NULL)")
    this.db.exec("CREATE TABLE IF NOT EXISTS images (id TEXT PRIMARY KEY, data TEXT NOT NULL)")
    for (const item of this.all()) {
      if (
        item.kind === "story" &&
        !this.db.query("SELECT 1 FROM story_versions WHERE story=? AND version=?").get(item.id, item.updated)
      )
        this.record(item, "baseline", "")

      this.last = Math.max(this.last, item.updated)
      if (item.kind !== "thread") continue
      const tail = item.messages.at(-1)
      if (tail?.status === "running") {
        if (item.meter?.compacting) item.meter = undefined
        tail.status = "stopped"
        tail.error = "The runner closed during this reply. Check the project before retrying."
        this.put(item)
      }
    }
  }
  budgets() {
    return Object.fromEntries(
      this.db
        .query<{ model: string; tokens: number }, []>("SELECT model, tokens FROM model_budgets")
        .all()
        .map(({ model, tokens }) => [model, tokens]),
    )
  }
  setBudgets(changes: Record<string, number | null>) {
    this.db.transaction(() => {
      for (const [key, tokens] of Object.entries(changes)) {
        if (tokens === null) this.db.run("DELETE FROM model_budgets WHERE model=?", [key])
        else this.db.run("INSERT OR REPLACE INTO model_budgets VALUES (?,?)", [key, tokens])
      }
    })()
  }
  all(): Item[] {
    return this.db
      .query<{ value: string }, []>("SELECT value FROM records")
      .all()
      .map((r) => decodeItem(r.value))
  }
  forApp(app: Surface): Item[] {
    if (!surfaces.includes(app)) throw Error("Unknown app. Reload this window.")
    return this.all().filter((item) => {
      if (item.kind === "thread") return item.app === app
      if (item.kind === "project") return app === "agent"
      return app === "scenes"
    })
  }
  get(id?: string): Item | undefined {
    if (!id) return
    const row = this.db.query<{ value: string }, [string]>("SELECT value FROM records WHERE id=?").get(id)
    return row ? decodeItem(row.value) : undefined
  }
  private record(story: Story, kind: RevisionKind, detail: string) {
    const snapshot = Bun.gzipSync(Buffer.from(JSON.stringify(story)), { level: 3 })
    this.db.run(
      "INSERT INTO story_versions (story,version,kind,detail,words,snapshot) VALUES (?,?,?,?,?,?)",
      [story.id, story.updated, kind, detail.slice(0, 500), words(story.text), snapshot],
    )
  }
  revisions(id: string) {
    return this.db
      .query<Revision, [string]>(
        "SELECT version,kind,detail,words FROM story_versions WHERE story=? ORDER BY version DESC",
      )
      .all(id)
  }
  compare(id: string, version: number) {
    if (!Number.isSafeInteger(version)) throw Error("Choose a saved version.")
    const rows = this.db
      .query<{ version: number; snapshot: Uint8Array<ArrayBuffer> }, [string, number]>(
        "SELECT version,snapshot FROM story_versions WHERE story=? AND version<=? ORDER BY version DESC LIMIT 2",
      )
      .all(id, version)
    if (rows[0]?.version !== version) throw Error("Version not found.")
    const decode = (blob: Uint8Array<ArrayBuffer>): Story =>
      JSON.parse(new TextDecoder().decode(Bun.gunzipSync(blob)))
    return { before: rows[1] ? decode(rows[1].snapshot) : null, after: decode(rows[0].snapshot) }
  }
  stamp(item: Item) {
    this.last = Math.max(this.last + 1, Date.now())
    item.updated = this.last
  }
  put<T extends Item>(item: T, kind?: RevisionKind, detail = ""): T {
    const initial = item.kind === "story" && !item.updated && !this.get(item.id)
    this.stamp(item)
    const write = () =>
      this.db.run("INSERT OR REPLACE INTO records(id,value) VALUES (?,?)", [item.id, JSON.stringify(item)])
    if (item.kind === "story") {
      this.db.transaction(() => {
        write()
        this.record(item, kind ?? (initial ? "created" : "manual"), detail)
      })()
    } else write()
    return item
  }
  image(id: string) {
    return this.db.query<{ data: string }, [string]>("SELECT data FROM images WHERE id=?").get(id)?.data
  }
  // Store image bytes once, outside the thread rewritten at every streaming checkpoint.
  startTurn(thread: Thread, images: Map<string, string>) {
    this.db.transaction(() => {
      for (const [id, data] of images) this.db.run("INSERT INTO images VALUES (?,?)", [id, data])
      this.put(thread)
    })()
  }
  remove(id: string) {
    this.db.transaction(() => {
      const item = this.get(id)
      this.db.run("DELETE FROM story_versions WHERE story=?", [id])
      this.db.run("DELETE FROM records WHERE id=?", [id])
      if (item?.kind === "thread" && item.messages.some((line) => line.images?.length)) {
        // Branches can still refer to earlier messages in the deleted chat.
        this.db.run(`DELETE FROM images WHERE id NOT IN (
          SELECT image.value FROM records, json_each(records.value, '$.messages') AS msg,
          json_each(msg.value, '$.images') AS image WHERE image.type='text'
        )`)
      }
    })()
  }
  close() {
    this.db.close()
  }
}
export function started(t: Thread) {
  return t.messages.at(-1)?.status === "running"
}
