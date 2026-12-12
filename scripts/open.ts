import { homedir } from "node:os"
import { createHmac } from "node:crypto"
import { PORT, HOST } from "../packages/protocol"
const secret = (await Bun.file(homedir() + "/.latent/runner.key").text()).trim()
const app = process.argv[2] || "chat"
if (!["chat", "scenes", "agent"].includes(app)) throw Error("Choose chat, scenes or agent.")
const url = "http://" + HOST + ":" + PORT
const challenge = crypto.randomUUID()
const r = await fetch(url + "/health?challenge=" + challenge, { redirect: "error" })
const proof = createHmac("sha256", secret)
  .update("latent-launch:" + challenge)
  .digest("hex")
if (!r.ok || ((await r.json()) as any).proof !== proof) throw Error("Start the local runner first.")
const res = await fetch(url + "/api/ticket", {
  method: "POST",
  headers: { Authorization: "Bearer " + secret, "Content-Type": "application/json" },
  body: "{}",
  redirect: "error",
})
if (!res.ok) throw Error("Failed to create a local browser session.")
const { key } = (await res.json()) as { key: string }
Bun.spawnSync(["/usr/bin/open", url + "/" + app + "#ticket=" + key])
