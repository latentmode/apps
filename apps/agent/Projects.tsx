import { useState, useEffect, useId, memo } from "react"
import { Button, Dropdown, Modal } from "@heroui/react"
import { Check, ChevronDown, ChevronRight, FolderOpen, Settings2, RefreshCw, X } from "lucide-react"
import { api, Dialog, IconButton, native } from "../../packages/ui/shared"
import type { Project } from "../../packages/protocol"

export function useProjectGit(id?: string) {
  const [repository, setRepository] = useState("")
  useEffect(() => {
    if (!id) return
    let live = true
    const check = () => {
      api<{ git: boolean }>("project-status", { id })
        .then(({ git }) => live && setRepository(git ? id : ""))
        .catch(() => live && setRepository(""))
    }
    check()
    window.addEventListener("focus", check)
    return () => {
      live = false
      window.removeEventListener("focus", check)
    }
  }, [id])
  return !!id && id === repository
}

export function ProjectMenu({
  current,
  projects,
  pick,
  openFolder,
  manage,
}: {
  current: Project
  projects: Project[]
  pick: (project: Project) => void
  openFolder: () => void
  manage: (project: Project) => void
}) {
  return (
    <Dropdown>
      <Button variant="ghost" className="taskProject" aria-label={"Switch project, " + current.title}>
        <span className="ellipsis" title={current.path}>
          {current.title}
        </span>
        <ChevronDown size={17} aria-hidden />
      </Button>
      <Dropdown.Popover placement="bottom start" className="startMenu projectMenu">
        <Dropdown.Menu aria-label="Projects">
          <Dropdown.Section aria-label="Project folders">
            {projects.map((p) => (
              <Dropdown.Item
                key={p.id}
                id={p.id}
                textValue={p.title}
                onAction={() => {
                  if (p.id !== current.id) pick(p)
                }}
              >
                <span className="projectOption grow" title={p.path}>
                  <span className="ellipsis">{p.title}</span>
                  <small className="ellipsis" dir="rtl">
                    <bdi>{p.path}</bdi>
                  </small>
                </span>
                {p.id === current.id && <Check size={15} aria-label="Current project" />}
              </Dropdown.Item>
            ))}
          </Dropdown.Section>
          <Dropdown.Section aria-label="Folder actions">
            <Dropdown.Item id="open" textValue="Open folder" onAction={openFolder}>
              <FolderOpen size={15} aria-hidden /> Open folder <kbd aria-hidden>⌘ O</kbd>
            </Dropdown.Item>
            <Dropdown.Item id="manage" textValue="Manage project" onAction={() => manage(current)}>
              <Settings2 size={15} aria-hidden /> Manage project
            </Dropdown.Item>
          </Dropdown.Section>
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  )
}

