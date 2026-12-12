import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button } from "@heroui/react"
import { Segment } from "@heroui-pro/react/segment"
import {
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  RotateCcw,
  History,
  PenLine,
  Sparkles,
  FileText,
} from "lucide-react"
import { differences, type Part } from "./differences"
import { api, IconButton } from "../../packages/ui/shared"
import { words, type Story, type Character } from "../../packages/protocol"
import type { Revision, RevisionKind, Comparison } from "../../packages/protocol/manuscript"

function diffParts(parts: Part[]) {
  return parts.map((p, i) =>
    p.removed ? <del key={i}>{p.value}</del> : p.added ? <ins key={i}>{p.value}</ins> : p.value,
  )
}
export function DiffView({
  before,
  after,
  characters,
  plain = false,
}: {
  before: Story | null
  after: Story
  characters: Character[]
  plain?: boolean
}) {
  const parts = useMemo(() => differences(before?.text ?? after.text, after.text), [before, after])
  const title = useMemo(() => differences(before?.title ?? after.title, after.title), [before, after])
  const notes = useMemo(() => differences(before?.notes ?? after.notes, after.notes), [before, after])
  const cast = (doc: Story) =>
    doc.cast.map((c) => characters.find((p) => p.id === c)?.title || "Removed character").join(", ")
  const castChanged = before && before.cast.join(",") !== after.cast.join(",")
  const plus = parts.reduce((n, p) => n + (p.added ? words(p.value) : 0), 0)
  const minus = parts.reduce((n, p) => n + (p.removed ? words(p.value) : 0), 0)
  const view = useRef<HTMLDivElement>(null)
  const [position, move] = useState(0)
  const [count, setCount] = useState(0)
  function jump(i: number) {
    const root = view.current
    if (!root) return
    const nodes = Array.from(root.querySelectorAll<HTMLElement>("ins,del")).filter(
      (el) => el.previousSibling?.nodeName !== "DEL",
    )
    setCount(nodes.length)
    if (!nodes.length) {
      root.scrollTop = 0
      return
    }
    const n = (i + nodes.length) % nodes.length
    move(n)
    root.querySelector("[data-target]")?.removeAttribute("data-target")
    if (nodes.length > 1) nodes[n].setAttribute("data-target", "")
    const bounds = root.getBoundingClientRect()
    root.scrollTop += nodes[n].getBoundingClientRect().top - bounds.top - bounds.height * 0.32
  }
  useLayoutEffect(() => jump(0), [before, after, plain])
  return (
    <div className="comparison">
      {!plain && before && (
        <div className="diffSummary bar">
          <span className="plusCount">+{plus}</span>
          <span className="minusCount">−{minus}</span>
          <span>words</span>
          <span className="space" />
          {count > 1 && (
            <>
              <span>
                {position + 1} of {count}
              </span>
              <IconButton label="Previous change" onPress={() => jump(position - 1)}>
                <ChevronUp />
              </IconButton>
              <IconButton label="Next change" onPress={() => jump(position + 1)}>
                <ChevronDown />
              </IconButton>
            </>
          )}
        </div>
      )}
      <div
        className="diffPage"
        ref={view}
        tabIndex={0}
        aria-label={plain ? "Saved manuscript" : "Manuscript changes"}
      >
        <h2>{plain ? after.title : diffParts(title)}</h2>
        {((plain && after.notes) || (!plain && before && before.notes !== after.notes)) && (
          <div className="diffMeta">
            <b>Continuity notes</b>
            {plain ? after.notes : diffParts(notes)}
          </div>
        )}
        {((plain && after.cast.length > 0) || (!plain && castChanged)) && (
          <div className="diffMeta">
            <b>Cast</b>
            {plain || !before ? cast(after) : diffParts(differences(cast(before), cast(after)))}
          </div>
        )}
        <div className="diffText">{plain ? after.text : diffParts(parts)}</div>
        {!after.text && (plain || !before?.text) && <p className="sub">Empty manuscript</p>}
      </div>
    </div>
  )
}

// The transparent, non-interactive layer tracks the textarea's typography
// and scroll position. The textarea keeps the caret and editing behavior.
export function Highlights({
  before,
  after,
  scrollToEdit,
  editor,
}: {
  before: string
  after: string
  scrollToEdit: boolean
  editor: React.RefObject<HTMLTextAreaElement | null>
}) {
  const root = useRef<HTMLDivElement>(null)
  const parts = useMemo(() => differences(before, after), [before, after])
  useLayoutEffect(() => {
    const mirror = root.current,
      field = editor.current
    if (!mirror || !field) return
    const sync = () => {
      mirror.scrollTop = field.scrollTop
    }
    const resize = () => {
      mirror.style.width = field.clientWidth + "px"
      sync()
    }
    resize()
    const target = mirror.querySelector<HTMLElement>("mark")
    if (scrollToEdit && target) {
      const offset = target.getBoundingClientRect().top - mirror.getBoundingClientRect().top
      if (offset < 0 || offset > field.clientHeight - 35) field.scrollTop += offset - field.clientHeight * 0.4
      sync()
    }
    const observer = new ResizeObserver(resize)
    observer.observe(field)
    field.addEventListener("scroll", sync)
    return () => {
      observer.disconnect()
      field.removeEventListener("scroll", sync)
    }
  }, [parts, scrollToEdit, editor])
  return (
    <div className="paper highlightLayer" ref={root} aria-hidden="true">
      {parts.map((p, i) =>
        p.added ? (
          <mark key={i}>{p.value}</mark>
        ) : p.removed ? (
          parts[i + 1]?.added ? null : (
            <mark className="deletion" key={i} />
          )
        ) : (
          p.value
        ),
      )}
      {"\u200b"}
    </div>
  )
}

