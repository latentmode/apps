import { useState, useEffect } from "react"
import { Button, Modal } from "@heroui/react"
import { FolderOpen, RefreshCw, X } from "lucide-react"
import { api, Field, Dialog, IconButton, native } from "../../packages/ui/shared"
import type { Project } from "../../packages/protocol"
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
      <div className="diff">
        <pre>{change.status}</pre>
        {change.diff && (
          <pre>
            {change.diff.split("\n").map((line, i) => (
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
        )}
      </div>
    </aside>
  )
}
