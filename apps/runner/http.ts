import { join } from "node:path"
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import pkg from "../../package.json"
import { HOST } from "../../packages/protocol"
import { Runner, providerStatus, setKey } from "./runner"
import { localModels, modelReasoning, modelReasoningDefaults, modelWindows } from "./providers"

function equal(x: string, y: string) {
  const a = Buffer.from(x),
    b = Buffer.from(y)
  return a.length === b.length && timingSafeEqual(a, b)
}
const headers = {
  "Content-Security-Policy":
    "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
  "Cross-Origin-Resource-Policy": "same-origin",
}
const json = (data: unknown, status = 200) => Response.json(data, { headers, status })
export function serve(runner: Runner, token: string, dist: string, port: number) {
  const tickets = new Map<string, number>()
  return Bun.serve({
    hostname: HOST,
    port,
    development: false,
    maxRequestBodySize: 9_000_000,
    async fetch(req, server) {
      const expected = HOST + ":" + server.port
      const origin = req.headers.get("origin")
      if (req.headers.get("host") !== expected || (origin && origin !== "http://" + expected))
        return json({ error: "Local requests only" }, 403)
      const path = new URL(req.url).pathname
      if (req.method === "GET") {
        if (path === "/health") {
          const challenge = new URL(req.url).searchParams.get("challenge") || ""
          if (!/^[a-zA-Z0-9-]{32,64}$/.test(challenge))
            return json({ runner: "latent", version: 1, appVersion: pkg.version })
          return json({
            runner: "latent",
            appVersion: pkg.version,
            proof: createHmac("sha256", token)
              .update("latent-launch:" + challenge)
              .digest("hex"),
          })
        }
        const name = /^\/(chat|agent|scenes)?\/?$/.test(path)
          ? "index.html"
          : /^\/(assets\/[\w.-]+|latent\.svg)$/.test(path)
            ? path.slice(1)
            : ""
        if (name) {
          const file = Bun.file(join(dist, name))
          if (await file.exists())
            return new Response(file, { headers: { ...headers, "Content-Type": file.type } })
        }
        return json({ error: "Not found" }, 404)
      }
      if (req.method === "POST" && path === "/api/redeem") {
        const ticket = req.headers.get("authorization") || ""
        const expires = tickets.get(ticket)
        tickets.delete(ticket)
        if (!expires || expires < Date.now()) return json({ error: "Reopen the browser from Latent." }, 401)
        return json({ token })
      }
      if (req.method !== "POST" || !equal(req.headers.get("authorization") || "", "Bearer " + token))
        return json({ error: "Open Latent from this Mac to reconnect." }, 401)
      if (req.headers.get("content-type") !== "application/json") return json({ error: "JSON required" }, 415)
      try {
        const data = (await req.json()) as any
        switch (path) {
          case "/api/ticket": {
            const key = randomBytes(32).toString("hex")
            for (const [k, expiry] of tickets) if (expiry < Date.now()) tickets.delete(k)
            tickets.set("Ticket " + key, Date.now() + 30000)
            return json({ key })
          }
          case "/api/state":
            return json({
              items: runner.items(data.app),
              services: { ...(await providerStatus()), budgets: runner.db.budgets() },
            })
          case "/api/models": {
            const flint = data?.localOnly === true ? await localModels(true) : undefined
            const reasoning = flint ? modelReasoning(flint) : undefined
            const reasoningDefault = flint ? modelReasoningDefaults(flint) : undefined
            const providers = flint
              ? {
                  flint,
                  windows: modelWindows(flint),
                  ...(reasoning ? { reasoning } : {}),
                  ...(reasoningDefault ? { reasoningDefault } : {}),
                }
              : await providerStatus()
            return json({ ...providers, budgets: runner.db.budgets() })
          }
          case "/api/shutdown": {
            if (runner.active.size > 0) return json({ ok: false, busy: true })
            setTimeout(() => {
              runner.commands.shutdown()
              server.stop(true)
              process.exit(0)
            }, 30)
            return json({ ok: true })
          }
          case "/api/model-budgets":
            return json(runner.configureBudgets(data.changes))
          case "/api/router":
            return json({ ...(await setKey(data.key)), budgets: runner.db.budgets() })
          case "/api/send":
            return json(await runner.begin(data))
          case "/api/image":
            return json(runner.db.image(data.id) ?? null)
          case "/api/poll":
            return json(runner.poll(data))
          case "/api/browser-result":
            return json({ accepted: runner.browser.respond(data) })
          case "/api/permission":
            return json(runner.decide(data.id, data.requestId, data.allow))
          case "/api/tool-detail":
            return json(runner.preview(data.id))
          case "/api/processes":
            return json(
              runner.commands
                .list(data.thread)
                .map(({ output, ...job }) => (job.id === data.logs ? { ...job, output } : job)),
            )
          case "/api/process-stop":
            await runner.commands.stop(data.thread, data.id)
            return json({ ok: true })
          case "/api/compact":
            server.timeout(req, 120)
            return json(await runner.compact(data.id, data.updated))
          case "/api/project-memory":
            return json(
              runner.saveMemory(data.id, data.updated, data.notes, data.learned, data.pauseLearning),
            )
          case "/api/stop":
            runner.active.get(data.id)?.abort()
            return json({ ok: true })
          case "/api/project":
            if (data.create) throw Error("Choose an existing folder. Reload older Agent windows first.")
            return json(runner.addProject(data.input))
          case "/api/project-status":
            return json(runner.projectStatus(data.id))
          case "/api/changes":
            return json(await runner.review(data.id))
          case "/api/revisions":
            return json(runner.revisions(data.id))
          case "/api/compare":
            return json(runner.compare(data.id, data.version))
          case "/api/restore":
            return json(runner.restore(data.id, data.base, data.version))
          case "/api/apply":
            return json(runner.apply(data.id, data.base, data.thread, data.reply))
          case "/api/save":
            return json(await runner.save(data))
          case "/api/delete":
            runner.remove(data.id)
            return json({ ok: true })
          case "/api/rename":
            return json(runner.rename(data.id, data.title))
          default:
            return json({ error: "Unknown action" }, 404)
        }
      } catch (error) {
        return json({ error: error instanceof Error ? error.message : "Request failed" }, 400)
      }
    },
  })
}
