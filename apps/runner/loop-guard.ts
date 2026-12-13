import { createHash } from "node:crypto"
import type { ToolCall, ToolResultMessage } from "@earendil-works/pi-ai"

const mutatingBrowserActions = new Set([
  "tabs.open",
  "tabs.close",
  "navigate",
  "back",
  "forward",
  "reload",
  "click",
  "fill",
  "press",
  "scroll",
])

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue)
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = stableValue((value as Record<string, unknown>)[key])
    }
    return out
  }
  return value
}

function fingerprint(call: ToolCall, result: ToolResultMessage) {
  const text = result.content
    .map((part) => (part.type === "text" ? part.text : `[image:${part.mimeType}:${part.data.length}]`))
    .join("\n")
  return createHash("sha256")
    .update(call.name)
    .update("\0")
    .update(JSON.stringify(stableValue(call.arguments)))
    .update("\0")
    .update(result.isError ? "1" : "0")
    .update("\0")
    .update(text)
    .digest("hex")
    .slice(0, 16)
}

function isStateChange(call: ToolCall, result: ToolResultMessage) {
  if (result.isError) return false
  if (call.name === "write_file" || call.name === "edit_file" || call.name === "download_file") return true
  if (call.name === "subagent" && call.arguments?.mode === "work") return true
  if (call.name === "browser") {
    const action = call.arguments?.action
    return typeof action === "string" && mutatingBrowserActions.has(action)
  }
  return false
}

/**
 * Detects both single-call repetition and multi-call cycles (length 1–6)
 * that produce identical tool results without intervening state changes.
 */
export class LoopGuard {
  private trace: string[] = []
  private strikes = 0
  private dupParagraphStreak = 0

  get strikeCount() {
    return this.strikes
  }

  record(
    calls: ToolCall[],
    results: ToolResultMessage[],
    duplicateParagraph = false,
  ): "ok" | "nudge" | "stop" {
    let changed = false
    for (let i = 0; i < calls.length; i++) {
      const call = calls[i]
      const result = results[i]
      if (!result) continue
      if (isStateChange(call, result)) {
        changed = true
        this.trace = []
        continue
      }
      this.trace.push(fingerprint(call, result))
      if (this.trace.length > 48) this.trace.shift()
    }
    if (changed) {
      this.dupParagraphStreak = 0
      return "ok"
    }
    if (duplicateParagraph) this.dupParagraphStreak++
    else this.dupParagraphStreak = 0

    if (!this.hasLoop() && this.dupParagraphStreak < 2) return "ok"
    this.strikes++
    this.trace = []
    this.dupParagraphStreak = 0
    return this.strikes === 1 ? "nudge" : "stop"
  }

  private hasLoop() {
    const n = this.trace.length
    if (n < 3) return false
    // 1) Detect 3 consecutive identical cycles of length p (1..6),
    // e.g. [A, B, C, A, B, C, A, B, C].
    const maxPeriod = Math.min(6, Math.floor(n / 3))
    for (let p = 1; p <= maxPeriod; p++) {
      let match = true
      for (let k = 0; k < p; k++) {
        const a = this.trace[n - 1 - k]
        const b = this.trace[n - 1 - p - k]
        const c = this.trace[n - 1 - 2 * p - k]
        if (a !== b || b !== c) {
          match = false
          break
        }
      }
      if (match) return true
    }
    // 2) Detect the latest identical (call, result) appearing 3+ times
    // within the recent non-mutating window (last 18 calls).
    const latest = this.trace[n - 1]
    let count = 0
    for (let i = Math.max(0, n - 18); i < n; i++) {
      if (this.trace[i] === latest) count++
    }
    return count >= 3
  }
}

function normalizeParagraph(text: string) {
  return text.replace(/\s+/g, " ").trim().toLowerCase()
}

/**
 * Suppresses repeated progress paragraphs across tool rounds while preserving
 * real-time streaming as soon as incoming text diverges from seen paragraphs.
 */
export class ParagraphDeduper {
  private seen: string[] = []
  private seenSet = new Set<string>()
  private emittedAny = false

  startRound(emit: (delta: string) => void) {
    let buffer = ""
    let passthrough = this.seen.length === 0
    let emittedInRound = false
    let roundRaw = ""

    const flush = () => {
      if (!buffer) return
      emit(buffer)
      emittedInRound = true
      this.emittedAny = true
      buffer = ""
    }

    const isDuplicateText = (text: string) => {
      const norm = normalizeParagraph(text)
      return (
        norm.length >= 40 &&
        (this.seenSet.has(norm) ||
          this.seen.some((prev) => prev.startsWith(norm) && norm.length >= Math.min(80, prev.length * 0.8)))
      )
    }

    const matchesSeenPrefix = (candidate: string) => {
      const norm = normalizeParagraph(candidate)
      if (!norm) return true
      return this.seen.some((prev) => prev.startsWith(norm))
    }

    let suppressedAny = false

    return {
      push: (delta: string) => {
        if (!delta) return
        roundRaw += delta
        if (passthrough) {
          emit(delta)
          emittedInRound = true
          this.emittedAny = true
          return
        }
        buffer += delta
        // If a completed paragraph boundary arrived while buffering, check that paragraph independently.
        while (!passthrough) {
          const split = buffer.match(/\n{2,}/)
          if (!split || split.index === undefined) break
          const head = buffer.slice(0, split.index)
          const rest = buffer.slice(split.index + split[0].length)
          if (isDuplicateText(head)) {
            suppressedAny = true
            buffer = rest
            continue
          }
          passthrough = true
          flush()
          return
        }
        if (!passthrough && !matchesSeenPrefix(buffer)) {
          passthrough = true
          flush()
        }
      },
      finish: (hasToolCalls: boolean) => {
        let suppressed = suppressedAny
        if (!passthrough && buffer) {
          if (isDuplicateText(buffer) && (hasToolCalls || this.emittedAny)) {
            suppressed = true
            buffer = ""
          } else {
            passthrough = true
            flush()
          }
        }
        if (roundRaw.trim()) {
          for (const part of roundRaw.split(/\n{2,}/)) {
            const norm = normalizeParagraph(part)
            if (norm.length >= 40 && !this.seenSet.has(norm)) {
              this.seenSet.add(norm)
              this.seen.push(norm)
              if (this.seen.length > 24) {
                const oldest = this.seen.shift()!
                this.seenSet.delete(oldest)
              }
            }
          }
        }
        return { emitted: emittedInRound, suppressed }
      },
    }
  }
}
