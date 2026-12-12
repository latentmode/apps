import { names, type Access } from "../../packages/protocol"
import type { Run } from "./providers"

// Messages crossing the three CLI boundaries are JSON, with different envelopes per client.
type Packet = Record<string, any>
type Write = (message: Packet) => void
export type Client = { start: () => void; receive: (message: Packet) => Promise<boolean> }

const info = { name: "latent-agent", version: "0.1.0" }
function shortTarget(value: unknown, cwd?: string) {
  if (typeof value !== "string") return ""
  const clean = value.replace(/\s+/g, " ").trim()
  if (!clean) return ""
  const rel = cwd && clean.startsWith(cwd + "/") ? clean.slice(cwd.length + 1) : clean
  return rel.length > 72 ? rel.slice(0, 69) + "…" : rel
}

function claudeActivity(block: Packet, cwd?: string) {
  const name = String(block.name || "Tool")
  if (["Agent", "Task"].includes(name)) return "Claude subagent"
  const input = block.input as Packet | undefined
  const target = shortTarget(
    input?.file_path ?? input?.path ?? input?.pattern ?? input?.command ?? input?.url ?? input?.query,
    cwd,
  )
  return target ? `${name} · ${target}` : name
}
function pictures(r: Run) {
  return Array.from(r.images?.values() ?? [], (url) => ({
    url,
    mimeType: url.slice(5, url.indexOf(";")),
    data: url.slice(url.indexOf(",") + 1),
  }))
}
function detail(...parts: unknown[]) {
  return parts
    .filter(Boolean)
    .map((x) => (typeof x === "string" ? x : JSON.stringify(x, null, 2)))
    .join("\n\n")
}

function antigravityRequest(call: Packet, cwd?: string) {
  const input = call.rawInput ?? call.args
  const path = input?.Path
  const locations: string[] = call.locations?.map((l: Packet) => l.path) || []
  if (
    typeof path === "string" &&
    typeof input.Content === "string" &&
    Object.keys(input).every((k) => k === "Path" || k === "Content" || k === "Overwrite") &&
    (input.Overwrite === undefined || typeof input.Overwrite === "boolean") &&
    locations.every((location) => location === path)
  ) {
    const target = cwd && path.startsWith(cwd + "/") ? path.slice(cwd.length + 1) : path
    return {
      title: "Write " + target + "?",
      detail: detail(
        input.Overwrite && "This will replace any existing file.",
        input.Content || "(empty file)",
      ),
    }
  }
  const args = detail(input)
  const extra = locations.filter((location) => !args.includes(location))
  return {
    title: call.title || "Allow this action?",
    detail: detail(
      args,
      extra.join("\n"),
      call.content
        ?.map((c: Packet) => (c.type === "diff" ? detail(c.path, c.newText) : c.content?.text))
        .join("\n"),
    ),
  }
}

export function codexPolicy(access: Access) {
  switch (access) {
    case "full":
      return { sandbox: "danger-full-access", approvalPolicy: "never", approvalsReviewer: "user" }
    case "auto":
      return { sandbox: "workspace-write", approvalPolicy: "on-request", approvalsReviewer: "auto_review" }
    case "ask":
      return { sandbox: "read-only", approvalPolicy: "untrusted", approvalsReviewer: "user" }
  }
}