export function ProjectDialog({ close, done }: { close: () => void; done: (p: Project) => void }) {
  const id = useId()
  const [input, set] = useState(""),
    [error, fail] = useState(""),
    [busy, lock] = useState(false)
  function change(value: string) {
    set(value)
    fail("")
  }
  useEffect(() => {
    if (!native) return
    window.latentFolder = change
    return () => {
      delete window.latentFolder
    }
  }, [])
  return (
    <Dialog title="Open folder" close={close}>
      <form
        className="formBody projectForm"
        onSubmit={async (e) => {
          e.preventDefault()
          if (busy || !input.trim()) return
          lock(true)
          try {
            done(await api<Project>("project", { input }))
          } catch (e) {
            fail((e as Error).message)
          } finally {
            lock(false)
          }
        }}
      >
        <Modal.Body>
          <div className="fieldLabel">
            <label htmlFor={id}>Folder path</label>
            <div className="projectInput">
              <input
                id={id}
                autoFocus
                required
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                readOnly={busy}
                aria-invalid={!!error}
                aria-describedby={error ? id + "-error " + id + "-hint" : id + "-hint"}
                value={input}
                onChange={(e) => change(e.currentTarget.value)}
                placeholder="~/Work/my-project"
              />
              {native && (
                <Button
                  size="sm"
                  variant="secondary"
                  type="button"
                  aria-label="Browse for a folder"
                  isDisabled={busy}
                  onPress={() => native?.postMessage({ action: "folder" })}
                >
                  <FolderOpen aria-hidden />
                  <span>Browse…</span>
                </Button>
              )}
            </div>
          </div>
          {error && (
            <p id={id + "-error"} role="alert" className="error">
              {error}
            </p>
          )}
          <p className="sub" id={id + "-hint"}>
            Only open folders you trust.
            <br />
            Agents can edit files and run commands.
          </p>
        </Modal.Body>
        <Modal.Footer>
          <Button type="button" variant="ghost" onPress={close}>
            Cancel
          </Button>
          <Button isDisabled={busy || !input.trim()} type="submit">
            Open folder
          </Button>
        </Modal.Footer>
      </form>
    </Dialog>
  )
}
export function Review({
  project,
  close,
  revision,
}: {
  project: Project
  close: () => void
  revision: string
}) {
  const [change, show] = useState({ status: "Loading…", diff: "" })
  const [refresh, tick] = useState(0)
  useEffect(() => {
    let live = true
    api<typeof change>("changes", { id: project.id })
      .then((v) => live && show(v))
      .catch((e) => live && show({ status: String(e), diff: "" }))
    return () => {
      live = false
    }
  }, [project.id, revision, refresh])
  return (
    <aside className="review">
      <div className="bar">
        <b>Project changes</b>
        <span className="space" />
        <IconButton label="Refresh changes" onPress={() => tick((i) => i + 1)}>
          <RefreshCw />
        </IconButton>
        <IconButton label="Close changes" onPress={close}>
          <X />
        </IconButton>
      </div>
      <Changes {...change} />
    </aside>
  )
}

// Keep the patch out of the reply render path. Preserve metadata and hunk content.
const Changes = memo(function Changes({ status, diff }: { status: string; diff: string }) {
  if (!diff) return <pre className="gitStatus">{status}</pre>
  return (
    <div className="diff">
      {diff
        .replace(/\n$/, "")
        .split(/\n(?=diff --git )/)
        .map((file, index) => {
          const lines = file.split("\n")
          const header = lines[0].startsWith("diff --git ") ? lines.shift()! : ""
          const start = lines.findIndex((l) => l.startsWith("@@"))
          const meta = lines.splice(0, start < 0 ? lines.length : start)
          const path =
            meta.find((l) => l.startsWith("+++ b/"))?.slice(6) ??
            meta.find((l) => l.startsWith("--- a/"))?.slice(6) ??
            (header.split(" b/").at(-1) || "Changes")
          const notes = meta.filter(
            (l) => !l.startsWith("index ") && !/^(--- a\/|\+\+\+ b\/|(?:---|\+\+\+) \/dev\/null)/.test(l),
          )
          const added = lines.filter((l) => l.startsWith("+")).length
          const removed = lines.filter((l) => l.startsWith("-")).length
          return (
            <details key={path + index} open className="patch">
              <summary title={header || path}>
                <ChevronRight size={13} />
                <span className="grow ellipsis">{path}</span>
                {!!added && <span className="added">+{added}</span>}
                {!!removed && <span className="removed">−{removed}</span>}
              </summary>
              <pre>
                {notes.map((line, i) => (
                  <div key={i} className="hunk">
                    {line}
                  </div>
                ))}
                {lines.map((line, i) => (
                  <div
                    key={i}
                    className={
                      line.startsWith("+")
                        ? "plus"
                        : line.startsWith("-")
                          ? "minus"
                          : line.startsWith("@@")
                            ? "hunk"
                            : ""
                    }
                  >
                    {line || " "}
                  </div>
                ))}
              </pre>
            </details>
          )
        })}
      <details className="patch">
        <summary>
          <ChevronRight size={13} />
          Git status
        </summary>
        <pre>{status}</pre>
      </details>
    </div>
  )
})
