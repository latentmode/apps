import { useState, useEffect, memo } from "react"
import { Button, Dropdown, Modal } from "@heroui/react"
import { Check, ChevronDown, ChevronRight, Folder, FolderOpen, FolderPlus, RefreshCw, X } from "lucide-react"
import { api, Field, Dialog, IconButton, native } from "../../packages/ui/shared"
import type { Project } from "../../packages/protocol"

export function TaskHeading({
  current,
  projects,
  pick,
  start,
}: {
  current: Project
  projects: Project[]
  pick: (project: Project) => void
  start: (create: boolean) => void
}) {
  return (
    <h2 className="taskHeading">
      <span>New task in</span>
      <Dropdown>
        <Button variant="ghost" className="taskProject" aria-label={"Switch project, " + current.title}>
          <span className="ellipsis">{current.title}</span>
          <ChevronDown size={17} aria-hidden />
        </Button>
        <Dropdown.Popover placement="bottom start" className="projectMenu">
          <Dropdown.Menu aria-label="Projects">
            <Dropdown.Section aria-label="Open projects">
              {projects.map((p) => (
                <Dropdown.Item key={p.id} id={p.id} textValue={p.title} onAction={() => pick(p)}>
                  <Folder size={15} aria-hidden />
                  <span className="grow ellipsis" title={p.path}>
                    {p.title}
                  </span>
                  {p.id === current.id && <Check size={15} aria-label="Current project" />}
                </Dropdown.Item>
              ))}
            </Dropdown.Section>
            <Dropdown.Section aria-label="Add a project">
              <Dropdown.Item id="open" textValue="Open folder" onAction={() => start(false)}>
                <FolderOpen size={15} aria-hidden /> Open folder
              </Dropdown.Item>
              <Dropdown.Item id="new" textValue="New project" onAction={() => start(true)}>
                <FolderPlus size={15} aria-hidden /> New project
              </Dropdown.Item>
            </Dropdown.Section>
          </Dropdown.Menu>
        </Dropdown.Popover>
      </Dropdown>
    </h2>
  )
}

export function ProjectDialog({
  close,
  create,
  done,
}: {
  close: () => void
  create: boolean
  done: (p: Project) => void
}) {
  const [input, set] = useState(""),
    [error, fail] = useState(""),
    [busy, lock] = useState(false)
  useEffect(() => {
    window.latentFolder = set
    return () => {
      delete window.latentFolder
    }
  }, [])
  return (
    <Dialog title={create ? "New project" : "Open project"} close={close}>
      <form
        className="formBody"
        onSubmit={async (e) => {
          e.preventDefault()
          lock(true)
          try {
            done(await api<Project>("project", { input, create }))
          } catch (e) {
            fail((e as Error).message)
          } finally {
            lock(false)
          }
        }}
      >
        <Modal.Body>
          <Field
            title={create ? "Project name" : "Folder path"}
            auto
            required
            value={input}
            set={set}
            hint={create ? "My next project" : "~/Work/my-project"}
          />
          {!create && native && (
            <Button
              variant="secondary"
              type="button"
              onPress={() => native?.postMessage({ action: "folder" })}
            >
              <FolderOpen />
              Choose folder…
            </Button>
          )}
          <p className="sub">
            {create
              ? "A new Git repository will be created under ~/Work/Latent Projects."
              : "Only open projects you trust. Coding agents can access project files and follow local instructions."}
          </p>
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
        </Modal.Body>
        <Modal.Footer>
          <Button type="button" variant="ghost" onPress={close}>
            Cancel
          </Button>
          <Button isDisabled={busy || !input.trim()} type="submit">
            {create ? "Create project" : "Open project"}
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
