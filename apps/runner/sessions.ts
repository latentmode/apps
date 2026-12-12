import { homedir } from "node:os"
import { basename, join } from "node:path"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs"
import { names, type Access, type Engine, type Line } from "../../packages/protocol"
import { client, clientError } from "./clients"
import { binary, path, type Run } from "./providers"

export function argsFor(engine: Engine, access: Access) {
  switch (engine) {
    case "agy":
      return ["acp", "--stdio"]
    case "codex":
      return ["app-server", "--listen", "stdio://"]
    case "claude":
      return [
        "--print",
        "--verbose",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--include-partial-messages",
        "--no-session-persistence",
        "--strict-mcp-config",
        "--disable-slash-commands",
        "--permission-mode",
        { full: "bypassPermissions", auto: "auto", ask: "default" }[access],
        "--permission-prompt-tool",
        "stdio",
      ]
    default:
      throw Error("Unknown coding agent.")
  }
}
// Keep role labels and mark any gaps in the bounded conversation history.
// Keep the current request intact and retain the opening instruction on long projects.
export function transcript(lines: Line[]) {
  const request = lines.at(-1)?.text || ""
  if (lines.length < 2) return request
  const context: string[] = []
  const limit = 40_000
  const gap = "[Earlier context omitted]"
  const first = lines[0]
  const opening = first.role + ": " + first.text.slice(0, 2000) + (first.text.length > 2000 ? "…" : "")
  let remaining = limit - opening.length - gap.length - 4
  for (let i = lines.length - 2; i >= 0; i--) {
    const { role, text } = lines[i]
    const entry = role + ": " + text
    if (i === 0 && entry.length <= remaining + opening.length + gap.length + 4) {
      context.push(entry)
      break
    }
    if (entry.length > remaining) {
      // If even the preceding message does not fit, keep its head and conclusion.
      if (!context.length && i > 0) {
        const edge = Math.floor((remaining - 10) / 2)
        context.push(entry.slice(0, edge) + "\n[…]\n" + entry.slice(-edge))
      }
      context.push(gap, opening)
      break
    }
    context.push(entry)
    remaining -= entry.length + 2
  }
  return "Previous conversation:\n" + context.reverse().join("\n\n") + "\n\nCurrent request:\n" + request
}

// ACP's default mode can still write workspace files. Give Ask turns their own settings
// subdirectory, preserving stricter rules and the normal login without mutating the user's CLI.
export function askProfile(root = join(homedir(), ".gemini", "antigravity-cli")) {
  let rules: { deny?: string[]; ask?: string[] } = {}
  try {
    rules = JSON.parse(readFileSync(join(root, "settings.json"), "utf8")).permissions || {}
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      throw Error("Could not read Antigravity permission settings. Check settings.json before retrying.")
  }
  const ask = [...new Set([...(rules.ask || []), "write_file(*)", "command(*)", "unsandboxed(*)", "mcp(*)"])]
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const dir = mkdtempSync(join(root, "latent-ask-"))
  const clean = () => rmSync(dir, { recursive: true, force: true })
  try {
    writeFileSync(
      join(dir, "settings.json"),
      JSON.stringify({ permissions: { ask, deny: rules.deny || [] } }),
      { mode: 0o600 },
    )
    return { name: basename(dir), clean }
  } catch (e) {
    clean()
    throw e
  }
}

// Each client owns its sign-in. Use stdio for both the prompt and tool decisions.
export async function runCLI(r: Run, turns: Line[], context = "") {
  const engine = r.thread.choice.engine
  const bin = binary(engine)
  if (!bin || !r.cwd || !r.access) throw Error("Install this CLI and open a project first.")
  const env: Record<string, string> = { HOME: homedir(), PATH: path, TERM: "dumb", LANG: "en_US.UTF-8" }
  for (const key of [
    "TMPDIR",
    "USER",
    "LOGNAME",
    "SHELL",
    "CODEX_HOME",
    "CLAUDE_CONFIG_DIR",
    "SSH_AUTH_SOCK",
  ]) {
    if (process.env[key]) env[key] = process.env[key]!
  }
  const args = argsFor(engine, r.access)
  const profile = engine === "agy" && r.access === "ask" ? askProfile() : undefined
  if (profile) args.push("--cli_dir_name", profile.name)
  try {
    await exchange(r, [context, transcript(turns)].filter(Boolean).join("\n\n"), [bin, ...args], env)
  } finally {
    profile?.clean()
  }
}

