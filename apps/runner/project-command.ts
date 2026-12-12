import { execFile, spawn } from "node:child_process"
import { homedir } from "node:os"
import { realpathSync } from "node:fs"
import { uid, type BackgroundProcess } from "../../packages/protocol"
import { ToolError } from "./project-edit"

type Result = { ok: boolean; status: string; output: string; processId?: string }
type Command = {
  thread: string
  snapshot: () => BackgroundProcess
  stop: (reason: string) => Promise<void>
  kill: () => void
}

// A model may omit background, or use shell "&" while a child still owns the pipes.
// Leave ordinary tests and builds in the foreground even when they open a test port.
export function commandMode(command: string, background?: boolean) {
  if (background !== undefined) return background ? "background" : "foreground"
  if (/(?:^|[^&])&\s*$/.test(command)) return "background"
  if (
    /(?:^|\s)(?:test(?::\S+)?|build|check|lint|typecheck|pytest|vitest|jest|tsc|playwright|--test)(?:\s|$)/i.test(
      command,
    )
  )
    return "foreground"
  if (
    /(?:^|[;&|]\s*)(?:[\w]+=[^\s]+\s+)*(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:dev|start|serve|preview)(?::[\w-]+)?|(?:npx\s+|bunx\s+)?(?:vite|next dev|next start|uvicorn|flask run|http-server|serve)|python[.\d]*\s+(?:-m\s+http\.server|manage\.py runserver))(?:\s|$)/i.test(
      command.trim(),
    )
  )
    return "background"
  return "auto"
}

// Only inspect sockets owned by this command's process group. A printed URL
// (or a port already in use by another app) is not evidence of a running server.
function listeners(group: number): Promise<string[]> {
  return new Promise((resolve) => {
    execFile(
      process.platform === "darwin" ? "/usr/sbin/lsof" : "lsof",
      ["-nP", "-a", "-g", String(group), "-iTCP", "-sTCP:LISTEN", "-Fn"],
      { timeout: 1000, maxBuffer: 65536 },
      (err, stdout) => {
        if (err) return resolve([])
        resolve([
          ...new Set(
            stdout
              .split("\n")
              .filter((line) => line.startsWith("n"))
              .map((line) => line.slice(1)),
          ),
        ])
      },
    )
  })
}

export class ProjectCommands {
  private jobs = new Map<string, Command>()
  private recent = new Map<string, { thread: string; result: BackgroundProcess }>()

  list(thread: string) {
    return [...this.jobs.values()]
      .filter((j) => j.thread === thread)
      .map((j) => j.snapshot())
      .filter((p) => p.running)
  }
  read(thread: string, id: string) {
    const job = this.jobs.get(id)
    if (job?.thread === thread) {
      const p = job.snapshot()
      if (p.running) return p
    }
    const item = this.recent.get(id)
    return item?.thread === thread ? item.result : undefined
  }
  async stop(thread: string, id: string) {
    const job = this.jobs.get(id)
    if (!job || job.thread !== thread || !job.snapshot().running)
      throw new ToolError("Process is no longer running in this chat.")
    await job.stop("Stopped")
  }
  remove(thread: string) {
    for (const [id, j] of this.jobs)
      if (j.thread === thread) {
        this.jobs.delete(id)
        void j.stop("Stopped")
      }
    for (const [id, item] of this.recent) if (item.thread === thread) this.recent.delete(id)
  }
  shutdown() {
    for (const j of this.jobs.values()) j.kill()
  }
  session(thread: string, signal: AbortSignal) {
    return {
      list: () => this.list(thread),
      read: (id: string) => this.read(thread, id),
      stop: (id: string) => this.stop(thread, id),
      run: (root: string, command: string, path: string, background?: boolean) =>
        this.run(thread, root, command, path, signal, commandMode(command, background)),
    }
  }

