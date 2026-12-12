import type { Writing } from "../../packages/protocol/manuscript"
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript"
import { homedir } from "node:os"
import type { AssistantMessage, Context, Model } from "@earendil-works/pi-ai"
import type {
  Access,
  Character,
  Engine,
  Line,
  Services,
  Story,
  Thread,
  ToolDetail,
} from "../../packages/protocol"
import { isCLI } from "../../packages/protocol"
import { runCLI } from "./sessions"
import { projectTools } from "./project-tools"

export const keySlot = { service: "com.latentapps.runner", name: "openrouter" }
const home = homedir()
export const path = [
  home + "/.local/bin",
  home + "/.bun/bin",
  home + "/n/bin",
  "/opt/homebrew/bin",
  "/usr/local/bin",
  process.env.PATH,
].join(":")
export function binary(engine: Engine) {
  return isCLI(engine) ? Bun.which(engine, { PATH: path }) : null
}
function defaults(field: string) {
  if (process.platform !== "darwin") return ""
  const result = Bun.spawnSync(["/usr/bin/defaults", "read", "dev.latentmode.flint", "flint." + field], {
    stderr: "ignore",
  })
  return result.exitCode === 0 ? result.stdout.toString().trim() : ""
}
export function flint() {
  const port = Number(process.env.FLINT_PORT || defaults("port") || 8000)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error("Invalid Flint port.")
  return {
    url: "http://127.0.0.1:" + port + "/v1",
    key: process.env.FLINT_API_KEY || defaults("apiKey") || "1234",
  }
}
export async function localModels() {
  const { url, key } = flint()
  try {
    const res = await fetch(url + "/models", {
      headers: { Authorization: "Bearer " + key },
      redirect: "error",
      signal: AbortSignal.timeout(1400),
    })
    if (!res.ok) return []
    const body = (await res.json()) as { data: { id: string }[] }
    return body.data.map((m) => m.id).filter((m) => typeof m === "string" && m.length < 256)
  } catch {
    return []
  }
}
export async function services(routerSaved: boolean): Promise<Services> {
  return {
    flint: await localModels(),
    router: routerSaved || !!process.env.OPENROUTER_API_KEY,
    agents: Object.fromEntries(["codex", "claude", "agy"].map((e) => [e, !!binary(e as Engine)])),
  }
}
export interface Run {
  thread: Thread
  character?: Character
  story?: Story
  cwd?: string
  excerpt?: string
  access?: Access
  approve: (title: string, detail: string) => Promise<boolean>
  signal: AbortSignal
  text: (delta: string) => void
  fallback?: (requested: string, used: string) => void
  activity: (text: string, detail?: ToolDetail) => void
}
function writingInstructions(op?: Writing) {
  if (!op) return "Return only the requested prose unless asked for advice."
  switch (op.mode) {
    case "edit":
      return [
        "Edit the manuscript in place. Use the edit tool by returning one JSON object only, with this format:",
        '{"edits":[{"find":"exact original phrase","replace":"revised phrase"}]}',
        "Quote the shortest unique, verbatim passage for each change. Match case, punctuation and whitespace exactly. Include enough context to distinguish repeated passages. To change every occurrence use all:true on that edit. Never overlap edits. Use an empty replacement to delete a passage. For additions include an existing anchor in both find and replace.",
        "Only make the requested changes. Escape quotes and newlines as JSON. No commentary, Markdown fences or continuation. If nothing should change, return an empty edits array.",
      ].join("\n")
    case "selection":
      return "Revise only the selected passage. Return only the replacement prose, with no title, labels, quotes around the result, explanations or surrounding paragraphs. The selection in the manuscript is between <selection> and </selection>. Omit those tags."
    case "continue":
      return "Continue from the end. Return only new prose without repeating the manuscript, title or instructions."
    case "write":
      return "Write the requested passage. Return only the new prose, without a title or introduction."
  }
}
export function instructions(c?: Character, s?: Story, cast: Character[] = [], op?: Writing) {
  const describe = (v: Character) =>
    [v.title, v.bio, "Voice: " + v.voice, "Setting: " + v.scenario].join("\n")
  if (s)
    return [
      "You are a fiction writer and editor. Follow the author's request. Preserve continuity, names, voice and point of view unless instructed otherwise.",
      "Title: " + s.title,
      "Continuity notes: " + s.notes,
      ...cast.map(describe),
      "Manuscript:\n" +
        (op?.mode === "selection"
          ? s.text.slice(0, op.start) +
            "<selection>" +
            s.text.slice(op.start, op.end) +
            "</selection>" +
            s.text.slice(op.end)
          : s.text),
      writingInstructions(op),
    ].join("\n\n")
  if (c)
    return [
      "Roleplay as the following character. Stay in character. Give the other participant room to respond. Do not write their lines.",
      describe(c),
    ].join("\n\n")
  return undefined
}
export function history(lines: Line[]) {
  return lines.filter((l) => !l.error && l.status !== "stopped" && l.status !== "running" && l.text)
}

// A failed or denied turn must not replay as an unanswered request to change files.
function agentHistory(lines: Line[]) {
  return lines.slice(0, -1).map((line): Line => {
    if (line.permissionDenied) return { ...line, text: line.text + "\n[Permission denied for this turn.]" }
    if (line.error || line.status === "stopped")
      return { ...line, text: "[Turn interrupted. Check current project state before continuing.]" }
    return line
  })
}

