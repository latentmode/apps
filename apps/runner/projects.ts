import { lstatSync, mkdirSync, realpathSync, statSync } from "node:fs"
import { basename, isAbsolute, join, resolve } from "node:path"
import { homedir } from "node:os"
import { uid, type Project } from "../../packages/protocol"

export function project(input: string, create: boolean, root = homedir()): Project {
  if (!input?.trim()) throw Error("Choose a folder or enter a project name.")
  let path = input.trim().replace(/^~\//, root + "/")
  if (create) {
    if (!/^[\p{L}\p{N}][\p{L}\p{N} _.()-]{0,89}$/u.test(path))
      throw Error("Use a simple project name without slashes.")
    const base = join(root, "Work", "Latent Projects")
    mkdirSync(base, { recursive: true })
    path = join(base, path)
    try {
      mkdirSync(path)
    } catch {
      throw Error("Cannot create this project. If it already exists, open its folder.")
    }
  }
  if (!isAbsolute(path)) throw Error("Use the full path to the project folder.")
  path = realpathSync(path)
  if (!statSync(path).isDirectory() || path === "/" || path === root)
    throw Error("Choose a specific project folder.")
  if (create) {
    const p = Bun.spawnSync(["git", "init", "-b", "main"], { cwd: path, stderr: "pipe" })
    if (p.exitCode !== 0)
      throw Error("Created the folder but git init failed. Check Git, then open the existing folder.")
  }
  return { kind: "project", id: uid(), title: basename(path), updated: 0, path }
}

export function checkedPath(p: Project) {
  if (realpathSync(p.path) !== p.path || !lstatSync(p.path).isDirectory())
    throw Error("Project location changed. Reopen the folder.")
  return p.path
}
export async function changes(p: Project) {
  const cwd = checkedPath(p)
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
  if (!gitRoot || resolve(gitRoot) !== cwd)
    return { status: "Open a Git repository root to review changes.", diff: "" }
  const status = await git(["status", "--short", "--untracked-files=normal"])
  const args = ["diff", "--no-color", "--no-ext-diff", "--no-textconv"]
  const diff =
    (await git([...args, "HEAD", "--", "."])) ||
    (await git([...args, "--cached", "--", "."])) ||
    (await git([...args, "--", "."]))
  return { status: status || "No changes in this project.", diff }
}