async function exchange(r: Run, prompt: string, cmd: string[], env: Record<string, string>) {
  const proc = Bun.spawn(cmd, { cwd: r.cwd, env, stdin: "pipe", stdout: "pipe", stderr: "pipe" })
  let expired = false
  let kill: ReturnType<typeof setTimeout> | undefined
  const cancel = () => {
    if (proc.exitCode !== null || kill) return
    proc.kill("SIGTERM")
    kill = setTimeout(() => {
      if (proc.exitCode === null) proc.kill("SIGKILL")
    }, 1500)
  }
  const timeout = setTimeout(() => {
    expired = true
    cancel()
  }, 10 * 60_000)
  r.signal.addEventListener("abort", cancel, { once: true })
  let stderr = ""
  const errors = (async () => {
    const decoder = new TextDecoder()
    for await (const chunk of proc.stderr)
      stderr = (stderr + decoder.decode(chunk, { stream: true })).slice(-4096)
  })()
  let emitted = false
  const connection = client(
    {
      ...r,
      text(s) {
        if (s.trim()) emitted = true
        r.text(s)
      },
      async approve(title, detail) {
        if (r.access !== "full" && detail.length > 100_000)
          throw Error("The requested action is too large to review. Break the task into smaller steps.")
        // A closed client must not leave a live prompt in the UI.
        return Promise.race([
          r.approve(title, detail),
          proc.exited.then(() => {
            throw Error("The client closed while waiting for permission.")
          }),
        ])
      },
    },
    prompt,
    (message) => {
      if (r.signal.aborted) return
      proc.stdin.write(JSON.stringify(message) + "\n")
      proc.stdin.flush()
    },
  )
  async function receive(line: string) {
    if (!line.trim()) return false
    let message
    try {
      message = JSON.parse(line)
    } catch {
      return false
    }
    if (!message || typeof message !== "object") return false
    return connection.receive(message)
  }
  try {
    r.signal.throwIfAborted()
    connection.start()
    const decoder = new TextDecoder()
    let pending = "",
      done = false
    for await (const chunk of proc.stdout) {
      timeout.refresh()
      pending += decoder.decode(chunk, { stream: true })
      const rows = pending.split("\n")
      pending = rows.pop()!
      for (const line of rows) {
        if (await receive(line)) {
          done = true
          break
        }
      }
      if (done || r.signal.aborted) break
      if (pending.length > 8_000_000) throw Error("The client sent too large a response.")
    }
    if (!done) done = await receive(pending + decoder.decode())
    if (!done) {
      await errors
      const code = await proc.exited
      throw clientError(
        r,
        stderr,
        "The connection closed before the turn finished (exit " +
          (code ?? proc.signalCode) +
          "). Check the CLI in Terminal.",
      )
    }
    if (!emitted && !r.thread.messages.at(-1)?.permissionDenied)
      throw Error("The turn finished without a message. Check the project files before retrying.")
  } catch (e) {
    if (!r.signal.aborted) {
      const error = e instanceof Error ? e.message : "Connection failed."
      if (expired) throw Error("The client was idle for ten minutes. Retry the request.")
      if (error.startsWith("Sign in from Terminal") || error.startsWith(names[r.thread.choice.engine]))
        throw e
      throw clientError(r, error)
    }
  } finally {
    clearTimeout(timeout)
    r.signal.removeEventListener("abort", cancel)
    proc.stdin.end()
    cancel()
    await proc.exited
    clearTimeout(kill)
    await errors
  }
}
