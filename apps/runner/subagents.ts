import type { Tool } from "@earendil-works/pi-ai"
import { Type } from "typebox"
import { uid, type Thread } from "../../packages/protocol"
import { ToolError } from "./project-edit"
import type { Run } from "./providers"

const maxAgents = 3
export type WorkerMode = "explore" | "work"
export type ToolBudget = { remaining: number }
export const subagentTool: Tool = {
  name: "subagent",
  description:
    "Delegate up to three independent project tasks per turn. Supply self-contained instructions. Default explore runs read-only investigations in parallel. Use work for sequential edits and tests. Returns the reports. No nested delegation.",
  parameters: Type.Object({
    tasks: Type.Array(Type.String({ minLength: 1, maxLength: 2000 }), { minItems: 1, maxItems: maxAgents }),
    mode: Type.Optional(Type.Union([Type.Literal("explore"), Type.Literal("work")])),
  }),
}

// One group per parent turn. Children have separate transcripts, read caches and
// checkpoints. They never own a database row, a browser channel or a new permission scope.
export function subagents(parent: Run, generate: (r: Run) => Promise<void>, budget: ToolBudget) {
  let started = 0
  let denied = false
  const active = new Map<number, string>()
  async function execute(task: string, mode: WorkerMode, limit: number) {
    parent.signal.throwIfAborted()
    const number = ++started
    const label = (mode === "work" ? "Worker " : "Explorer ") + number
    const update = (step?: string) => {
      if (step) active.set(number, label + " · " + step.slice(0, 120))
      else active.delete(number)
      parent.working?.([...active.values()])
    }
    const thread: Thread = {
      id: uid(),
      kind: "thread",
      title: label,
      updated: 0,
      app: "agent",
      project: parent.thread.project,
      choice: parent.thread.choice,
      messages: [
        { role: "user", text: task },
        { role: "assistant", text: "" },
      ],
    }
    let report = ""
    let failure = false
    update("Starting")
    try {
      await generate({
        thread,
        worker: mode,
        commands: parent.commands,
        contextLimit: parent.contextLimit,
        budget,
        project: parent.project,
        cwd: parent.cwd,
        access: parent.access,
        signal: parent.signal,
        text: (part) => {
          report = (report + part).slice(-8000)
        },
        activity: (step, detail) => {
          update(step)
          if (detail) parent.activity(label + " · " + step, detail)
        },
        approve: async (title, detail) => {
          const allowed = await parent.approve(label + " · " + title, detail)
          if (!allowed) denied = true
          return allowed
        },
      })
      if (!report.trim()) throw Error("No subagent report")
    } catch (error) {
      parent.signal.throwIfAborted()
      failure = true
      const reason = error instanceof Error && error.message ? " (" + error.message.slice(0, 180) + ")" : ""
      report = "Subagent failed" + reason + ". Check the project before retrying. Earlier changes may remain."
    } finally {
      update()
    }
    parent.signal.throwIfAborted()
    const state = denied ? "Permission denied" : failure ? "Failed" : "Finished"
    parent.activity(label + " · " + state, { kind: "subagent", body: task + "\n\n" + report.trim() })
    return { text: label + " · " + state + "\n" + report.trim().slice(-limit), failure }
  }
  return async (args: Record<string, unknown>) => {
    const { tasks, mode = "explore" } = args
    if (
      !Array.isArray(tasks) ||
      !tasks.length ||
      tasks.length + started > maxAgents ||
      tasks.some((t) => typeof t !== "string" || !t.trim() || t.length > 2000) ||
      (mode !== "explore" && mode !== "work")
    )
      throw new ToolError(
        "Provide 1–3 tasks of up to 2000 characters and mode explore or work. Three subagents maximum per turn.",
      )
    const limit = Math.floor(5600 / tasks.length)
    const results = []
    if (mode === "explore") {
      // Drain cancellation before the parent releases its checkpoint timer.
      const batch = await Promise.allSettled(tasks.map((task) => execute(task, mode, limit)))
      parent.signal.throwIfAborted()
      for (const result of batch) {
        if (result.status === "rejected") throw result.reason
        results.push(result.value)
      }
    } else {
      // Only one mutable tool session / permission prompt can be active at a time.
      for (const task of tasks) {
        const result = await execute(task, mode, limit)
        results.push(result)
        if (denied || result.failure || budget.remaining <= 0) break
      }
    }
    return {
      denied,
      error: denied || results.length !== tasks.length || results.some((r) => r.failure),
      text:
        "Subagent reports. Verify findings before acting.\n" +
        results.map((r) => r.text).join("\n\n") +
        (results.length < tasks.length ? "\nRemaining tasks skipped." : ""),
    }
  }
}