const labels: Record<RevisionKind, string> = {
  baseline: "Original manuscript",
  created: "Story created",
  manual: "Manual edit",
  restore: "Restored version",
  edit: "Manuscript edit",
  selection: "Selection revised",
  continue: "Continuation",
  write: "First draft",
}
const stamp = (version: number) =>
  new Date(version).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  })
export function StoryHistory({
  doc,
  characters,
  close,
  restore,
}: {
  doc: Story
  characters: Character[]
  close: () => void
  restore: (v: number) => Promise<void>
}) {
  const [entries, set] = useState<Revision[]>([])
  const [selected, select] = useState(doc.updated)
  const [pair, compare] = useState<Comparison>()
  const [plain, show] = useState(false),
    [error, fail] = useState(""),
    [busy, lock] = useState(false)
  useEffect(() => {
    let active = true
    api<Revision[]>("revisions", { id: doc.id })
      .then((list) => {
        if (active) set(list)
      })
      .catch((e) => active && fail(e.message))
    return () => {
      active = false
    }
  }, [doc.id])
  useEffect(() => {
    let active = true
    fail("")
    compare(undefined)
    api<Comparison>("compare", { id: doc.id, version: selected })
      .then((v) => {
        if (active) compare(v)
      })
      .catch((e) => active && fail(e.message))
    return () => {
      active = false
    }
  }, [selected, doc.id])
  const selectedIndex = entries.findIndex((e) => e.version === selected)
  async function recover() {
    try {
      lock(true)
      await restore(selected)
    } catch (e) {
      fail((e as Error).message)
      lock(false)
    }
  }
  return (
    <section className="historyPage" aria-label="Version history">
      <div className="bookbar bar">
        <IconButton label="Back to manuscript" onPress={close} disabled={busy}>
          <ArrowLeft />
        </IconButton>
        <b>Version history</b>
        <span className="space" />
        {selected !== doc.updated && (
          <Button size="sm" isDisabled={busy || pair?.after.updated !== selected} onPress={recover}>
            <RotateCcw />
            Restore version
          </Button>
        )}
      </div>
      <div className="versionLayout">
        <nav className="versionList" aria-label="Saved versions">
          {entries.map((r, i) => {
            const Icon =
              r.kind === "manual"
                ? PenLine
                : r.kind === "restore"
                  ? History
                  : r.kind === "created" || r.kind === "baseline"
                    ? FileText
                    : Sparkles
            const subtitle = r.kind === "restore" ? "From " + stamp(Number(r.detail)) : r.detail
            return (
              <button
                key={r.version}
                disabled={busy}
                aria-current={r.version === selected ? "true" : undefined}
                onClick={() => select(r.version)}
              >
                <span className="bar">
                  <Icon size={14} />
                  <b>{labels[r.kind]}</b>
                  {i === 0 && <span className="currentDot" title="Current version" />}
                </span>
                {subtitle && <span className="versionHint">{subtitle}</span>}
                <small>
                  {stamp(r.version)} · {r.words.toLocaleString()} words
                </small>
              </button>
            )
          })}
        </nav>
        <div className="versionBody">
          <select
            className="versionMenu"
            aria-label="Choose version"
            disabled={busy}
            value={selected}
            onChange={(e) => select(Number(e.target.value))}
          >
            {entries.map((r, i) => (
              <option key={r.version} value={r.version}>
                {i === 0 ? "Current · " : ""}
                {labels[r.kind]} · {stamp(r.version)}
              </option>
            ))}
          </select>
          <div className="versionTop bar">
            <span className="meta">
              {selectedIndex < 0
                ? ""
                : selectedIndex === 0
                  ? "Current"
                  : "Version " + (entries.length - selectedIndex)}
              {pair?.before && !plain ? " · vs. previous" : ""}
            </span>
            <span className="space" />
            {pair?.before && (
              <Segment
                size="sm"
                aria-label="Comparison"
                selectedKey={plain ? "version" : "changes"}
                onSelectionChange={(id) => show(id === "version")}
              >
                <Segment.Item id="changes">Changes</Segment.Item>
                <Segment.Item id="version">Version</Segment.Item>
              </Segment>
            )}
          </div>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          {pair && <DiffView {...pair} characters={characters} plain={plain || !pair.before} />}
          {selected !== doc.updated && (
            <p className="restoreHint">Restoring saves a new version. All later edits stay in history.</p>
          )}
        </div>
      </div>
    </section>
  )
}
