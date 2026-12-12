import { useState } from "react"
import { Button, Modal } from "@heroui/react"
import {
  compactRatio,
  workingLimit,
  type Services,
  isCLI,
  type Choice,
  type Thread,
  type Project,
} from "../../packages/protocol"
import { api, Dialog, Field, IconButton } from "../../packages/ui/shared"

type Status = { thread?: Thread; choice: Choice; services: Services; compacting: boolean }

function usage({ thread, choice, services, compacting }: Status) {
  const meter =
    thread?.choice.engine === choice.engine && thread.choice.model === choice.model ? thread.meter : undefined
  const limit =
    thread?.messages.at(-1)?.status === "running" && meter ? meter.limit : workingLimit(choice, services)
  const checkpoint = thread?.checkpoint?.engine === choice.engine ? thread.checkpoint : undefined
  const used =
    meter?.used ??
    Math.ceil(
      ((checkpoint?.text.length ?? 0) +
        (thread?.messages
          .slice(checkpoint?.through ?? 0)
          .reduce((size, line) => size + line.text.length, 0) ?? 0)) /
        3,
    )
  const percent = Math.min(100, Math.round((100 * used) / limit))
  return {
    limit,
    used,
    percent,
    percentage: used > 0 && percent === 0 ? "<1%" : percent + "%",
    pending: compacting || meter?.compacting,
  }
}

export function ContextButton(props: Status & { open: () => void }) {
  const { percent, percentage, pending } = usage(props)
  return (
    <IconButton label={pending ? "Compacting context…" : `Context · ${percentage} used`} onPress={props.open}>
      <svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={2.3}>
        <circle cx="10" cy="10" r="7" opacity={0.28} />
        <circle
          cx="10"
          cy="10"
          r="7"
          transform="rotate(-90 10 10)"
          pathLength="100"
          strokeDasharray={`${pending ? 66 : percent} 100`}
          className={pending ? "animate-spin origin-center" : ""}
        />
      </svg>
    </IconButton>
  )
}

export function ContextDialog(
  props: Status & {
    project: Project
    disabled: boolean
    stop: () => void
    compact: () => void
    close: () => void
    settings: () => void
    upsert: (item: Project) => void
  },
) {
  const { thread, project, close } = props
  const { limit, used, percent, percentage, pending } = usage(props)
  const last = thread?.checkpoint
  const canCompact = thread && thread.messages.length > (last?.through ?? 0)
  const [memory, setMemory] = useState(false)
  const [edits, edit] = useState<Project>()
  const draft = edits ?? project
  const { notes = "", learned = "", pauseLearning: paused = false } = draft
  const [saving, save] = useState(false)
  const [error, fail] = useState("")
  const dirty =
    notes !== (project.notes ?? "") ||
    learned !== (project.learned ?? "") ||
    paused !== !!project.pauseLearning
  async function persist() {
    save(true)
    try {
      props.upsert(
        await api<Project>("project-memory", {
          id: project.id,
          updated: draft.updated,
          notes,
          learned,
          pauseLearning: paused,
        }),
      )
      close()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      save(false)
    }
  }
  return (
    <Dialog wide title="Context" close={close}>
      <Modal.Body className="contextPanel">
        <div className="flex gap-1">
          <Button
            size="sm"
            variant={memory ? "ghost" : "secondary"}
            aria-pressed={!memory}
            onPress={() => setMemory(false)}
          >
            Summary
          </Button>
          <Button
            size="sm"
            variant={memory ? "secondary" : "ghost"}
            aria-pressed={memory}
            onPress={() => setMemory(true)}
          >
            Project memory
          </Button>
        </div>
        {memory ? (
          <>
            <p>
              Shared across chats in <strong>{project.title}</strong>. OpenRouter only receives notes when you
              share the project.
            </p>
            <Field
              title="Pinned notes"
              value={notes}
              set={(notes) => edit({ ...draft, notes })}
              rows={3}
              limit={3000}
              hint="Conventions, build commands, constraints…"
            />
            <Field
              title="Learned facts"
              value={learned}
              set={(learned) => edit({ ...draft, learned })}
              rows={4}
              limit={1600}
              hint="Agent can update these when it summarizes a task."
            />
            <label className="flex gap-2 items-center">
              <input
                type="checkbox"
                checked={!paused}
                onChange={(e) => edit({ ...draft, pauseLearning: !e.target.checked })}
              />{" "}
              Update learned facts automatically
            </label>
            {error && <p role="alert">{error}</p>}
          </>
        ) : (
          <>
            <div>
              <div className="flex items-center justify-between gap-2">
                <strong>{pending ? "Compacting context…" : percentage + " used"}</strong>
                <span>
                  ≈ {used.toLocaleString()} of {limit.toLocaleString()} tokens
                </span>
              </div>
              <div className="usageTrack">
                <div style={{ width: percent + "%" }} />
              </div>
              <p>
                Agent summarizes earlier work at {compactRatio * 100}% of its working budget. Your full chat
                stays available.
                {isCLI(props.choice.engine) ? " The CLI manages its own context during a task." : ""}
              </p>
              {!isCLI(props.choice.engine) && (
                <Button
                  variant="ghost"
                  size="sm"
                  onPress={() => {
                    close()
                    props.settings()
                  }}
                >
                  Change context length
                </Button>
              )}
            </div>
            {last ? (
              <section>
                <strong>
                  {last.method === "model" ? "Latest summary" : "Local extract"} ·{" "}
                  {new Date(last.updated).toLocaleString()}
                </strong>
                <div className="contextSummary">{last.text}</div>
              </section>
            ) : (
              <p>
                {pending
                  ? "Keeping decisions, changed files and next steps."
                  : "No summary yet. Use /compact in this chat or compact here."}
              </p>
            )}
          </>
        )}
      </Modal.Body>
      <Modal.Footer>
        <Button size="sm" variant="ghost" onPress={close}>
          Close
        </Button>
        {memory ? (
          <Button size="sm" isDisabled={!dirty || saving || pending} onPress={() => void persist()}>
            Save notes
          </Button>
        ) : props.compacting ? (
          <Button size="sm" variant="secondary" onPress={props.stop}>
            Stop
          </Button>
        ) : (
          <Button size="sm" isDisabled={props.disabled || pending || !canCompact} onPress={props.compact}>
            Compact now
          </Button>
        )}
      </Modal.Footer>
    </Dialog>
  )
}
