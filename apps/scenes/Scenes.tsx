import { useRef, useState, useEffect, useMemo } from "react"
import { Button, Dropdown, Modal, Tooltip } from "@heroui/react"
import {
  ArrowLeft,
  ChevronDown,
  PenLine,
  Plus,
  UserPlus,
  Users,
  FileText,
  NotebookPen,
  ArrowUp,
  Square,
  Trash2,
  Undo2,
  Check,
  History,
  Sparkles,
  X,
  Download,
} from "lucide-react"
import { Portrait } from "./Portrait"
import { Segment } from "@heroui-pro/react/segment"
import { ChatLoader } from "@heroui-pro/react/chat-loader"
import { proposedText } from "../../packages/protocol/manuscript"
import { DiffView, Highlights, StoryHistory } from "./Changes"
import { api, Dialog, Field, IconButton, native, type Editor } from "../../packages/ui/shared"
import { blank, inspirations } from "./CharacterEditor"
import { Bubble, Models, type ConversationProps } from "../../packages/ui/Conversation"
import { words, type Story, type Character, type Thread } from "../../packages/protocol"
type Props = Editor & {
  characters: Character[]
  stories: Story[]
  open: (story?: Story) => void
  edit: (c: Character) => void
  talk: (c: Character) => void
}
export function NewStory({
  save,
  notify,
  open,
  close,
}: Pick<Props, "save" | "notify" | "open"> & { close: () => void }) {
  const [title, name] = useState("")
  return (
    <Dialog title="New story" close={close}>
      <form
        className="formBody"
        onSubmit={async (e) => {
          e.preventDefault()
          try {
            open(await save({ kind: "story", id: "", updated: 0, title, text: "", notes: "", cast: [] }))
          } catch (error) {
            notify(String(error))
          }
        }}
      >
        <Modal.Body>
          <Field title="Title" value={title} auto required limit={130} hint="Untitled story" set={name} />
        </Modal.Body>
        <Modal.Footer>
          <Button variant="ghost" type="button" onPress={close}>
            Cancel
          </Button>
          <Button type="submit" isDisabled={!title.trim()}>
            Create story
          </Button>
        </Modal.Footer>
      </form>
    </Dialog>
  )
}

export function SceneHeading({
  current,
  characters,
  talk,
  edit,
}: Pick<Props, "characters" | "talk" | "edit"> & { current: Character }) {
  return (
    <h1 className="startHeading">
      <span>New scene with</span>
      <Dropdown>
        <Button variant="ghost" className="scenePerson" aria-label={"Switch character, " + current.title}>
          <span className="ellipsis">{current.title}</span>
          <ChevronDown size={17} aria-hidden />
        </Button>
        <Dropdown.Popover placement="bottom start" className="startMenu">
          <Dropdown.Menu aria-label="Characters">
            <Dropdown.Section aria-label="Your characters">
              {characters.map((c) => (
                <Dropdown.Item id={c.id} key={c.id} textValue={c.title} onAction={() => talk(c)}>
                  <Portrait character={c} />
                  <span className="grow ellipsis">{c.title}</span>
                  {c.id === current.id && <Check size={15} aria-label="Current character" />}
                </Dropdown.Item>
              ))}
            </Dropdown.Section>
            <Dropdown.Section aria-label="Create">
              <Dropdown.Item id="new" textValue="New character" onAction={() => edit(blank)}>
                <UserPlus size={16} /> New character
              </Dropdown.Item>
            </Dropdown.Section>
          </Dropdown.Menu>
        </Dropdown.Popover>
      </Dropdown>
    </h1>
  )
}

