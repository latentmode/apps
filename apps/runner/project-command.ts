import { spawn } from "node:child_process"
import { homedir } from "node:os"
import { realpathSync } from "node:fs"

// Commands may run project code. The caller must authorize the exact command first.
// Use a dedicated process group so Stop also reaches test workers and subprocesses.
export async function projectCommand(
  cwd: string,
  command: string,
  path: string,
  signal: AbortSignal,
  timeoutMs = 120_000,
) {
  signal.throwIfAborted()
  if (realpathSync(cwd) !== cwd) throw Error("The project folder changed.")
  const env: Record<string, string> = {
    HOME: homedir(),
    PATH: path,
    LANG: "en_US.UTF-8",
    TERM: "dumb",
    NO_COLOR: "1",
    GIT_TERMINAL_PROMPT: "0",
  }
  for (const name of ["USER", "LOGNAME", "TMPDIR"]) if (process.env[name]) env[name] = process.env[name]!
  const proc = spawn("/bin/sh", ["-c", command], {
    cwd,
    env,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  })
  const limit = 12000
  let output = "",
    truncated = false,
    timedOut = false
  const append = (chunk: string) => {
    output += chunk
    if (output.length > limit) {
      truncated = true
      output = output.slice(0, 2000) + output.slice(2000 - limit)
    }
  }
  for (const stream of [proc.stdout, proc.stderr]) stream.setEncoding("utf8").on("data", append)
  const kill = (kind: NodeJS.Signals) => {
    if (!proc.pid) return
    try {
      process.kill(-proc.pid, kind)
    } catch {
      if (proc.exitCode === null) proc.kill(kind)
    }
  }
  let escalation: ReturnType<typeof setTimeout> | undefined
  const stop = () => {
    if (escalation) return
    kill("SIGTERM")
    escalation = setTimeout(() => {
      kill("SIGKILL")
      proc.stdout.destroy()
      proc.stderr.destroy()
    }, 500)
  }
  const timer = setTimeout(() => {
    timedOut = true
    stop()
  }, timeoutMs)
  signal.addEventListener("abort", stop, { once: true })
  try {
    const result = await new Promise<{ code: number | null; reason: string | null }>((resolve, reject) => {
      proc.once("error", reject)
      proc.once("close", (code, reason) => resolve({ code, reason }))
    })
    signal.throwIfAborted()
    const status = timedOut
      ? "Timed out"
      : result.code === null
        ? "Stopped by " + result.reason
        : "Exit " + result.code
    if (truncated) output = output.slice(0, 2000) + "\n[… output truncated …]\n" + output.slice(2000)
    return { ok: !timedOut && result.code === 0, status, output: output.trimEnd() }
  } finally {
    clearTimeout(timer)
    clearTimeout(escalation)
    signal.removeEventListener("abort", stop)
    // No detached background services for a non-interactive tool call.
    kill("SIGKILL")
  }
}