  async run(
    thread: string,
    cwd: string,
    command: string,
    path: string,
    signal: AbortSignal,
    mode: ReturnType<typeof commandMode>,
    timeoutMs = 600_000,
  ): Promise<Result> {
    signal.throwIfAborted()
    if (realpathSync(cwd) !== cwd) throw Error("The project folder changed.")
    const background = mode === "background"
    const capacity = () =>
      this.list(thread).length < 4 && [...this.jobs.values()].filter((j) => j.snapshot().running).length < 12
    const busy = "Background process limit reached. Stop an unused process first."
    if (background && !capacity()) throw new ToolError(busy)
    const env: Record<string, string> = {
      HOME: homedir(),
      PATH: path,
      LANG: "en_US.UTF-8",
      TERM: "dumb",
      NO_COLOR: "1",
      GIT_TERMINAL_PROMPT: "0",
      HOST: "127.0.0.1",
    }
    for (const name of ["USER", "LOGNAME", "TMPDIR"]) if (process.env[name]) env[name] = process.env[name]!
    const proc = spawn("/bin/sh", ["-c", command], {
      cwd,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    })
    const id = uid().replaceAll("-", "").slice(0, 12)
    const group = proc.pid
    let output = "",
      truncated = false,
      promoted = false,
      finished = false,
      stopping = ""
    let addresses: string[] = []
    let probe: ReturnType<typeof setTimeout> | undefined
    let drain: ReturnType<typeof setTimeout> | undefined
    let escalation: ReturnType<typeof setTimeout> | undefined
    const append = (chunk: string) => {
      output += chunk
      if (output.length > 12000) {
        truncated = true
        output = output.slice(0, 2000) + output.slice(-10000)
      }
    }
    for (const stream of [proc.stdout, proc.stderr]) stream.setEncoding("utf8").on("data", append)
    const logs = () =>
      (truncated
        ? output.slice(0, 2000) + "\n[… output truncated …]\n" + output.slice(2000)
        : output
      ).trimEnd()
    const snapshot = (): BackgroundProcess => ({
      id,
      command,
      addresses,
      output: logs(),
      running: promoted && !finished,
      status: stopping || "Running",
    })
    const send = (kind: NodeJS.Signals | 0) => {
      if (!group || finished) return false
      try {
        process.kill(-group, kind)
        return true
      } catch {
        return false
      }
    }
    let resolve!: (result: Result) => void
    const result = new Promise<Result>((done) => {
      resolve = done
    })
    let complete!: () => void
    const closed = new Promise<void>((done) => {
      complete = done
    })
    const finish = (status: string, ok = false) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      clearTimeout(probe)
      clearTimeout(drain)
      clearTimeout(escalation)
      signal.removeEventListener("abort", abort)
      if (this.jobs.delete(id) && promoted) {
        this.recent.set(id, { thread, result: { ...snapshot(), status } })
        if (this.recent.size > 32) this.recent.delete(this.recent.keys().next().value!)
      }
      resolve({ ok, status, output: logs() })
      complete()
    }
    const stop = (reason: string) => {
      if (!stopping && !finished) {
        stopping = reason
        send("SIGTERM")
        escalation = setTimeout(() => {
          send("SIGKILL")
          proc.stdout.destroy()
          proc.stderr.destroy()
          finish(reason)
        }, 500)
      }
      return closed
    }
    const abort = () => {
      void stop("Stopped")
    }
    let timer = setTimeout(() => stop("Timed out"), timeoutMs)
    this.jobs.set(id, { thread, snapshot, stop, kill: () => send("SIGKILL") })
    signal.addEventListener("abort", abort, { once: true })
    proc.once("error", () => finish("Could not start command"))
    proc.once("close", (code, reason) => {
      // A shell can exit before its children, even with both streams redirected.
      const check = () => {
        if (finished) return
        if (send(0)) {
          if (stopping || (mode !== "foreground" && code === 0)) {
            drain = setTimeout(check, 250)
            return
          }
          send("SIGKILL")
        }
        finish(stopping || (code === null ? "Stopped by " + reason : "Exit " + code), !stopping && code === 0)
      }
      check()
    })
    if (mode !== "foreground" && group) {
      let delay = background ? 650 : 1500
      const check = async () => {
        if (finished || stopping) return
        addresses = await listeners(group)
        if (finished || stopping) return
        if (addresses.some((a) => !/^(?:127\.\d+\.\d+\.\d+|\[::1\]):\d+$/.test(a))) {
          void stop("Server bound outside loopback. Restart with an explicit 127.0.0.1 bind address.")
          return
        }
        if (!promoted && (background || addresses.length)) {
          if (!capacity()) {
            void stop(busy)
            return
          }
          promoted = true
          clearTimeout(timer)
          timer = setTimeout(() => stop("Background time limit reached"), 3600_000)
          resolve({ ok: true, status: "Running in background", processId: id, output: logs() })
        }
        if (!addresses.length) {
          delay = Math.min(delay * 2, 10000)
          probe = setTimeout(check, delay)
        }
      }
      probe = setTimeout(check, delay)
    }
    const outcome = await result
    if (signal.aborted) await closed
    signal.throwIfAborted()
    return outcome
  }
}

export type CommandSession = ReturnType<ProjectCommands["session"]>

export function projectCommand(
  cwd: string,
  command: string,
  path: string,
  signal: AbortSignal,
  timeoutMs?: number,
) {
  return new ProjectCommands().run("", cwd, command, path, signal, "foreground", timeoutMs)
}
