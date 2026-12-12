import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { randomBytes } from "node:crypto"
import { Library } from "./db"
import { Runner } from "./runner"
import { serve } from "./http"
import { HOST, PORT } from "../../packages/protocol"

process.umask(0o077)
const home = join(homedir(), ".latent")
mkdirSync(home, { recursive: true, mode: 0o700 })
const keyFile = join(home, "runner.key")
try {
  writeFileSync(keyFile, randomBytes(32).toString("hex"), { flag: "wx", mode: 0o600 })
} catch (e: any) {
  if (e.code !== "EEXIST") throw e
}
const key = readFileSync(keyFile, "utf8").trim()
if (!/^[\da-f]{64}$/.test(key)) throw Error("Invalid local key file.")
const dist = process.argv[2] ? resolve(process.argv[2]) : resolve(import.meta.dir, "../../dist")
// Bind first. A second desktop launch must never mark another runner's live jobs as interrupted.
const db = new Library(":memory:")
const runner = new Runner(db)
// A packaged runner can be tested alongside a live desktop session on a free loopback port.
const server = serve(runner, key, dist, process.argv[3] === "--ephemeral-port" ? 0 : PORT)
runner.db = new Library(join(home, "library.sqlite"))
process.on("exit", () => runner.commands.shutdown())
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
  process.once(signal, () => {
    runner.commands.shutdown()
    process.exit(0)
  })
}
db.close()
console.log("Latent Runner on http://" + HOST + ":" + server.port + " (loopback only)")
