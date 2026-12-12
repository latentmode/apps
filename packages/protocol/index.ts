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
export type Approval = { id: string; title: string; detail: string }
export type Choice = { engine: Engine; model: string }
export type Services = { flint: string[]; router: boolean; agents: Partial<Record<Engine, boolean>> }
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
export type Project = Entry & { kind: "project"; path: string }
export type Line = {
  writing?: Writing
  role: "user" | "assistant"
  text: string
  badge?: string
  activity?: string[]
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
}
export type Item = Project | Thread | Story | Character
export type Send = {
  writing?: Writing
  thread?: string
  app: Surface
  project?: string
  character?: string
  story?: string
  choice: Choice
  prompt: string
  access?: Access
  excerpt?: string
  fork?: number
}
export type Snapshot = { items: Item[]; services: Services }
export const uid = () => crypto.randomUUID()
export const isCLI = (e: Engine) => e === "codex" || e === "claude" || e === "agy"
export function words(text: string) {
  return text.match(/\S+/g)?.length ?? 0
}