export function Scenes({
  stories,
  characters,
  edit,
  talk,
  open,
  create,
  threads,
  visit,
}: Props & {
  create: () => void
  threads: Thread[]
  visit: (t: Thread) => void
}) {
  // Roleplays arrive newest first. Starting a scene and resuming it are separate actions.
  const latest = new Map<string, Thread>()
  for (const t of threads) {
    if (t.character && !latest.has(t.character)) latest.set(t.character, t)
  }
  return (
    <div className="scroll">
      <div className="gallery">
        <div className="sectionHeading">
          <h1>Characters</h1>
          <Button variant="secondary" size="sm" onPress={() => edit(blank)}>
            <UserPlus />
            New character
          </Button>
        </div>
        {characters.length === 0 && (
          <p className="intro">Choose a character to customize, or create your own.</p>
        )}
        <div className="characters">
          {(characters.length ? characters : inspirations).map((c) => {
            const last = latest.get(c.id)
            return (
              <article key={c.id || c.title}>
                <button
                  className="personCard"
                  onClick={() => (c.id ? talk(c) : edit(c))}
                  aria-label={(c.id ? "Chat with " : "Customize ") + c.title}
                  title={c.id ? "Start a new scene with " + c.title : "Customize " + c.title}
                >
                  <Portrait character={c} />
                  <span className="grow">
                    <strong className="ellipsis">{c.title}</strong>
                    <small className="ellipsis">{c.bio || c.greeting || "Start a new scene"}</small>
                  </span>
                </button>
                {last && (
                  <Tooltip delay={400}>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="resumeScene"
                      aria-label={"Resume " + last.title}
                      onPress={() => visit(last)}
                    >
                      <History size={14} /> Resume
                    </Button>
                    <Tooltip.Content>{last.title}</Tooltip.Content>
                  </Tooltip>
                )}
                {c.id && (
                  <IconButton label={"Edit " + c.title} onPress={() => edit(c)}>
                    <PenLine />
                  </IconButton>
                )}
              </article>
            )
          })}
        </div>
        <div className="sectionHeading">
          <h1>Stories</h1>
          <Button variant="secondary" size="sm" onPress={create}>
            <Plus />
            New story
          </Button>
        </div>
        {stories.length ? (
          stories.map((s) => (
            <button className="storyRow" key={s.id} onClick={() => open(s)}>
              <span className="storyIcon">
                <FileText size={18} />
              </span>
              <span className="grow">
                <b className="ellipsis">{s.title}</b>
                <small className="ellipsis">{s.text.slice(0, 130) || "Empty draft"}</small>
              </span>
              <span className="meta">{words(s.text).toLocaleString()} words</span>
            </button>
          ))
        ) : (
          <button className="firstStory" onClick={create}>
            <NotebookPen size={21} />
            Start your first story
          </button>
        )}
      </div>
    </div>
  )
}
export function Manuscript({
  story,
  characters,
  save,
  remove,
  open,
  chat,
  record,
}: Props & { story: Story; chat: ConversationProps; record: (v: Story) => void }) {
  const cache = "story." + story.id
  const [doc, setDoc] = useState<Story>(() => {
    const cached = localStorage.getItem(cache)
    if (cached) {
      const value = JSON.parse(cached)
      if (value.updated === story.updated) return value
    }
    return story
  })
  const [status, label] = useState(doc === story ? "Saved" : "Saving…")
  const [notes, show] = useState(false),
    [brief, write] = useState("")
  const [history, showHistory] = useState(false)
  const [locked, lock] = useState(false)
  const [mode, setMode] = useState<"edit" | "continue">("edit")
  const [selection, select] = useState<[number, number] | null>(null)
  const [flash, highlight] = useState<{ before: string; jump: boolean }>()
  const [undo, store] = useState<number>()
  const text = useRef<HTMLTextAreaElement>(null)
  const current = useRef(doc),
    committed = useRef(story)
  const flight = useRef<Promise<void> | null>(null)
  const [dismissed, dismiss] = useState(() => localStorage.getItem("dismiss." + story.id))
  const [requestBase, track] = useState<number>()
  const [legacy, showLegacy] = useState(false)
  const last = chat.thread?.messages.at(-1)
  const action = last?.writing
  const busy = last?.status === "running"
  const token = String(chat.thread?.updated)
  const dirty = doc !== committed.current
  const operation = selection ? "selection" : !doc.text.trim() ? "write" : mode
  const result = useMemo(() => {
    if (!last || busy || token === dismissed || !action) return
    if (dirty || action.base !== doc.updated) {
      if (requestBase === action.base)
        return { error: "The manuscript changed. Retry the edit on this version." }
      return
    }
    if (last.status !== "done") return { error: last.error || "Generation stopped." }
    try {
      return { after: { ...doc, text: proposedText(doc, last) } }
    } catch (e) {
      return { error: (e as Error).message }
    }
  }, [last, busy, token, dismissed, doc, dirty, action, requestBase])
  const preview = result?.after
  const hint = chat.thread?.messages.at(-2)?.text
  const previousAppend =
    last && !action && last.status === "done" && last.text && doc.text.endsWith("\n\n" + last.text)
      ? doc.text.slice(0, -last.text.length - 2)
      : undefined
  function clearSuggestion() {
    dismiss(token)
    localStorage.setItem("dismiss." + story.id, token)
    track(undefined)
  }
  function change(patch: Partial<Story>) {
    const next = { ...current.current, ...patch }
    current.current = next
    setDoc(next)
    label("Saving…")
    store(undefined)
    if (patch.text !== undefined) {
      select(null)
      highlight(undefined)
    }
    localStorage.setItem(cache, JSON.stringify(next))
  }
  async function persist() {
    while (committed.current !== current.current) {
      const snapshot = current.current
      const before = committed.current
      const saved: Story = await save({ ...snapshot, title: snapshot.title.trim() || "Untitled story" })
      committed.current = saved
      if (snapshot === current.current) {
        current.current = saved
        setDoc(saved)
        label("Saved")
        if (before.text !== saved.text) highlight({ before: before.text, jump: false })
        localStorage.removeItem(cache)
      } else {
        current.current = { ...current.current, updated: saved.updated }
        setDoc(current.current)
        localStorage.setItem(cache, JSON.stringify(current.current))
      }
    }
  }
  function flush(): Promise<void> {
    if (!flight.current)
      flight.current = persist()
        .catch((e) => {
          label("Save failed")
          throw e
        })
        .finally(() => {
          flight.current = null
        })
    return flight.current
  }
  useEffect(() => {
    if (!dirty) return
    const timer = setTimeout(() => void flush().catch((e) => chat.notify(e.message)), 450)
    return () => clearTimeout(timer)
  }, [doc, dirty])
  useEffect(
    () => () => {
      void flush().catch((e) => chat.notify(e.message))
    },
    [],
  )
  useEffect(() => {
    if (!flash) return
    const timer = setTimeout(() => highlight(undefined), 4200)
    return () => clearTimeout(timer)
  }, [flash])
  useEffect(() => {
    if (
      story.updated > committed.current.updated &&
      !flight.current &&
      committed.current === current.current &&
      !locked
    ) {
      committed.current = current.current = story
      setDoc(story)
      select(null)
      store(undefined)
      highlight(undefined)
    }
  }, [story, locked])
  function accept(saved: Story) {
    const before = committed.current
    clearSuggestion()
    current.current = committed.current = saved
    setDoc(saved)
    record(saved)
    label("Saved")
    select(null)
    setMode("edit")
    showHistory(false)
    showLegacy(false)
    localStorage.removeItem(cache)
    store(before.updated)
    highlight({ before: before.text, jump: true })
  }
  async function run(fn: () => Promise<void>) {
    if (locked) return
    lock(true)
    try {
      await flush()
      await fn()
    } catch (e) {
      chat.notify((e as Error).message)
    } finally {
      lock(false)
    }
  }
  function send() {
    if (busy || locked || preview) return
    const prompt =
      brief.trim() ||
      (operation === "selection"
        ? "Revise the selected passage."
        : operation === "continue"
          ? "Continue the story."
          : "")
    if (!prompt) return
    void run(async () => {
      const base = committed.current.updated
      track(base)
      await chat.send(prompt, undefined, {
        base,
        mode: operation,
        start: selection?.[0],
        end: selection?.[1],
      })
      write("")
    })
  }
  async function restore(version: number) {
    const saved = await api<Story>("restore", { id: doc.id, base: doc.updated, version })
    accept(saved)
  }
  function apply() {
    if (!preview || !chat.thread) return
    const thread = chat.thread
    void run(async () =>
      accept(
        await api<Story>("apply", {
          id: doc.id,
          base: doc.updated,
          thread: thread.id,
          reply: thread.updated,
        }),
      ),
    )
  }
  function download() {
    if (native) {
      native.postMessage({ action: "export", name: doc.title, text: "# " + doc.title + "\n\n" + doc.text })
      return
    }
    const a = document.createElement("a")
    a.download = (doc.title || "Story") + ".md"
    a.href = URL.createObjectURL(new Blob(["# " + doc.title + "\n\n" + doc.text], { type: "text/markdown" }))
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 5000)
  }
  useEffect(() => {
    const field = text.current
    if (!field) return
    const selectionChanged = () => {
      if (document.activeElement === field) capture(field)
    }
    field.addEventListener("select", selectionChanged)
    return () => field.removeEventListener("select", selectionChanged)
  }, [history, !!preview])
  function capture(field: HTMLTextAreaElement) {
    const a = field.selectionStart,
      b = field.selectionEnd
    select(b > a && field.value.slice(a, b).trim() ? [a, b] : null)
  }
  if (history)
    return (
      <StoryHistory doc={doc} characters={characters} close={() => showHistory(false)} restore={restore} />
    )
  return (
    <div className="book">
      <div className="bar bookbar">
        <IconButton label="Back to Scenes" disabled={locked} onPress={() => void run(async () => open())}>
          <ArrowLeft />
        </IconButton>
        <span className="meta">
          {words(doc.text).toLocaleString()} words · {status}
        </span>
        <span className="space" />
        {undo !== undefined && !busy && !preview && (
          <IconButton label="Undo change" disabled={locked} onPress={() => void run(() => restore(undo))}>
            <Undo2 />
          </IconButton>
        )}
        <Button
          size="sm"
          variant="ghost"
          aria-label="Version history"
          isDisabled={locked}
          onPress={() => void run(async () => showHistory(true))}
        >
          <History />
          <span>History</span>
        </Button>
        <Button
          variant="ghost"
          size="sm"
          aria-label="Cast & notes"
          isDisabled={!!preview || locked}
          onPress={() => show(true)}
        >
          <Users />
          <span>Cast & notes</span>
        </Button>
        <IconButton label="Export Markdown" onPress={download}>
          <Download />
        </IconButton>
        <IconButton label="Delete story" disabled={busy || locked} onPress={() => remove(doc)}>
          <Trash2 />
        </IconButton>
      </div>
      {preview ? (
        <div className="proposal contentWidth">
          <div className="proposalTitle">
            <Sparkles size={16} />
            <strong>
              {action?.mode === "continue"
                ? "Proposed continuation"
                : action?.mode === "write"
                  ? "Proposed draft"
                  : "Proposed changes"}
            </strong>
            <span className="ellipsis" title={hint}>
              {hint}
            </span>
          </div>
          <DiffView before={doc} after={preview} characters={characters} />
          <div className="bar commitBar">
            <Button
              variant="ghost"
              isDisabled={locked}
              onPress={() => {
                clearSuggestion()
                write(hint || "")
              }}
            >
              Discard
            </Button>
            <span className="space" />
            <Button isDisabled={locked} onPress={apply}>
              <Check size={16} />
              {action?.mode === "continue"
                ? "Append"
                : action?.mode === "write"
                  ? "Insert draft"
                  : "Apply changes"}
            </Button>
          </div>
        </div>
      ) : (
        <div className="page contentWidth">
          <input
            aria-label="Story title"
            className="bookTitle"
            maxLength={130}
            value={doc.title}
            readOnly={locked}
            onChange={(e) => change({ title: e.target.value })}
            placeholder="Untitled story"
          />
          <div className="paperStack">
            {flash && (
              <Highlights before={flash.before} after={doc.text} scrollToEdit={flash.jump} editor={text} />
            )}
            <textarea
              autoFocus
              ref={text}
              aria-label="Manuscript"
              className="paper"
              maxLength={800000}
              placeholder="Start writing here…"
              value={doc.text}
              readOnly={locked}
              onSelect={(e) => capture(e.currentTarget)}
              onBlur={(e) => capture(e.currentTarget)}
              onChange={(e) => change({ text: e.target.value })}
            />
          </div>
          {result?.error && (
            <div className="bar editWarning">
              <p role="alert" className="grow">
                {result.error}
              </p>
              <Button
                size="sm"
                variant="secondary"
                onPress={() => {
                  write(hint || "")
                  clearSuggestion()
                }}
              >
                Edit request
              </Button>
              <IconButton label="Dismiss" onPress={clearSuggestion}>
                <X />
              </IconButton>
            </div>
          )}
          {last && !action && last.text && !busy && dismissed !== token && (
            <div className="bar previousReply">
              <Button size="sm" variant="ghost" onPress={() => showLegacy(true)}>
                Previous suggestion
              </Button>
              <span className="space" />
              <IconButton label="Hide previous suggestion" onPress={clearSuggestion}>
                <X />
              </IconButton>
            </div>
          )}
          {busy && (
            <div role="status" className="bar writingProgress">
              <ChatLoader.Dots />
              {action?.mode === "edit" || action?.mode === "selection" ? "Preparing changes…" : "Writing…"}
            </div>
          )}
          <div className="storyAsk">
            <input
              placeholder={
                operation === "selection"
                  ? "How should this selection change?"
                  : operation === "edit"
                    ? "Describe a change to the manuscript…"
                    : operation === "continue"
                      ? "What happens next?"
                      : "Describe the opening scene…"
              }
              aria-label="Story instruction"
              value={brief}
              readOnly={locked}
              onChange={(e) => write(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) send()
              }}
            />
            <div className="bar">
              {selection ? (
                <Button
                  size="sm"
                  variant="secondary"
                  className="selectionTag"
                  onPress={() => {
                    select(null)
                    if (text.current) text.current.setSelectionRange(selection[1], selection[1])
                  }}
                >
                  Selection <X size={14} />
                </Button>
              ) : doc.text.trim() ? (
                <Segment
                  size="sm"
                  aria-label="Writing mode"
                  selectedKey={mode}
                  isDisabled={busy || locked}
                  onSelectionChange={(v) => setMode(v === "edit" ? "edit" : "continue")}
                >
                  <Segment.Item id="edit">Edit</Segment.Item>
                  <Segment.Item id="continue">Continue</Segment.Item>
                </Segment>
              ) : null}
              <Models {...chat} />
              <span className="space" />
              <Button
                size="sm"
                isIconOnly
                isDisabled={
                  locked || (!busy && !brief.trim() && (operation === "edit" || operation === "write"))
                }
                aria-label={busy ? "Stop generating" : "Write"}
                onPress={() => (busy ? chat.stop() : send())}
              >
                {busy ? <Square size={14} /> : <ArrowUp size={18} />}
              </Button>
            </div>
          </div>
        </div>
      )}
      {legacy && last && (
        <Dialog title="Previous suggestion" close={() => showLegacy(false)} wide>
          <Modal.Body>
            <Bubble line={last} notify={chat.notify} />
            {previousAppend !== undefined && (
              <p className="sub">
                This suggestion matches the end of your manuscript. You can remove that exact ending and keep
                the current version in history.
              </p>
            )}
          </Modal.Body>
          <Modal.Footer>
            {previousAppend !== undefined && (
              <Button
                variant="secondary"
                isDisabled={locked}
                onPress={() => void run(async () => accept(await save({ ...doc, text: previousAppend })))}
              >
                Undo last append
              </Button>
            )}
            <Button onPress={() => showLegacy(false)}>Close</Button>
          </Modal.Footer>
        </Dialog>
      )}

      {notes && (
        <Dialog title="Cast & continuity" close={() => show(false)}>
          <Modal.Body>
            {characters.map((c) => (
              <label key={c.id} className="row">
                <input
                  type="checkbox"
                  checked={doc.cast.includes(c.id)}
                  onChange={(e) =>
                    change({
                      cast: e.target.checked ? [...doc.cast, c.id] : doc.cast.filter((i) => i !== c.id),
                    })
                  }
                />
                {c.title}
              </label>
            ))}
            <Field
              title="Notes"
              rows={7}
              limit={30000}
              value={doc.notes}
              set={(notes) => change({ notes })}
              hint="Facts, tone, timeline, and details to preserve…"
            />
            <p className="sub">
              These notes, the selected profiles, and your draft go to the chosen model with each writing
              request.
            </p>
          </Modal.Body>
          <Modal.Footer>
            <Button onPress={() => show(false)}>Done</Button>
          </Modal.Footer>
        </Dialog>
      )}
    </div>
  )
}