// Keep the active request intact. Trim at whole exchanges, so tool calls are
// never separated from their results. Only the in-flight model input is trimmed.
export function trimProjectContext(context: Context) {
  const messages = context.messages
  const current = messages.findLastIndex((m) => m.role === "user")
  if (current < 0) return
  let remaining = 48000
  let keep = messages.length
  for (let i = messages.length - 1; i > current; i--) {
    const msg = messages[i]
    remaining -= JSON.stringify(msg.content).length
    if (msg.role !== "assistant") continue
    if (remaining < 0 && keep < messages.length) break
    keep = i
  }
  if (keep > current + 1) {
    messages.splice(current + 1, keep - current - 1)
    const request = messages[current]
    const note = "\n[Older tool exchanges omitted. Changes remain on disk. Recheck files as needed.]"
    if (request.role === "user" && typeof request.content === "string" && !request.content.endsWith(note))
      request.content += note
  }
  remaining = Math.min(24000, Math.max(0, remaining))
  for (let i = current - 1; i >= 0; i--) {
    remaining -= JSON.stringify(messages[i].content).length
    if (remaining < 0) {
      const end = messages.findIndex((m, index) => index > i && m.role === "user")
      messages.splice(0, end)
      break
    }
  }
}
export async function run(request: Run, cast: Character[] = []) {
  const { thread, signal } = request
  const { engine, model: id } = thread.choice
  // An edit uses the current manuscript, never an older, rejected model draft.
  const writing = thread.messages.at(-1)?.writing
  if (isCLI(engine)) return runCLI(request, agentHistory(thread.messages))
  const turns =
    thread.app === "agent"
      ? agentHistory(thread.messages)
      : writing
        ? thread.messages.slice(-2, -1)
        : history(thread.messages)
  const local = engine === "flint"
  const connection = local
    ? flint()
    : {
        url: "https://openrouter.ai/api/v1",
        key: process.env.OPENROUTER_API_KEY || (await Bun.secrets.get(keySlot)),
      }
  const apiKey = connection.key
  if (!apiKey) throw Error("Add your OpenRouter key in Settings.")
  const project =
    thread.app === "agent" && request.cwd && request.access
      ? projectTools(request.cwd, { ...request, access: request.access, path })
      : undefined
  const model: Model<"openai-completions"> = {
    id,
    name: id,
    api: "openai-completions",
    provider: engine,
    baseUrl: connection.url,
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 32768,
    maxTokens: project ? 8192 : 4096,
    compat: {
      supportsDeveloperRole: false,
      supportsStore: false,
      maxTokensField: "max_tokens",
      supportsReasoningEffort: false,
    },
  }
  const context: Context = {
    systemPrompt: project?.systemPrompt ?? instructions(request.character, request.story, cast, writing),
    tools: project?.tools,
    messages: turns.map((line, i) => {
      const text =
        line.text +
        (request.excerpt && i === turns.length - 1 ? "\n\nAttached selection:\n" + request.excerpt : "")
      if (line.role === "user") return { role: "user", content: text, timestamp: i }
      return {
        role: "assistant",
        api: model.api,
        provider: engine,
        model: id,
        content: [{ type: "text", text }],
        stopReason: "stop",
        timestamp: i,
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      }
    }),
  }
  if (project) trimProjectContext(context)
  const { stream } = await import("@earendil-works/pi-ai/api/openai-completions")
  const generate = () =>
    stream(model, normalizeContext(context), {
      apiKey,
      signal,
      temperature:
        project || writing?.mode === "edit" ? 0.2 : request.story || request.character?.title ? 0.82 : 0.7,
      maxTokens: model.maxTokens,
      samplingParams: local
        ? { top_k: 64, top_p: 0.95, chat_template_kwargs: { enable_thinking: false } }
        : undefined,
      fetch: ((input: RequestInfo | URL, init?: RequestInit) =>
        fetch(input, { ...init, redirect: "error" })) as typeof fetch,
    })
  for (let round = 0; ; round++) {
    signal.throwIfAborted()
    let reply: AssistantMessage | undefined
    let emitted = false
    for await (const ev of generate()) {
      if (ev.type === "done") reply = ev.message
      if (ev.type === "text_delta" && ev.delta) {
        emitted = true
        request.text(ev.delta)
      }
      if (writing && ev.type === "done" && ev.reason === "length")
        throw Error("The response was cut off. Select a shorter passage and retry.")
      if (ev.type === "error") {
        const message = (ev.error.errorMessage || "Generation failed.")
          .replaceAll(apiKey, "[hidden]")
          .slice(0, 450)
        throw Error(
          local && /connect|fetch failed/i.test(message)
            ? "Start Flint and load a model, then retry."
            : message,
        )
      }
    }
    if (!project || !reply) return
    if (reply.stopReason === "length")
      throw Error("The model hit its output limit. Incomplete tool calls were skipped. Try a smaller change.")
    const calls = reply.content.filter((part) => part.type === "toolCall")
    if (!calls.length) return
    if (!context.tools || calls.length > 16)
      throw Error("The model exceeded the tool limit. Review the changes before continuing.")
    if (emitted) request.text("\n\n")
    // Keep tool exchanges in this generation only. The thread stores the answer and activity labels.
    context.messages.push(reply)
    let failed = false
    for (const call of calls) {
      const result = await project.execute(call, failed)
      failed ||= result.isError
      context.messages.push(result)
      if (project.denied) {
        request.text("Permission denied. Stopped this turn. Earlier changes, if any, remain on disk.")
        return
      }
    }
    const priorLength = context.messages.length
    trimProjectContext(context)
    if (context.messages.length < priorLength) project.forgetLookups()
    if (round >= 19 || project.exhausted) {
      context.tools = undefined
      context.messages.push({
        role: "user",
        content: "Tool budget reached. Summarize actual results and remaining work now.",
        timestamp: Date.now(),
      })
    }
  }
}