function antigravity(r: Run, prompt: string, write: Write): Client {
  const send = (id: number, method: string, params: Packet) => write({ jsonrpc: "2.0", id, method, params })
  let sessionId: string
  const begin = () =>
    send(4, "session/prompt", {
      sessionId,
      prompt: [
        { type: "text", text: prompt },
        ...pictures(r).map(({ data, mimeType }) => ({ type: "image", data, mimeType })),
      ],
    })
  return {
    start: () => send(1, "initialize", { protocolVersion: 1, clientCapabilities: {}, clientInfo: info }),
    async receive({ method, id, params, result, error }) {
      if (error) throw Error(error.message || "Antigravity could not start the session.")
      if (method === "session/request_permission") {
        const call = params.toolCall
        const find = (kind: string) => params.options.find((o: Packet) => o.kind === kind)
        const once = find("allow_once")
        const request = antigravityRequest(call, r.cwd)
        const allowed = once && (await r.approve(request.title, request.detail))
        const option = allowed ? once : find("reject_once")
        const outcome = option ? { outcome: "selected", optionId: option.optionId } : { outcome: "cancelled" }
        write({ jsonrpc: "2.0", id, result: { outcome } })
      } else if (method === "session/update") {
        const u = params.update
        if (u.sessionUpdate === "agent_message_chunk" && u.content?.type === "text") r.text(u.content.text)
        if (u.sessionUpdate === "tool_call") r.activity(u.title || "Using a project tool")
      } else if (method && id != null) {
        write({ jsonrpc: "2.0", id, error: { code: -32601, message: "Unsupported client method" } })
      } else if (id === 1) {
        if (r.images?.size && !result.agentCapabilities?.promptCapabilities?.image)
          throw Error("This Antigravity client does not support image input. Select a vision model.")
        send(2, "session/new", { cwd: r.cwd, mcpServers: [] })
      } else if (id === 2) {
        sessionId = result.sessionId
        // Like T3, answer each request in the host. Never change the user's saved permissions.
        const modes = result.modes
        const useAuto = r.access === "auto" && modes?.availableModes?.some((m: Packet) => m.id === "auto")
        if (r.access === "auto" && !useAuto)
          throw Error("Auto mode unavailable for this Antigravity account.")
        const modeId = useAuto ? "auto" : "default"
        if (!modes?.availableModes?.some((m: Packet) => m.id === modeId))
          throw Error("Unsupported protocol. Update Antigravity.")
        send(3, "session/set_mode", { sessionId, modeId })
      } else if (id === 3) begin()
      else if (id === 4) {
        if (result.stopReason !== "end_turn")
          throw Error("Antigravity stopped the turn (" + result.stopReason + ").")
        return true
      }
      return false
    },
  }
}

function codex(r: Run, prompt: string, write: Write): Client {
  const streamed = new Set<string>()
  const files = new Map<string, string>()
  let threadId = ""
  let configured = ""
  function startTurn(model?: string) {
    write({
      id: 3,
      method: "turn/start",
      params: {
        threadId,
        model,
        input: [{ type: "text", text: prompt }, ...pictures(r).map(({ url }) => ({ type: "image", url }))],
      },
    })
  }
  let last = ""
  function append(id: string, text: string) {
    if (!text) return
    r.text((last && last !== id ? "\n\n" : "") + text)
    last = id
  }
  return {
    start: () => write({ id: 1, method: "initialize", params: { clientInfo: info, capabilities: {} } }),
    async receive({ method, id, params: p, result, error }) {
      if (error) throw Error(error.message || "Codex failed to start.")
      if (method && id != null) {
        if (
          method === "item/commandExecution/requestApproval" ||
          method === "item/fileChange/requestApproval"
        ) {
          const command = method.includes("commandExecution")
          const allow = await r.approve(
            command ? "Run this command?" : "Allow file changes?",
            detail(p.reason, p.command, p.networkApprovalContext, files.get(p.itemId), p.grantRoot, p.cwd),
          )
          write({ id, result: { decision: allow ? "accept" : "decline" } })
        } else if (method === "item/permissions/requestApproval") {
          const allow = await r.approve("Grant access for this turn?", detail(p.reason, p.permissions))
          write({ id, result: { permissions: allow ? p.permissions : {}, scope: "turn" } })
        } else if (method === "mcpServer/elicitation/request") {
          write({ id, result: { action: "decline", content: null } })
        } else {
          write({ id, error: { code: -32601, message: "Unsupported client method" } })
        }
      } else if (!method && id === 1) {
        write({ method: "initialized" })
        write({
          id: 2,
          method: "thread/start",
          params: { cwd: r.cwd, ephemeral: true, ...codexPolicy(r.access!) },
        })
      } else if (!method && id === 2) {
        threadId = result.thread.id
        configured = result.model
        if (result.modelProvider === "openai")
          write({ id: 4, method: "model/list", params: { includeHidden: true } })
        else startTurn()
      } else if (!method && id === 4) {
        const catalog = result.data
        const fallback = catalog.find((m: Packet) => m.isDefault)
        if (
          !result.nextCursor &&
          fallback &&
          !catalog.some((m: Packet) => m.id === configured || m.model === configured)
        ) {
          r.fallback?.(configured, fallback.id)
          startTurn(fallback.id)
        } else startTurn()
      } else if (threadId && p?.threadId && p.threadId !== threadId) {
        // Child notifications must never append to, or finish, the parent reply.
        return false
      } else if (method === "item/agentMessage/delta") {
        if (p.delta) {
          streamed.add(p.itemId)
          append(p.itemId, p.delta)
        }
      } else if (method === "item/started") {
        if (p.item.type === "collabAgentToolCall") r.activity("Codex subagent · " + p.item.tool)
        if (p.item.type === "commandExecution") {
          const cmd = shortTarget(p.item.command, r.cwd)
          r.activity(cmd ? "Run · " + cmd : "Running a command")
        }
        if (p.item.type === "fileChange") files.set(p.item.id, detail(p.item.changes))
      } else if (method === "item/completed") {
        const item = p.item
        if (item.type === "agentMessage" && !streamed.has(item.id)) append(item.id, item.text)
        if (item.type === "commandExecution" && typeof item.exitCode === "number" && item.exitCode !== 0) {
          const cmd = shortTarget(item.command, r.cwd)
          r.activity(`Command exited ${item.exitCode}${cmd ? " · " + cmd : ""}`)
        }
        if (item.type === "fileChange" && item.status === "completed")
          r.activity("Updated " + item.changes.map((c: Packet) => c.path.split("/").pop()).join(", "))
      } else if (method === "error" && !p.willRetry) {
        throw Error(p.error?.message || "Codex encountered an error.")
      } else if (method === "turn/completed") {
        if (p.turn.status !== "completed") throw Error(p.turn.error?.message || "Codex stopped the turn.")
        return true
      }
      return false
    },
  }
}

