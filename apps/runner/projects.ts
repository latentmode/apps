import { existsSync, lstatSync, realpathSync, statSync } from "node:fs"
import { basename, isAbsolute, join, resolve } from "node:path"
import { homedir } from "node:os"
import { uid, type Project } from "../../packages/protocol"

export function project(input: string, root = homedir()): Project {
  if (typeof input !== "string" || !input.trim()) throw Error("Choose an existing folder.")
  const requested = input.replace(/^~\//, root + "/")
  if (!isAbsolute(requested)) throw Error("Use the full path to the project folder.")
  let path: string
  try {
    path = realpathSync(requested)
  } catch {
    throw Error("Can’t open this folder. Check the path and permissions.")
  }
  if (!statSync(path).isDirectory() || path === "/" || path === realpathSync(root))
    throw Error("Choose a specific project folder.")
  return { kind: "project", id: uid(), title: basename(path), updated: 0, path }
}

export function checkedPath(p: Project) {
  if (realpathSync(p.path) !== p.path || !lstatSync(p.path).isDirectory())
    throw Error("Project location changed. Reopen the folder.")
  return p.path
}

// A worktree can have a .git file. Don't scan or run Git in a parent folder.
export function hasGit(cwd: string) {
  return existsSync(join(cwd, ".git")) && !!Bun.which("git")
}

export async function changes(p: Project) {
  const cwd = checkedPath(p)
  const unavailable = { status: "Git changes aren’t available for this folder.", diff: "" }
  if (!hasGit(cwd)) return unavailable
  async function git(args: string[]) {
    const proc = Bun.spawn(
      ["git", "--no-pager", "--no-optional-locks", "-c", "core.fsmonitor=false", ...args],
      { cwd, stdout: "pipe", stderr: "ignore", stdin: "ignore" },
    )
    const t = setTimeout(() => proc.kill(), 5000)
    let out = ""
    try {
      const decoder = new TextDecoder()
      for await (const bytes of proc.stdout) {
        out += decoder.decode(bytes, { stream: true })
        if (out.length > 140000) {
          proc.kill()
          return out.slice(0, 140000) + "\n… preview truncated"
        }
      }
      if (await proc.exited) return ""
      return out + decoder.decode()
    } finally {
      clearTimeout(t)
    }
  }
  const gitRoot = (await git(["rev-parse", "--show-toplevel"])).trim()
  if (!gitRoot || resolve(gitRoot) !== cwd) return unavailable
  const status = await git(["status", "--short", "--untracked-files=normal"])
  const args = ["diff", "--no-color", "--no-ext-diff", "--no-textconv"]
  const diff =
    (await git([...args, "HEAD", "--", "."])) ||
    (await git([...args, "--cached", "--", "."])) ||
    (await git([...args, "--", "."]))
  return { status: status || "No changes in this project.", diff }
}
