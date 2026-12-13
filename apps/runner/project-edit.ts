import { structuredPatch, formatPatch } from "diff"
import { basename, dirname, join } from "node:path"
import {
  chmodSync,
  linkSync,
  lstatSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"

// Only expected, actionable failures go back to the model. Never include host paths
// or filesystem exception details in a tool result.
export class ToolError extends Error {}

function lineOf(text: string, index: number) {
  let line = 1
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) line++
  return line
}

function matchTrimmedLines(before: string, match: string) {
  const eol = before.includes("\r\n") ? "\r\n" : "\n"
  const fileLines = before.split(eol)
  const targetLines = match.split(eol)
  if (!targetLines.length || targetLines.length > fileLines.length) return []
  const trimmedTarget = targetLines.map((l) => l.trimEnd())
  const hits: { start: number; end: number; line: number }[] = []
  let offset = 0
  const offsets: number[] = []
  for (const l of fileLines) {
    offsets.push(offset)
    offset += l.length + eol.length
  }
  for (let i = 0; i <= fileLines.length - targetLines.length; i++) {
    let ok = true
    for (let j = 0; j < targetLines.length; j++) {
      if (fileLines[i + j].trimEnd() !== trimmedTarget[j]) {
        ok = false
        break
      }
    }
    if (ok) {
      const last = i + targetLines.length - 1
      hits.push({
        start: offsets[i],
        end: offsets[last] + fileLines[last].length,
        line: i + 1,
      })
    }
  }
  return hits
}

function closestHint(before: string, oldText: string) {
  const anchor = oldText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length >= 4)
  if (!anchor) return ""
  const lines = before.split(/\r?\n/)
  const lower = anchor.toLowerCase()
  let best = -1
  let bestScore = 0
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim().toLowerCase()
    if (!t) continue
    if (t === lower || t.includes(lower) || lower.includes(t)) {
      best = i
      bestScore = 1
      break
    }
    const words = lower.split(/\W+/).filter((w) => w.length >= 3)
    if (!words.length) continue
    let hits = 0
    for (const w of words) if (t.includes(w)) hits++
    const score = hits / words.length
    if (score >= 0.5 && score > bestScore) {
      bestScore = score
      best = i
    }
  }
  if (best < 0) return ""
  const from = Math.max(0, best - 1)
  const to = Math.min(lines.length, best + 3)
  const excerpt = lines
    .slice(from, to)
    .map((l, idx) => `${from + idx + 1}: ${l.slice(0, 140)}`)
    .join("\n")
  return `\nClosest text near line ${best + 1}:\n${excerpt}`
}

function applySingleReplacement(current: string, args: Record<string, unknown>, crlf: boolean) {
  if (typeof args.old_text !== "string" || !args.old_text || typeof args.new_text !== "string")
    throw new ToolError("Provide a nonempty old_text and the new_text.")
  if (args.replace_all !== undefined && typeof args.replace_all !== "boolean")
    throw new ToolError("replace_all must be true or false.")
  const replaceAll = args.replace_all === true
  const normalize = (text: string) => (crlf ? text.replace(/\r?\n/g, "\r\n") : text)
  const match = normalize(args.old_text)
  const replacement = normalize(args.new_text)
  const index = current.indexOf(match)
  if (index >= 0) {
    if (replaceAll) return current.split(match).join(replacement)
    const second = current.indexOf(match, index + 1)
    if (second >= 0) {
      const lines = [lineOf(current, index), lineOf(current, second)]
      let pos = second
      let count = 2
      while ((pos = current.indexOf(match, pos + 1)) >= 0) {
        count++
        if (lines.length < 6) lines.push(lineOf(current, pos))
      }
      throw new ToolError(
        `Multiple matches (${count} occurrences at lines ${lines.join(", ")}${count > lines.length ? ", …" : ""}). Include surrounding lines for a unique edit, or set replace_all: true.`,
      )
    }
    return current.slice(0, index) + replacement + current.slice(index + match.length)
  }
  const trimmed = matchTrimmedLines(current, match)
  if (!trimmed.length)
    throw new ToolError(
      "Text not found. Read the current file and match the exact text." + closestHint(current, args.old_text),
    )
  if (!replaceAll && trimmed.length > 1) {
    const lines = trimmed.slice(0, 6).map((h) => h.line)
    throw new ToolError(
      `Multiple matches (${trimmed.length} occurrences at lines ${lines.join(", ")}${trimmed.length > 6 ? ", …" : ""}). Include surrounding lines for a unique edit, or set replace_all: true.`,
    )
  }
  let out = current
  for (let i = trimmed.length - 1; i >= 0; i--) {
    const hit = trimmed[i]
    out = out.slice(0, hit.start) + replacement + out.slice(hit.end)
  }
  return out
}

