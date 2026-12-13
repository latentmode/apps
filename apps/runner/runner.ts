import { proposedText, validateWriting } from "../../packages/protocol/manuscript"
import {
  accessModes,
  thinkingEfforts,
  type Approval,
  type ReplyCursor,
  type ReplyUpdate,
  type Surface,
  engines,
  surfaces,
  uid,
  isCLI,
  names,
  maxBudget,
  imageLimit,
  maxImages,
  maxFiles,
  textLimit,
  modelKey,
  minBudget,
  workingLimit,
  type Item,
  type Send,
  type Story,
  type Character,
  type Thread,
  type ToolDetail,
  type Project,
  type Line,
} from "../../packages/protocol"
import { Library, started } from "./db"
import { BrowserChannel } from "./browser"
import { ProjectCommands } from "./project-command"
import { project, checkedPath, changes, hasGit } from "./projects"
import { run, keySlot, services, localModels, localSummary, modelWindows, textOnly } from "./providers"
import { compactHistory, type Summary } from "./context"

function clean(v: unknown, limit: number, required = false) {
  if (typeof v !== "string" || v.length > limit || (required && !v.trim()))
    throw Error("Provide valid text up to " + limit.toLocaleString() + " characters.")
  return v
}

export class Runner {
  readonly browser = new BrowserChannel()
  readonly commands = new ProjectCommands()
  active = new Map<string, AbortController>()
  private live = new Map<string, Thread>()
  // Previews stay local and out of SQLite, subsequent prompts and the streaming poll.
  private previews = new Map<string, { thread: string; detail: ToolDetail }>()
  preview(id: string) {
    const entry = this.previews.get(id)
    if (!entry || !this.db.get(entry.thread)) return null
    const job = entry.detail.processId && this.commands.read(entry.thread, entry.detail.processId)
    return job
      ? { ...entry.detail, body: `$ ${job.command}\n\n${job.output}\n\n${job.status}` }
      : entry.detail
  }
  private pending = new Map<string, { request: Approval; finish: (allow: boolean) => void }>()
  constructor(
    public db: Library,
    private generate = run,
  ) {}
  private item<K extends Item["kind"]>(id: string, kind: K) {
    const row = this.db.get(id)
    if (!row || row.kind !== kind) throw Error("Item no longer available. Refresh to reload.")
    return row as Extract<Item, { kind: K }>
  }
  async save(item: Story | Character) {
    const old = item.id ? this.item(item.id, item.kind) : null
    if (old && item.updated !== old.updated)
      throw Error("This was changed in another window. Copy your edits before reloading.")
    const base = { id: old?.id || uid(), updated: 0, title: clean(item.title, 130, true).trim() }
    if (item.kind === "story") {
      const cast = item.cast.map((id) => this.item(id, "character").id)
      if (
        old?.kind === "story" &&
        old.title === base.title &&
        old.text === item.text &&
        old.notes === item.notes &&
        JSON.stringify(old.cast) === JSON.stringify(cast)
      )
        return old
      return this.db.put<Story>({
        ...base,
        kind: "story",
        text: clean(item.text, 800000),
        notes: clean(item.notes, 30000),
        cast,
      })
    }
    if (item.kind !== "character") throw Error("Invalid document type.")
    if (item.portrait && !/^data:image\/(png|jpeg|webp);base64,[a-zA-Z0-9+/=]+$/.test(item.portrait))
      throw Error("Choose a PNG, JPEG or WebP portrait.")
    return this.db.put<Character>({
      ...base,
      kind: "character",
      bio: clean(item.bio, 16000),
      scenario: clean(item.scenario, 10000),
      voice: clean(item.voice, 5000),
      greeting: clean(item.greeting, 7000),
      color: Number(item.color) || 0,
      portrait: clean(item.portrait, 512000),
    })
  }
  revisions(id: string) {
    return this.db.revisions(this.item(id, "story").id)
  }
  compare(id: string, version: number) {
    return this.db.compare(this.item(id, "story").id, version)
  }
  restore(id: string, base: number, version: number) {
    const current = this.item(id, "story")
    if (current.updated !== base) throw Error("The manuscript changed. Reopen history before restoring.")
    if (version === base) throw Error("Already on this version.")
    const { after } = this.db.compare(id, version)
    // Deleted profiles cannot be resurrected by rolling back a manuscript.
    after.cast = after.cast.filter((id) => this.db.get(id)?.kind === "character")
    return this.db.put(after, "restore", String(version))
  }
  apply(id: string, base: number, threadId: string, reply: number) {
    const story = this.item(id, "story")
    const thread = this.read(threadId)
    const last = thread.messages.at(-1)
    if (thread.story !== story.id || thread.updated !== reply || story.updated !== base || !last?.writing)
      throw Error("The manuscript or suggestion changed. Request a fresh edit.")
    const text = proposedText(story, last)
    return this.db.put({ ...story, text }, last.writing.mode, thread.messages.at(-2)?.text)
  }
  addProject(input: string) {
    const p = project(input)
    const existing = this.db.all().find((i) => i.kind === "project" && i.path === p.path)
    return existing || this.db.put(p)
  }
  remove(id: string) {
    if (this.active.has(id)) throw Error("Stop the reply before deleting.")
    const target = this.db.get(id)
    if (target && target.kind !== "thread") {
      for (const r of this.db.all()) {
        if (r.kind === "thread" && [r.project, r.story, r.character].includes(id) && this.active.has(r.id))
          throw Error("Stop active replies first.")
      }
      for (const r of this.db.all()) {
        if (r.kind === "thread" && [r.project, r.story, r.character].includes(id)) {
          if (r.project === id) {
            this.commands.remove(r.id)
            this.db.remove(r.id)
          } else
            this.db.put({
              ...r,
              story: r.story === id ? undefined : r.story,
              character: r.character === id ? undefined : r.character,
            })
        }
        if (r.kind === "story" && r.cast.includes(id))
          this.db.put({ ...r, cast: r.cast.filter((c) => c !== id) })
      }
    }
    this.commands.remove(id)
    this.db.remove(id)
  }
  // Permission prompts live only for the running operation. Never serialize tool inputs to SQLite.
  private withApproval(t: Thread) {
    const approval = this.pending.get(t.id)?.request
    return approval ? { ...t, approval } : t
  }
  items(app: Surface) {
    return this.db
      .forApp(app)
      .map((item) => (item.kind === "thread" ? this.withApproval(this.live.get(item.id) ?? item) : item))
  }
  read(id: string) {
    return this.withApproval(this.live.get(id) ?? this.item(id, "thread"))
  }
  poll({
    id,
    turn,
    offset,
    thinkingOffset = 0,
    updated,
    checkpoint,
    browser,
  }: ReplyCursor): Thread | ReplyUpdate | null {
    const t = this.live.get(id) ?? this.item(id, "thread")
    const tail = t.messages.at(-1)
    const thinkingLength = tail?.thinking?.length ?? 0
    if (
      !turn ||
      turn !== tail?.turn ||
      typeof offset !== "number" ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset > tail.text.length ||
      typeof thinkingOffset !== "number" ||
      !Number.isSafeInteger(thinkingOffset) ||
      thinkingOffset < 0 ||
      thinkingOffset > thinkingLength
    )
      return this.withApproval(t)
    const command = this.browser.claim(id, browser)
    if (!command && updated === t.updated && offset === tail.text.length && thinkingOffset === thinkingLength)
      return null
    const thinkingDelta = tail.thinking ? tail.thinking.slice(thinkingOffset) : undefined
    return {
      kind: "update",
      command,
      id,
      updated: t.updated,
      checkpoint: t.checkpoint?.count !== checkpoint ? t.checkpoint : undefined,
      meter: t.meter,
      approval: this.pending.get(id)?.request,
      line: {
        ...tail,
        text: tail.text.slice(offset),
        ...(tail.thinking !== undefined ? { thinking: thinkingDelta } : {}),
      },
    }
  }
  decide(id: string, requestId: string, allow: boolean) {
    const pending = this.pending.get(id)
    if (!pending || pending.request.id !== requestId || typeof allow !== "boolean")
      throw Error("This permission request is no longer active.")
    pending.finish(allow)
    return this.read(id)
  }
  private ask(thread: Thread, signal: AbortSignal, title: string, detail: string) {
    if (signal.aborted) return Promise.resolve(false)
    if (this.pending.has(thread.id)) throw Error("A permission request is already pending.")
    return new Promise<boolean>((resolve) => {
      const cancel = () => finish(false)
      const finish = (allow: boolean) => {
        signal.removeEventListener("abort", cancel)
        this.pending.delete(thread.id)
        if (!signal.aborted) {
          const line = thread.messages.at(-1)!
          line.permissionDenied = !allow
          const steps = [...(line.activity || []), allow ? "Permission granted" : "Permission denied"]
          const offsets = [...(line.activityOffsets || (line.activity || []).map(() => 0)), line.text.length]
          line.activity = steps.slice(-64)
          line.activityOffsets = offsets.slice(-64)
        }
        this.db.put(thread)
        resolve(allow)
      }
      this.pending.set(thread.id, { request: { id: uid(), title, detail }, finish })
      signal.addEventListener("abort", cancel, { once: true })
      this.db.put(thread)
    })
  }
  rename(id: string, title: string) {
    if (this.active.has(id)) throw Error("Wait until the reply finishes.")
    return this.db.put({ ...this.read(id), title: clean(title, 130, true).trim() })
  }
  review(id: string) {
    return changes(this.item(id, "project"))
  }
  projectStatus(id: string) {
    return { git: hasGit(checkedPath(this.item(id, "project"))) }
  }
  saveMemory(id: string, updated: number, notes: string, learned: string, pauseLearning: boolean) {
    const p = this.item(id, "project")
    if (p.updated !== updated || typeof pauseLearning !== "boolean")
      throw Error("Project notes changed. Reopen Context before saving.")
    return this.db.put({
      ...p,
      notes: clean(notes, 3000).trim(),
      learned: clean(learned, 1600).trim(),
      pauseLearning,
    })
  }
  private remember(p: Project | undefined, result: Summary) {
    if (!p || !result.learned || p.pauseLearning) return
    const current = this.item(p.id, "project")
    if (current.updated !== p.updated || current.learned === result.learned) return
    Object.assign(p, this.db.put({ ...current, learned: result.learned }))
  }
  async compact(id: string, updated: number) {
    const t = this.item(id, "thread")
    if (t.app !== "agent" || !t.project) throw Error("Choose an Agent conversation.")
    if (this.active.has(id) || started(t) || t.updated !== updated)
      throw Error("Wait for the latest reply before compacting.")
    if ((t.checkpoint?.through ?? 0) >= t.messages.length)
      throw Error("There are no new messages to compact.")
    const p = this.item(t.project, "project")
    const controller = new AbortController()
    this.active.set(id, controller)
    try {
      const result = await compactHistory(
        t,
        t.messages.length,
        await localSummary(t.choice.engine === "flint" ? t.choice.model : undefined),
        controller.signal,
        t.choice.engine === "openrouter" ? undefined : p,
      )
      controller.signal.throwIfAborted()
      if (t.choice.engine !== "openrouter") this.remember(p, result)
      t.checkpoint = result.checkpoint
      t.meter = undefined
      return { thread: this.db.put(t), project: this.item(p.id, "project") }
    } finally {
      this.active.delete(id)
    }
  }
  configureBudgets(changes: Record<string, number | null>) {
    if (
      !changes ||
      typeof changes !== "object" ||
      Array.isArray(changes) ||
      Object.keys(changes).length > 128
    )
      throw Error("Invalid model settings.")
    for (const [key, tokens] of Object.entries(changes)) {
      if (!/^(flint|openrouter)\/[^\x00-\x1f]{1,255}$/.test(key)) throw Error("Invalid model ID.")
      if (tokens !== null && (!Number.isSafeInteger(tokens) || tokens < minBudget || tokens > maxBudget))
        throw Error("Invalid context length.")
    }
    this.db.setBudgets(changes)
    return this.db.budgets()
  }
  async begin(b: Send) {
    const { app, choice, access } = b
    if (!surfaces.includes(app) || !engines.includes(choice.engine)) throw Error("Unknown request.")
    if (!isCLI(choice.engine)) {
      if (choice.engine === "flint" && !choice.model) throw Error("Load a model in Flint to continue.")
      clean(choice.model, 255, true)
      if (choice.engine === "flint" && !(await localModels()).includes(choice.model))
        throw Error("Flint’s model changed or went offline. Check the model picker and try again.")
    }
    if (app !== "agent" && (isCLI(choice.engine) || b.project)) throw Error("Use coding clients in Agent.")
    if (app !== "scenes" && (b.character || b.story || b.writing)) throw Error("Open this in Latent Scenes.")
    if (app === "scenes" && ((!b.character && !b.story && !b.thread) || (b.character && b.story))) {
      throw Error("Choose a character or a story.")
    }
    // Old windows that offered only reads must never silently acquire write access.
    if (
      b.shareProject !== undefined &&
      !(app === "agent" && choice.engine === "openrouter" && b.shareProject === true)
    )
      throw Error("Only enable project sharing for OpenRouter in Agent.")
    if (b.thinking !== undefined && !thinkingEfforts.includes(b.thinking))
      throw Error("Invalid thinking effort.")
    const tools = app === "agent" && (choice.engine !== "openrouter" || b.shareProject === true)
    if (tools ? !access || !accessModes.includes(access) : access !== undefined)
      throw Error("Choose an access mode in Latent Agent. Reload older windows first.")
    const images = new Map<string, string>()
    if (b.images !== undefined) {
      if (!Array.isArray(b.images) || b.images.length > maxImages) throw Error("Attach up to four images.")
      for (const data of b.images) {
        if (
          typeof data !== "string" ||
          data.length > imageLimit ||
          !/^data:image\/(?:png;base64,iVBORw0KGgo|jpeg;base64,\/9j\/)[A-Za-z0-9+/]+={0,2}$/.test(data)
        )
          throw Error("Invalid or oversized image. Try a smaller screenshot.")
        images.set(uid(), data)
      }
      if (images.size && choice.engine === "flint" && textOnly(choice.model))
        throw Error("This Flint model only supports text. Load a vision model or remove the images.")
    }
    if (b.files !== undefined && (!Array.isArray(b.files) || b.files.length > maxFiles))
      throw Error("Attach up to eight files.")
    const files = b.files?.map((file) => ({
      name: clean(file.name, 255, true).replace(/[\r\n]/g, " "),
      text: clean(file.text, textLimit, true),
    }))
    const length = files?.reduce((sum, file) => sum + file.text.length, 0) ?? 0
    if (length > textLimit) throw Error("Attach up to 120,000 characters of text.")
    const prompt =
      clean(b.prompt, 140000 - length, !images.size && !files?.length).trim() ||
      (files?.length
        ? "Review the attached files."
        : "Describe the attached image" + (images.size === 1 ? "." : "s."))
    const prev = b.thread ? this.read(b.thread) : undefined
    if (
      prev &&
      (prev.app !== app ||
        prev.project !== b.project ||
        prev.story !== b.story ||
        prev.character !== b.character)
    )
      throw Error("This conversation has different context.")
    if (prev && (started(prev) || this.active.has(prev.id))) throw Error("Already responding or compacting.")
    const p = app === "agent" ? this.item(b.project || "", "project") : undefined
    const cwd = p ? checkedPath(p) : undefined
    const character = b.character ? this.item(b.character, "character") : undefined
    const story = b.story ? this.item(b.story, "story") : undefined
    if (b.writing && !story) throw Error("Choose a manuscript.")
    const writing = story && b.writing ? validateWriting(story, b.writing) : undefined
    const cast = story?.cast.map((id) => this.item(id, "character"))
    const messages: Line[] = prev?.messages || []
    if (!prev && character?.greeting)
      messages.push({ text: character.greeting, role: "assistant", badge: character.title })
    if (b.fork != null) {
      if (!prev || !Number.isInteger(b.fork) || messages[b.fork]?.role !== "user")
        throw Error("Choose a previous message to branch from.")
      messages.splice(b.fork)
    }
    const same = prev && b.fork == null
    // Never move hidden tool context between providers or across a fork.
    const checkpointState =
      same &&
      prev.checkpoint?.engine === choice.engine &&
      !(choice.engine === "openrouter" && !tools && prev.checkpoint.toolContext)
        ? prev.checkpoint
        : undefined
    const line: Line = {
      turn: app === "agent" ? uid() : undefined,
      writing,
      role: "assistant",
      badge: character?.title || names[choice.engine],
      text: "",
      status: "running",
    }
    messages.push(
      {
        role: "user",
        text: prompt,
        files,
        ...(images.size ? { images: [...images.keys()], imageModel: modelKey(choice) } : {}),
      },
      line,
    )
    const thread: Thread = {
      id: same ? prev.id : uid(),
      updated: 0,
      title: same ? prev.title : prompt.replace(/\s+/g, " ").slice(0, 62),
      kind: "thread",
      app,
      choice,
      checkpoint: checkpointState,
      messages,
      project: p?.id,
      story: story?.id,
      character: character?.id,
    }
    const controller = new AbortController()
    this.db.startTurn(thread, images)
    // A provider/model change must never silently transfer previous screenshots.
    if (!isCLI(choice.engine) && !(choice.engine === "flint" && textOnly(choice.model))) {
      for (
        let i = messages.length - 3;
        i >= (thread.checkpoint?.through ?? 0) && images.size < maxImages;
        i--
      ) {
        const prior = messages[i]
        if (prior.imageModel !== modelKey(choice) || !prior.images) continue
        if (images.size + prior.images.length > maxImages) break
        for (const id of prior.images) {
          const data = this.db.image(id)
          if (data) images.set(id, data)
        }
      }
    }
    this.active.set(thread.id, controller)
    // Serve in-flight Agent progress from memory. Keep durable checkpoints during long turns
    // and always persist before permission decisions and at the end of a turn.
    const streaming = app === "agent"
    if (streaming) this.live.set(thread.id, thread)
    let last = 0
    let save: ReturnType<typeof setTimeout> | undefined
    const checkpoint = () => {
      if (streaming) {
        this.db.stamp(thread)
        // Flush even when the client pauses to run a long tool after emitting a single chunk.
        save ??= setTimeout(() => {
          save = undefined
          this.db.put(thread)
        }, 750)
      } else if (Date.now() - last >= 100) {
        this.db.put(thread)
        last = Date.now()
      }
    }
    void this.generate(
      {
        thread,
        images: images.size ? images : undefined,
        commands:
          tools && !isCLI(choice.engine) ? this.commands.session(thread.id, controller.signal) : undefined,
        contextLimit: workingLimit(choice, {
          budgets: this.db.budgets(),
          windows: modelWindows([choice.model]),
        }),
        browser:
          tools && !isCLI(choice.engine) && typeof b.browser === "string" && /^[a-f0-9-]{36}$/.test(b.browser)
            ? this.browser.connect(thread.id, b.browser, controller.signal, () => this.db.stamp(thread))
            : undefined,
        cwd,
        project: tools ? p : undefined,
        progress: (meter) => {
          thread.meter = meter
          checkpoint()
        },
        compacted: (result) => {
          thread.checkpoint = result.checkpoint
          this.remember(tools ? p : undefined, result)
          this.db.put(thread)
        },
        story,
        character,
        signal: controller.signal,
        access,
        thinkingEffort: b.thinking,
        approve: (title, detail) =>
          access === "full" ? Promise.resolve(true) : this.ask(thread, controller.signal, title, detail),
        text: (part) => {
          line.text += part
          checkpoint()
        },
        thinking: (part) => {
          if ((line.thinking?.length ?? 0) >= 24000) return
          line.thinking = ((line.thinking ?? "") + part).slice(0, 24000)
          checkpoint()
        },
        working: (tasks) => {
          line.working = tasks.length ? tasks : undefined
          checkpoint()
        },
        fallback: (requested, used) => {
          line.fallback = { requested, used }
          checkpoint()
        },
        activity: (msg, detail) => {
          const steps = (line.activity ??= [])
          const offsets = (line.activityOffsets ??= [])
          if (detail) {
            const id = uid()
            this.previews.set(id, {
              thread: thread.id,
              detail: { ...detail, body: detail.body.slice(0, 100000) },
            })
            if (this.previews.size > 96) this.previews.delete(this.previews.keys().next().value!)
            if (detail.kind === "command" && steps.at(-1) === "Running command") {
              steps.pop()
              offsets.pop()
            }
            steps.push({ id, label: msg, kind: detail.kind, processId: detail.processId })
          } else steps.push(msg)
          offsets.push(line.text.length)
          line.activity = steps.slice(-64)
          line.activityOffsets = offsets.slice(-64)
          checkpoint()
        },
      },
      cast,
    )
      .then(() => {
        if (!line.text.trim() && !line.permissionDenied)
          throw Error("No text returned. Try a different model or shorten the prompt.")
        line.status = "done"
      })
      .catch((e) => {
        line.status = "error"
        line.error = String(e.message || "Generation failed.").slice(0, 560)
      })
      .finally(() => {
        if (thread.meter?.compacting) thread.meter = undefined
        if (controller.signal.aborted) {
          line.status = "stopped"
          line.error = "Stopped"
        }
        if (line.status === "error" || line.permissionDenied) controller.abort()
        this.pending.get(thread.id)?.finish(false)
        clearTimeout(save)
        this.live.delete(thread.id)
        this.active.delete(thread.id)
        this.db.put(thread)
      })
    // The provider may finish between begin() and HTTP serialization. Keep
    // the response at its running checkpoint until the final save is polled.
    return this.withApproval({ ...thread, messages: [...messages.slice(0, -1), { ...line }] })
  }
}

export async function providerStatus() {
  return services(!!(await Bun.secrets.get(keySlot).catch(() => null)))
}
export async function setKey(value: string) {
  if (value) await Bun.secrets.set({ ...keySlot, value: clean(value.trim(), 500, true) })
  else await Bun.secrets.delete(keySlot)
  return providerStatus()
}