function claude(r: Run, prompt: string, write: Write): Client {
  let partial = false,
    emitted = false
  return {
    start: () =>
      write({
        type: "user",
        message: {
          role: "user",
          content: r.images?.size
            ? [
                ...pictures(r).map(({ data, mimeType }) => ({
                  type: "image",
                  source: { type: "base64", media_type: mimeType, data },
                })),
                { type: "text", text: prompt },
              ]
            : prompt,
        },
        parent_tool_use_id: null,
        session_id: "",
      }),
    async receive(e) {
      if (e.type === "control_request") {
        const req = e.request
        const allow =
          req.subtype === "can_use_tool" &&
          req.tool_name !== "AskUserQuestion" &&
          (await r.approve("Allow " + req.tool_name + "?", detail(req.description, req.input)))
        const response = allow
          ? { behavior: "allow", updatedInput: req.input }
          : { behavior: "deny", message: "Permission denied." }
        write({
          type: "control_response",
          response: { subtype: "success", request_id: e.request_id, response },
        })
      } else if (e.parent_tool_use_id) {
        return false
      } else if (e.type === "stream_event" && e.event?.delta?.type === "text_delta") {
        r.text((emitted && !partial ? "\n\n" : "") + e.event.delta.text)
        partial = emitted = true
      } else if (e.type === "assistant") {
        for (const block of e.message?.content || []) {
          if (block.type === "tool_use") r.activity(claudeActivity(block, r.cwd))
          if (block.type === "text" && !partial && block.text) {
            r.text((emitted ? "\n\n" : "") + block.text)
            emitted = true
          }
        }
        partial = false
      } else if (e.type === "result") {
        if (e.is_error)
          throw Error(e.result || e.errors?.[0] || "Claude Code could not complete the request.")
        if (!emitted && typeof e.result === "string") r.text(e.result)
        return true
      }
      return false
    },
  }
}

export function client(r: Run, prompt: string, write: Write) {
  switch (r.thread.choice.engine) {
    case "agy":
      return antigravity(r, prompt, write)
    case "codex":
      return codex(r, prompt, write)
    case "claude":
      return claude(r, prompt, write)
    default:
      throw Error("Unknown coding client.")
  }
}

// Report useful errors without copying raw logs, command lines or credentials into the thread.
export function clientError(r: Run, message: string, fallback?: string) {
  const engine = r.thread.choice.engine
  const name = names[engine]
  if (
    /unauthenticated|authentication required|not authenticated|not logged in|login required|sign in|invalid.*(token|credential)|401\b/i.test(
      message,
    )
  )
    return Error(
      "Sign in from Terminal with `" +
        (engine === "claude" ? "claude auth login" : engine + " login") +
        "`, then retry.",
    )
  if (/quota|rate.limit|resource.exhausted|429\b/i.test(message))
    return Error(name + " reached a usage limit. Check your plan or retry later.")
  if (/trust(ed)? (folder|workspace|project)|workspace trust|untrusted (directory|workspace)/i.test(message))
    return Error("Open the project in " + name + " and review its trust prompt, then retry.")
  if (
    /flag provided but not defined|unknown (option|flag|command)|unsupported protocol|method not found/i.test(
      message,
    )
  )
    return Error(
      "Update " + name + " in Terminal and retry. This version does not support the requested connection.",
    )
  if (/permission mode|bypassPermissions|auto mode/i.test(message))
    return Error(
      name + " could not use this access mode. Check the client’s settings or choose Ask permission.",
    )
  return Error(
    name +
      " · " +
      (fallback ?? message).replace(/Bearer\s+\S+|(?:sk-|ghp_|eyJ)[\w.-]{12,}/gi, "[redacted]").slice(0, 400),
  )
}