export function editPlan(path: string, original: string | undefined, args: Record<string, unknown>) {
  const creating = original === undefined
  const before = original ?? ""
  let after: string
  if (creating) {
    if (typeof args.content !== "string") throw new ToolError("Provide the complete content of the new file.")
    after = args.content
  } else {
    const crlf = before.includes("\r\n")
    if (args.edits !== undefined) {
      if (
        !Array.isArray(args.edits) ||
        !args.edits.length ||
        args.edits.length > 20 ||
        args.edits.some((item) => !item || typeof item !== "object" || Array.isArray(item))
      )
        throw new ToolError("Provide 1 to 20 edit objects in edits.")
      let current = before
      for (let i = 0; i < args.edits.length; i++) {
        try {
          current = applySingleReplacement(current, args.edits[i] as Record<string, unknown>, crlf)
        } catch (err) {
          if (err instanceof ToolError)
            throw new ToolError(`Edit ${i + 1} of ${args.edits.length} failed: ${err.message}`)
          throw err
        }
      }
      after = current
    } else {
      after = applySingleReplacement(before, args, crlf)
    }
    if (before === after) throw new ToolError("No change. The requested text is already present.")
  }
  if (after.includes("\0") || Buffer.byteLength(after) > 512 * 1024)
    throw new ToolError("Use a UTF-8 text file up to 512 KiB.")
  const diff = structuredPatch("a/" + path, "b/" + path, before, after, "", "", { context: 3, timeout: 150 })
  if (!diff) throw new ToolError("This diff is too large. Use smaller targeted edits.")
  const body = formatPatch(diff)
  if (body.length > 100000) throw new ToolError("This diff is too large to review. Split the change.")
  let plus = 0,
    minus = 0
  for (const hunk of diff.hunks)
    for (const line of hunk.lines) {
      if (line.startsWith("+")) plus++
      if (line.startsWith("-")) minus++
    }
  return {
    before,
    after,
    creating,
    body,
    label: (creating ? "Created " : "Edited ") + path + "  +" + plus + " −" + minus,
  }
}

// Prepare a sibling file with private permissions. No await between rechecking
// the target and committing. A competing creation always wins over our write.
export function applyEdit(
  file: string,
  plan: ReturnType<typeof editPlan> | { creating: true; after: Uint8Array },
) {
  const dir = dirname(file)
  if (realpathSync(dir) !== dir) throw new ToolError("Parent folder changed. Inspect the project again.")
  const temp = join(dir, ".latent-" + crypto.randomUUID())
  let staged = false
  try {
    writeFileSync(temp, plan.after, { flag: "wx", mode: 0o600 })
    staged = true
    if (plan.creating) {
      linkSync(temp, file)
    } else {
      const stat = lstatSync(file)
      if (
        !stat.isFile() ||
        stat.nlink !== 1 ||
        stat.size !== Buffer.byteLength(plan.before) ||
        realpathSync(file) !== file ||
        readFileSync(file, "utf8") !== plan.before
      )
        throw new ToolError("File changed while awaiting approval. Read it again before editing.")
      chmodSync(temp, stat.mode & 0o777)
      renameSync(temp, file)
      staged = false
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST")
      throw new ToolError(basename(file) + " already exists. Read it and use edit_file instead.")
    throw err
  } finally {
    if (staged) unlinkSync(temp)
  }
}
