import type { Story, Line } from "./index"

export type Writing = {
  base: number
  mode: "edit" | "selection" | "continue" | "write"
  start?: number
  end?: number
}
export type RevisionKind = Writing["mode"] | "created" | "baseline" | "manual" | "restore"
export type Revision = { version: number; kind: RevisionKind; detail: string; words: number }
export type Comparison = { before: Story | null; after: Story }

export function validateWriting(story: Story, op: Writing): Writing {
  if (op.base !== story.updated) throw Error("The manuscript has changed. Request a fresh edit.")
  const { base, mode, start, end } = op
  if (mode === "selection") {
    if (
      typeof start !== "number" ||
      typeof end !== "number" ||
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      start >= end ||
      end > story.text.length ||
      !story.text.slice(start, end).trim()
    )
      throw Error("Select a passage to revise.")
    return { base, mode, start, end }
  }
  if (mode !== "continue" && mode !== "edit" && mode !== "write") throw Error("Unknown writing action.")
  if (mode === "write" && story.text.trim()) throw Error("Use Edit on an existing manuscript.")
  return { base, mode }
}

// Every replacement addresses the same immutable source. Never guess at a
// near match or interpret a failed edit as a request to append.
export function patchText(source: string, answer: string) {
  const json = answer.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, "$1")
  let parsed
  try {
    parsed = JSON.parse(json)
  } catch {
    throw Error("The model didn’t return an edit. Retry or select a passage.")
  }
  const edits = parsed?.edits
  if (!Array.isArray(edits) || edits.length > 256) throw Error("Invalid list of changes. Try a smaller edit.")
  const spans: { start: number; end: number; text: string }[] = []
  let size = source.length
  for (const edit of edits) {
    if (
      typeof edit?.find !== "string" ||
      !edit.find.trim() ||
      typeof edit.replace !== "string" ||
      (edit.all !== undefined && typeof edit.all !== "boolean")
    )
      throw Error("Expected an exact passage and its replacement.")
    const { find, replace, all } = edit
    let position = source.indexOf(find)
    if (position < 0) throw Error("The quoted passage didn’t match. Select it and try again.")
    if (!all && source.indexOf(find, position + 1) >= 0)
      throw Error("That passage occurs more than once. Select the one to change.")
    while (position >= 0) {
      spans.push({ start: position, end: position + find.length, text: replace })
      size += replace.length - find.length
      if (size > 800000 || spans.length > 20000) throw Error("This edit is too large. Try a smaller passage.")
      if (!all) break
      position = source.indexOf(find, position + find.length)
    }
  }
  spans.sort((a, b) => a.start - b.start)
  let cursor = 0
  const result: string[] = []
  for (const span of spans) {
    if (span.start < cursor) throw Error("The edits overlap. Try one change at a time.")
    result.push(source.slice(cursor, span.start), span.text)
    cursor = span.end
  }
  return result.join("") + source.slice(cursor)
}

export function proposedText(story: Story, line: Line) {
  if (line.status !== "done" || line.error || !line.writing || !line.text.trim())
    throw Error("There’s no completed edit to apply.")
  const op = validateWriting(story, line.writing)
  const original = story.text,
    reply = line.text.replace(/\r\n?/g, "\n").trim()
  let result: string
  if (op.mode === "edit") result = patchText(original, reply)
  else if (op.mode === "selection") {
    const start = op.start!,
      end = op.end!,
      old = original.slice(start, end)
    result =
      original.slice(0, start) + old.match(/^\s*/u)![0] + reply + old.match(/\s*$/u)![0] + original.slice(end)
  } else if (op.mode === "continue") {
    result =
      original +
      (original.trim() ? (original.endsWith("\n\n") ? "" : original.endsWith("\n") ? "\n" : "\n\n") : "") +
      reply
  } else result = reply
  if (original === result) throw Error("The model proposed no changes.")
  if (result.length > 800000) throw Error("The revised manuscript is too long.")
  return result
}
