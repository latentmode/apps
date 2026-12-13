import type { Writing } from "./manuscript"
export const PORT = 3300
export const HOST = "127.0.0.1"
export const surfaces = ["chat", "scenes", "agent"] as const
export type Surface = (typeof surfaces)[number]
export const engines = ["flint", "openrouter", "codex", "claude", "agy"] as const
export type Engine = (typeof engines)[number]
export const names: Record<Engine, string> = {
  flint: "Flint",
  openrouter: "OpenRouter",
  codex: "Codex",
  claude: "Claude Code",
  agy: "Antigravity",
}
export const accessModes = ["full", "auto", "ask"] as const
export type Access = (typeof accessModes)[number]
export const thinkingEfforts = ["off", "low", "high", "xhigh"] as const
export type ThinkingEffort = (typeof thinkingEfforts)[number]
export type Approval = { id: string; title: string; detail: string }
export type Choice = { engine: Engine; model: string }
export type ModelLimits = {
  windows?: Record<string, number>
  budgets?: Record<string, number>
  reasoning?: Record<string, string[]>
  reasoningDefault?: Record<string, string>
}
export type Services = ModelLimits & {
  flint: string[]
  router: boolean
  agents: Partial<Record<Engine, boolean>>
}
export type Entry = { id: string; title: string; updated: number }
export type Character = Entry & {
  kind: "character"
  bio: string
  voice: string
  scenario: string
  greeting: string
  color: number
  portrait: string
}
export type Story = Entry & { kind: "story"; text: string; notes: string; cast: string[] }
export type Project = Entry & {
  kind: "project"
  path: string
  notes?: string
  learned?: string
  pauseLearning?: boolean
}
export type Checkpoint = {
  text: string
  through: number
  count: number
  method: "model" | "extract"
  engine: Engine
  toolContext: boolean
  updated: number
}
export type ContextMeter = { used: number; limit: number; compacting?: boolean }
export const modelKey = ({ engine, model }: Choice) => engine + "/" + model
export const minBudget = 4096
export const maxBudget = 2097152
export function contextBudget(engine: Engine, requested?: number, advertised?: number) {
  if (isCLI(engine)) return 12000
  const auto = advertised ? 131072 : 32768
  return Math.min(requested ?? auto, advertised ?? maxBudget, maxBudget)
}
export function workingLimit(choice: Choice, services: ModelLimits) {
  return contextBudget(
    choice.engine,
    services.budgets?.[modelKey(choice)],
    choice.engine === "flint" ? services.windows?.[choice.model] : undefined,
  )
}
export const compactRatio = 0.75
export type WebSource = { title: string; url: string }
export type BackgroundProcess = {
  id: string
  command: string
  addresses: string[]
  running: boolean
  status: string
  output: string
}
export type ToolDetail = {
  processId?: string
  kind: "patch" | "command" | "web" | "subagent"
  body: string
  sources?: WebSource[]
}
export type BrowserCommand = {
  id: string
  action: string
  tabID?: string
  documentID?: string
  url?: string
  script?: string
  selector?: string
  value?: string
  format?: string
  offset?: string
}
export type ToolStep = { id: string; label: string; kind: ToolDetail["kind"]; processId?: string }
export type TextAttachment = { name: string; text: string }
export const maxFiles = 8
export const textLimit = 120000
export type Line = {
  files?: TextAttachment[]
  images?: string[]
  imageModel?: string
  turn?: string
  fallback?: { requested: string; used: string }
  writing?: Writing
  role: "user" | "assistant"
  text: string
  thinking?: string
  badge?: string
  activity?: (string | ToolStep)[]
  activityOffsets?: number[]
  working?: string[]
  permissionDenied?: boolean
  status?: "running" | "stopped" | "error" | "done"
  error?: string
}
export type Thread = Entry & {
  kind: "thread"
  approval?: Approval
  app: Surface
  project?: string
  character?: string
  story?: string
  messages: Line[]
  choice: Choice
  checkpoint?: Checkpoint
  meter?: ContextMeter
}
// The active reply is append-only. A new turn gets a fresh ID, even on the same thread.
export type ReplyCursor = {
  id: string
  browser?: string
  updated?: number
  turn?: string
  offset?: number
  thinkingOffset?: number
  checkpoint?: number
}
export type ReplyUpdate = {
  kind: "update"
  command?: BrowserCommand
  id: string
  updated: number
  approval?: Approval
  line: Line
  checkpoint?: Checkpoint
  meter?: ContextMeter
}
export function cursor(t: Thread): ReplyCursor {
  const last = t.messages.at(-1)
  return last?.turn
    ? {
        id: t.id,
        updated: t.updated,
        turn: last.turn,
        offset: last.text.length,
        thinkingOffset: last.thinking?.length ?? 0,
        checkpoint: t.checkpoint?.count,
      }
    : { id: t.id }
}
export function mergeReply(t: Thread, result: ReplyUpdate | Thread): Thread {
  if (result.kind === "thread") return result
  const last = t.messages.at(-1)!
  if (t.id !== result.id || !last.turn || last.turn !== result.line.turn)
    throw Error("Reply changed. Reload this task.")
  if (result.updated <= t.updated) return t
  const thinking =
    last.thinking || result.line.thinking ? (last.thinking ?? "") + (result.line.thinking ?? "") : undefined
  const tail = { ...result.line, text: last.text + result.line.text, ...(thinking ? { thinking } : {}) }
  return {
    ...t,
    updated: result.updated,
    approval: result.approval,
    checkpoint: result.checkpoint ?? t.checkpoint,
    meter: result.meter,
    messages: [...t.messages.slice(0, -1), tail],
  }
}

export type Item = Project | Thread | Story | Character
export type Send = {
  files?: TextAttachment[]
  images?: string[]
  browser?: string
  writing?: Writing
  thread?: string
  app: Surface
  project?: string
  character?: string
  story?: string
  choice: Choice
  prompt: string
  access?: Access
  thinking?: ThinkingEffort
  shareProject?: boolean
  excerpt?: string
  fork?: number
}
export type Snapshot = { items: Item[]; services: Services }
export const uid = () => crypto.randomUUID()
export const maxImages = 4
export const imageLimit = 1_900_000
export const imageTokens = 1600
export const isCLI = (e: Engine) => e === "codex" || e === "claude" || e === "agy"
export function words(text: string) {
  return text.match(/\S+/g)?.length ?? 0
}
