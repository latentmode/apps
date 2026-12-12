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

export function editPlan(path: string, original: string | undefined, args: Record<string, unknown>) {
  const creating = original === undefined
  const before = original ?? ""
  let after: string
  if (creating) {
    if (typeof args.content !== "string") throw new ToolError("Provide the complete content of the new file.")
    after = args.content
  } else {
    if (typeof args.old_text !== "string" || !args.old_text || typeof args.new_text !== "string")
      throw new ToolError("Provide a nonempty old_text and the new_text.")
    const normalize = (text: string) => (before.includes("\r\n") ? text.replace(/\r?\n/g, "\r\n") : text)
    const match = normalize(args.old_text)
    const index = before.indexOf(match)
    if (index < 0) throw new ToolError("Text not found. Read the current file and match the exact text.")
    if (before.indexOf(match, index + 1) >= 0)
      throw new ToolError("Multiple matches. Include surrounding lines for a unique edit.")
    after = before.slice(0, index) + normalize(args.new_text) + before.slice(index + match.length)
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
