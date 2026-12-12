import { homedir } from "node:os"
import type { Line } from "../../packages/protocol"
import { binary, path, type Run } from "./providers"

// Use the user's own official clients. Credentials and policy stay with each CLI.
export function argsFor(engine: string, build: boolean) {
  switch (engine) {
    case "codex":
      return [
        "exec",
        "--json",
        "--ephemeral",
        "--sandbox",
        build ? "workspace-write" : "read-only",
        "--skip-git-repo-check",
        "-",
      ]
    case "claude":
      return [
        "--print",
        "--verbose",
        "--output-format",
        "stream-json",
        "--include-partial-messages",
        "--no-session-persistence",
        "--strict-mcp-config",
        "--disable-slash-commands",
        "--permission-mode",
        build ? "acceptEdits" : "plan",
        "--tools",
        build ? "Read,Glob,Grep,Edit,Write,Bash" : "Read,Glob,Grep",
      ]
    case "agy":
      return [
        "--sandbox",
        "--mode",
        build ? "accept-edits" : "plan",
        "--disable-slash-commands",
        "--output-format",
        "stream-json",
        "--print",
      ]
    default:
      throw Error("Unknown coding agent.")
  }
}
export function transcript(lines: Line[], build: boolean) {
  const instruction = build
    ? "Implement the request in the selected project. Explain changes and tests."
    : "Inspect the project and answer or plan. Do not change files or perform side effects."
  const previous = lines
    .slice(0, -1)
    .map((l) => l.role + ": " + l.text)
    .join("\n\n")
    .slice(-40000)
  return [
    instruction,
    previous ? "Previous conversation:\n" + previous : "",
    "Current request:\n" + lines.at(-1)?.text,
  ]
    .filter(Boolean)
    .join("\n\n")
}
export async function runCLI(r: Run, turns: Line[]) {
  const engine = r.thread.choice.engine
  const bin = binary(engine)
  if (!bin || !r.cwd) throw Error("Install this CLI and open a project first.")
  const prompt = transcript(turns, r.build)
  const args = argsFor(engine, r.build)
  // agy's print mode takes its prompt as a flag value.
  if (engine === "agy") {
    args.pop()
    args.push("--print=" + prompt)
  }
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
  const proc = Bun.spawn([bin, ...args], {
    cwd: r.cwd,
    env,
    stdin: engine === "agy" ? "ignore" : new TextEncoder().encode(prompt),
    stdout: "pipe",
    stderr: "pipe",
  })
  const cancel = () => {
    proc.kill("SIGTERM")
  }
  r.signal.addEventListener("abort", cancel, { once: true })
  if (r.signal.aborted) cancel()
  let stderr = ""
  const errors = (async () => {
    for await (const data of proc.stderr) stderr = (stderr + new TextDecoder().decode(data)).slice(-1024)
  })()
  let emitted = false,
    partial = false,
    failure = ""
  function onLine(raw: string) {
    if (!raw.trim()) return
    let e
    try {
      e = JSON.parse(raw)
    } catch {
      return
    }
    if (e.type === "error" || e.type === "turn.failed" || e.is_error || e.status === "ERROR")
      failure = String(
        e.error?.message || e.message || e.result || "Agent failed. Check its CLI sign-in.",
      ).slice(0, 450)
    const item = e.item
    if (e.type === "item.started" && item?.type === "command_execution") r.activity("Running a command")
    if (e.type === "item.completed") {
      if (item?.type === "file_change")
        r.activity(
          "Updated " + (item.changes || []).map((c: { path: string }) => c.path.split("/").pop()).join(", "),
        )
      if (item?.type === "agent_message" && item.text) {
        r.text((emitted ? "\n\n" : "") + item.text)
        emitted = true
      }
    }
    if (e.type === "stream_event" && e.event?.delta?.type === "text_delta") {
      r.text(e.event.delta.text)
      partial = emitted = true
    }
    if (e.type === "assistant") {
      for (const block of e.message?.content || []) {
        if (block.type === "tool_use") r.activity(String(block.name))
        if (block.type === "text" && !partial && block.text) {
          r.text((emitted ? "\n\n" : "") + block.text)
          emitted = true
        }
      }
      partial = false
    }
    if (e.type === "result" && !emitted && !e.is_error) {
      const result = e.result || e.response
      if (typeof result === "string") {
        r.text(result)
        emitted = true
      }
    }
  }
  try {
    const decoder = new TextDecoder()
    let pending = ""
    for await (const data of proc.stdout) {
      pending += decoder.decode(data, { stream: true })
      const rows = pending.split("\n")
      pending = rows.pop()!
      for (const line of rows) onLine(line)
      if (pending.length > 8_000_000) throw Error("Agent response was too large.")
    }
    onLine(pending + decoder.decode())
    await errors
    const code = await proc.exited
    if (!r.signal.aborted && (failure || code !== 0 || !emitted)) {
      throw Error(
        failure ||
          (/login|auth|sign in/i.test(stderr)
            ? "Sign in using the official CLI first."
            : "The agent returned no answer. Check the CLI version, sign-in and project trust."),
      )
    }
  } finally {
    r.signal.removeEventListener("abort", cancel)
    if (proc.exitCode === null) cancel()
  }
}
