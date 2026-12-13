import type { Writing } from "../../packages/protocol/manuscript"
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript"
import { homedir } from "node:os"
import type { AssistantMessage, Context, Model, ToolResultMessage } from "@earendil-works/pi-ai"
import type {
  Access,
  ContextMeter,
  Project,
  Character,
  Engine,
  Line,
  Services,
  Story,
  ThinkingEffort,
  Thread,
  ToolDetail,
} from "../../packages/protocol"
import { contextBudget, isCLI } from "../../packages/protocol"
import {
  background,
  compactHistory,
  contextSize,
  cutoff,
  estimate,
  fitResults,
  historySize,
  projectMemory,
  pruneToolResults,
  threshold,
  toolProgress,
  turnText,
  type Summary,
  type SummaryTarget,
} from "./context"
import { runCLI } from "./sessions"
import { projectTools } from "./project-tools"
import { LoopGuard, ParagraphDeduper } from "./loop-guard"
import { subagents, type ToolBudget, type WorkerMode } from "./subagents"
import type { CommandSession } from "./project-command"
import type { BrowserCall } from "./browser"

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
const windows = new Map<string, number>()
const nonVisual = new Set<string>()
const reasoningMap = new Map<string, string[]>()
const reasoningDefaults = new Map<string, string>()
export const textOnly = (id: string) => nonVisual.has(id)
export function modelWindows(ids: string[]) {
  return Object.fromEntries(ids.filter((id) => windows.has(id)).map((id) => [id, windows.get(id)!]))
}
export function modelReasoning(ids: string[]) {
  const entries = ids.filter((id) => reasoningMap.has(id)).map((id) => [id, reasoningMap.get(id)!])
  return entries.length ? Object.fromEntries(entries) : undefined
}
export function modelReasoningDefaults(ids: string[]) {
  const entries = ids.filter((id) => reasoningDefaults.has(id)).map((id) => [id, reasoningDefaults.get(id)!])
  return entries.length ? Object.fromEntries(entries) : undefined
}
export async function localSummary(preferred?: string): Promise<SummaryTarget | undefined> {
  const models = await localModels()
  const model = preferred && models.includes(preferred) ? preferred : models[0]
  return model ? { ...flint(), model, local: true } : undefined
}
// Visible windows share discovery work. A send, foreground refresh or compaction
// always reads current preferences and validates the live model list.
let discovery: { until: number; list: Promise<string[]> } | undefined
let settings: { until: number; connection: ReturnType<typeof flint> } | undefined
export async function localModels(background = false) {
  const now = performance.now()
  if (background && discovery && now < discovery.until) return discovery.list
  if (!background || !settings || now >= settings.until)
    settings = { until: now + 15000, connection: flint() }
  const list = readModels(settings.connection)
  discovery = { until: now + 1500, list }
  return list
}
async function readModels({ url, key }: ReturnType<typeof flint>) {
  try {
    const res = await fetch(url + "/models", {
      headers: { Authorization: "Bearer " + key },
      redirect: "error",
      signal: AbortSignal.timeout(1400),
    })
    if (!res.ok) return []
    const body = (await res.json()) as {
      data: {
        id: string
        context_length?: number
        max_model_len?: number
        vision?: boolean
        input_modalities?: string[]
        reasoning?: { thinks?: boolean; efforts?: string[]; default?: string }
      }[]
    }
    windows.clear()
    nonVisual.clear()
    reasoningMap.clear()
    reasoningDefaults.clear()
    for (const m of body.data) {
      if (m.vision === false || (Array.isArray(m.input_modalities) && !m.input_modalities.includes("image")))
        nonVisual.add(m.id)
      if (m.reasoning?.thinks) {
        const raw = Array.isArray(m.reasoning.efforts)
          ? m.reasoning.efforts.filter(
              (e): e is string => typeof e === "string" && ["low", "high", "xhigh"].includes(e),
            )
          : []
        const efforts = raw.length ? raw : ["high"]
        reasoningMap.set(m.id, efforts)
        const def =
          typeof m.reasoning.default === "string" && efforts.includes(m.reasoning.default)
            ? m.reasoning.default
            : efforts.includes("high")
              ? "high"
              : efforts[0]
        reasoningDefaults.set(m.id, def)
      }
      const limit = Math.min(
        ...[m.context_length, m.max_model_len].filter(
          (n): n is number => !!n && Number.isSafeInteger(n) && n > 0,
        ),
      )
      if (limit && Number.isSafeInteger(limit) && limit > 0) windows.set(m.id, limit)
    }
    return [
      ...new Set(
        body.data.map((m) => m.id).filter((m) => typeof m === "string" && m.trim() && m.length < 256),
      ),
    ]
  } catch {
    return []
  }
}
export async function services(routerSaved: boolean): Promise<Services> {
  const flint = await localModels()
  const reasoning = modelReasoning(flint)
  const reasoningDefault = modelReasoningDefaults(flint)
  return {
    flint,
    windows: modelWindows(flint),
    ...(reasoning ? { reasoning } : {}),
    ...(reasoningDefault ? { reasoningDefault } : {}),
    router: routerSaved || !!process.env.OPENROUTER_API_KEY,
    agents: Object.fromEntries(["codex", "claude", "agy"].map((e) => [e, !!binary(e as Engine)])),
  }
}
export interface Run {
  thread: Thread
  images?: Map<string, string>
  commands?: CommandSession
  contextLimit?: number
  worker?: WorkerMode
  budget?: ToolBudget
  working?: (active: string[]) => void
  browser?: BrowserCall
  project?: Project
  progress?: (meter: ContextMeter) => void
  compacted?: (result: Summary) => void
  character?: Character
  story?: Story
  cwd?: string
  excerpt?: string
  access?: Access
  thinkingEffort?: ThinkingEffort
  approve: (title: string, detail: string) => Promise<boolean>
  signal: AbortSignal
  text: (delta: string) => void
  thinking?: (delta: string) => void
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

function agentHistory(thread: Thread) {
  return thread.messages
    .slice(thread.checkpoint?.through ?? 0, -1)
    .map((line) => ({ ...line, text: turnText(line) }))
}

async function summarizeEarlier(
  request: Run,
  through: number,
  limit: number,
  used: number,
  target?: SummaryTarget,
  work = "",
) {
  const { thread, signal, project } = request
  request.progress?.({ used, limit, compacting: true })
  const result = await compactHistory(thread, through, target, signal, project, work)
  signal.throwIfAborted()
  thread.checkpoint = result.checkpoint
  request.compacted?.(result)
  request.activity(
    result.checkpoint.method === "model"
      ? "Summarized earlier work"
      : "Kept a shorter extract · summary model unavailable",
  )
}

export async function run(request: Run, cast: Character[] = []) {
  const { thread, signal } = request
  const { engine, model: id } = thread.choice
  // An edit uses the current manuscript, never an older, rejected model draft.
  const writing = thread.messages.at(-1)?.writing
  const agent = thread.app === "agent"
  const limit =
    request.contextLimit ?? contextBudget(engine, undefined, engine === "flint" ? windows.get(id) : undefined)
  const end = thread.messages.length - 2
  const memory = () => projectMemory(request.project)
  if (isCLI(engine)) {
    const used = historySize(thread, end + 1, memory())
    if (used >= threshold(limit) && end > (thread.checkpoint?.through ?? 0)) {
      await summarizeEarlier(request, cutoff(thread, end, limit), limit, used, await localSummary())
    }
    signal.throwIfAborted()
    request.progress?.({ used: historySize(thread, end + 1, memory()), limit })
    await runCLI(request, agentHistory(thread), background(memory(), thread.checkpoint))
    request.progress?.({ used: historySize(thread, thread.messages.length, memory()), limit })
    return
  }
  const local = engine === "flint"
  const connection = local
    ? flint()
    : {
        url: "https://openrouter.ai/api/v1",
        key: process.env.OPENROUTER_API_KEY || (await Bun.secrets.get(keySlot)),
      }
  const apiKey = connection.key
  if (!apiKey) throw Error("Add your OpenRouter key in Settings.")
  const budget = request.budget ?? { remaining: 160 }
  const project =
    thread.app === "agent" && request.cwd && request.access
      ? projectTools(request.cwd, {
          ...request,
          access: request.access,
          path,
          budget,
          textOnly: local && textOnly(id),
          delegate: request.worker ? undefined : subagents(request, run, budget),
        })
      : undefined
  const supportedEfforts = local ? reasoningMap.get(id) : undefined
  const model: Model<"openai-completions"> = {
    id,
    name: id,
    api: "openai-completions",
    provider: engine,
    baseUrl: connection.url,
    reasoning: !!supportedEfforts?.length,
    input:
      request.images?.size || (request.browser && !(local && textOnly(id))) ? ["text", "image"] : ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: limit,
    maxTokens: agent ? Math.min(project ? 16384 : 4096, Math.floor(limit / 4)) : 4096,
    compat: {
      supportsDeveloperRole: false,
      supportsStore: false,
      maxTokensField: "max_tokens",
      supportsReasoningEffort: false,
    },
  }
  const target = { url: connection.url, key: apiKey, local, model: id }
  const basePrompt = project?.systemPrompt ?? instructions(request.character, request.story, cast, writing)
  const overhead = agent ? estimate(JSON.stringify([basePrompt, project?.tools])) + 110 : 0
  if (agent) {
    const used = historySize(thread, end + 1, memory(), overhead)
    if (used >= threshold(limit) && end > (thread.checkpoint?.through ?? 0))
      await summarizeEarlier(request, cutoff(thread, end, limit), limit, used, target)
  }
  const turns = agent
    ? agentHistory(thread)
    : writing
      ? thread.messages.slice(-2, -1)
      : history(thread.messages)
  const context: Context = {
    systemPrompt: basePrompt,
    tools: project?.tools,
    messages: turns.map((line, i) => {
      const text =
        (agent ? line.text : turnText(line)) +
        (request.excerpt && i === turns.length - 1 ? "\n\nAttached selection:\n" + request.excerpt : "")
      if (line.role === "user") {
        const images = (line.images ?? []).flatMap((id) => {
          const url = request.images?.get(id)
          if (!url) return []
          return [
            {
              type: "image" as const,
              mimeType: url.slice(5, url.indexOf(";")),
              data: url.slice(url.indexOf(",") + 1),
            },
          ]
        })
        return {
          role: "user",
          content: images.length ? [{ type: "text" as const, text }, ...images] : text,
          timestamp: i,
        }
      }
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
  // Keep the model instructions and tool schemas stable across every pass.
  // Put memory in historical user content, never in the system instructions.
  const current = context.messages.at(-1)!
  function addBackground() {
    const notes = background(memory(), thread.checkpoint)
    if (notes) context.messages.unshift({ role: "user", content: notes, timestamp: 0 })
  }
  if (agent) {
    addBackground()
    request.progress?.({ used: contextSize(context), limit })
  }
  const { stream } = await import("@earendil-works/pi-ai/api/openai-completions")
  const loopGuard = project ? new LoopGuard() : undefined
  const deduper = project ? new ParagraphDeduper() : undefined
  const defaultEffort = local
    ? (reasoningDefaults.get(id) ?? (supportedEfforts?.includes("high") ? "high" : supportedEfforts?.[0]))
    : undefined
  const requestedEffort =
    local && supportedEfforts?.length
      ? request.thinkingEffort === "off"
        ? undefined
        : request.thinkingEffort && supportedEfforts.includes(request.thinkingEffort)
          ? request.thinkingEffort
          : defaultEffort
      : undefined
  const baseTemperature =
    local && project
      ? 0.4
      : project || writing?.mode === "edit"
        ? 0.2
        : request.story || request.character?.title
          ? 0.82
          : 0.7
  const generate = (maxTokens: number) => {
    const recovered = (loopGuard?.strikeCount ?? 0) > 0
    const activeEffort =
      requestedEffort ??
      (recovered && local && project && supportedEfforts?.includes("low") ? "low" : undefined)
    const salt = local && project ? (request.worker ? "w:" + thread.id : "t:" + thread.id) : undefined
    return stream(model, normalizeContext(context), {
      apiKey,
      signal,
      temperature: recovered ? Math.min(0.6, baseTemperature + 0.15) : baseTemperature,
      maxTokens,
      samplingParams: local
        ? {
            top_k: 64,
            top_p: 0.95,
            ...(project
              ? {
                  repetition_penalty: 1.05,
                  presence_penalty: recovered ? 0.4 : 0.2,
                }
              : {}),
            ...(salt ? { cache_salt: salt } : {}),
            ...(activeEffort ? { reasoning_effort: activeEffort } : {}),
            priority: request.worker ? "normal" : "foreground",
            chat_template_kwargs: { enable_thinking: !!activeEffort },
          }
        : undefined,
      fetch: ((input: RequestInfo | URL, init?: RequestInit) =>
        fetch(input, { ...init, redirect: "error" })) as typeof fetch,
    })
  }
  const retryable = /\b(429|502|503|529)\b|overloaded|temporarily unavailable|rate.?limit/i
  let needsBreak = false
  for (let round = 0; ; round++) {
    signal.throwIfAborted()
    let reply: AssistantMessage | undefined
    let emitted = false
    const available = limit - contextSize(context) - 128
    if (available < 256)
      throw Error(
        "The current request and latest results exceed the working budget. Use a smaller attachment or ask for a narrower step.",
      )
    const emitDelta = (delta: string) => {
      if (needsBreak) {
        request.text("\n\n")
        needsBreak = false
      }
      emitted = true
      request.text(delta)
    }
    const roundText = deduper?.startRound(emitDelta)
    for (let attempt = 0; ; attempt++) {
      let streamError: string | undefined
      for await (const ev of generate(Math.min(model.maxTokens, available))) {
        if (ev.type === "done") reply = ev.message
        if (ev.type === "thinking_delta" && ev.delta) request.thinking?.(ev.delta)
        if (ev.type === "text_delta" && ev.delta) {
          if (roundText) roundText.push(ev.delta)
          else emitDelta(ev.delta)
        }
        if (writing && ev.type === "done" && ev.reason === "length")
          throw Error("The response was cut off. Select a shorter passage and retry.")
        if (ev.type === "error") {
          streamError = (ev.error.errorMessage || "Generation failed.")
            .replaceAll(apiKey, "[hidden]")
            .slice(0, 450)
        }
      }
      if (!streamError) break
      if (!local && !emitted && attempt < 2 && retryable.test(streamError)) {
        const delay = (attempt + 1) * 750
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            signal.removeEventListener("abort", onAbort)
            resolve()
          }, delay)
          const onAbort = () => {
            clearTimeout(timer)
            reject(signal.reason)
          }
          signal.addEventListener("abort", onAbort, { once: true })
        })
        signal.throwIfAborted()
        continue
      }
      if (request.images?.size && /vision|image|multimodal/i.test(streamError))
        throw Error("The model rejected the image. Try a smaller screenshot or select a vision model.")
      throw Error(
        local && /connect|fetch failed/i.test(streamError)
          ? "Start Flint and load a model, then retry."
          : streamError,
      )
    }
    if (!project || !reply) {
      roundText?.finish(false)
      if (agent)
        request.progress?.({ used: historySize(thread, thread.messages.length, memory(), overhead), limit })
      return
    }
    if (reply.stopReason === "length")
      throw Error("The model hit its output limit. Incomplete tool calls were skipped. Try a smaller change.")
    const calls = reply.content.filter((part) => part.type === "toolCall")
    const textOutcome = roundText?.finish(calls.length > 0)
    if (textOutcome?.emitted) emitted = true
    if (!calls.length) {
      if (agent)
        request.progress?.({ used: historySize(thread, thread.messages.length, memory(), overhead), limit })
      return
    }
    if (!context.tools || calls.length > 16)
      throw Error("The model exceeded the tool limit. Review the changes before continuing.")
    if (emitted) needsBreak = true
    // Keep tool exchanges in this generation only. The thread stores the answer and activity labels.
    const batchStart = context.messages.length
    context.messages.push(reply)
    const batchResults: ToolResultMessage[] = []
    let failed = false
    for (let i = 0; i < calls.length;) {
      if (project.isReadOnly(calls[i])) {
        let j = i + 1
        while (j < calls.length && project.isReadOnly(calls[j])) j++
        const slice = calls.slice(i, j)
        const results: ToolResultMessage[] =
          slice.length === 1
            ? [await project.execute(slice[0], failed)]
            : await Promise.all(slice.map((call) => project.execute(call, failed)))
        for (const result of results) {
          failed ||= result.isError
          batchResults.push(result)
          context.messages.push(result)
        }
        i = j
        continue
      }
      const result = await project.execute(calls[i], failed)
      failed ||= result.isError
      batchResults.push(result)
      context.messages.push(result)
      if (project.denied) {
        if (needsBreak) {
          request.text("\n\n")
          needsBreak = false
        }
        request.text("Permission denied. Stopped this turn. Earlier changes, if any, remain on disk.")
        return
      }
      i++
    }
    let used = Math.max(
      contextSize(context),
      (reply.usage?.totalTokens || 0) + estimate(JSON.stringify(context.messages.slice(batchStart + 1))),
    )
    const firstTool = context.messages.indexOf(current) + 1
    if (
      limit >= 65536 &&
      used >= Math.floor(limit * 0.55) &&
      batchStart > firstTool &&
      pruneToolResults(context, firstTool, 3)
    ) {
      project.forgetLookups()
      used = contextSize(context)
    }
    if (used >= threshold(limit) && (batchStart > firstTool || end > (thread.checkpoint?.through ?? 0))) {
      const progress = toolProgress(context.messages.slice(firstTool, batchStart))
      const work = progress
        ? "Ongoing request (do not treat as completed): " +
          thread.messages[end].text.slice(0, 1800) +
          "\n" +
          progress
        : ""
      await summarizeEarlier(request, end, limit, used, target, work)
      context.messages = [current, ...context.messages.slice(batchStart)]
      addBackground()
      project.forgetLookups()
    }
    if (fitResults(context, context.messages.lastIndexOf(reply) + 1, threshold(limit))) {
      project.forgetLookups()
    }
    request.progress?.({ used: contextSize(context), limit })
    if (round >= 99 || project.exhausted) {
      context.tools = undefined
      context.messages.push({
        role: "user",
        content: "Tool budget reached. Summarize actual results and remaining work now.",
        timestamp: Date.now(),
      })
    } else if (loopGuard) {
      const action = loopGuard.record(calls, batchResults, !!textOutcome?.suppressed)
      if (action === "nudge") {
        request.activity("Loop detected · prompting strategy change")
        context.messages.push({
          role: "user",
          content:
            "Loop detected: you repeated the same tool call(s) with identical results three times without progress. Do not repeat the same calls or repeat earlier paragraphs. Change strategy (use a different tool, selector, or approach) or stop calling tools and report what you found and what is blocked.",
          timestamp: Date.now(),
        })
      } else if (action === "stop") {
        request.activity("Repeated loop · stopping tool calls")
        context.tools = undefined
        context.messages.push({
          role: "user",
          content:
            "Repeated loop detected again. Stop calling tools now and summarize your actual findings, what failed, and what remains.",
          timestamp: Date.now(),
        })
      }
    }
  }
}
