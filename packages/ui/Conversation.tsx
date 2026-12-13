import type { Writing } from "../protocol/manuscript"
import { useRef, useState, useEffect, lazy, Suspense, type ReactNode } from "react"
import { Button, Description, Dropdown, Label, Tooltip } from "@heroui/react"
import { ChatConversation } from "@heroui-pro/react/chat-conversation"
import { ChatMessage } from "@heroui-pro/react/chat-message"
import { ChatMessageActions } from "@heroui-pro/react/chat-message-actions"
import { ChatLoader } from "@heroui-pro/react/chat-loader"
import { ModelSelector } from "@heroui-pro/react/model-selector"
import { PromptInput } from "@heroui-pro/react/prompt-input"
import {
  ArrowUp,
  Square,
  MessagesSquare,
  Lightbulb,
  Paperclip,
  GitBranch,
  RefreshCw,
  FolderOpen,
  BookOpen,
  FlaskConical,
  ChevronDown,
  ChevronRight,
  Info,
  X,
  Globe,
  TerminalSquare,
  Cpu,
  Network,
  Brain,
  Check,
  Copy,
} from "lucide-react"
import {
  type Services,
  type Choice,
  type Engine,
  type Thread,
  type Project,
  type Character,
  type Access,
  type ThinkingEffort,
  accessModes,
  thinkingEfforts,
  maxImages,
  maxFiles,
  textLimit,
  type TextAttachment,
  type Line,
  names,
  isCLI,
} from "../protocol"
import {
  AccessMenu,
  ActionTrace,
  LiveAgentProgress,
  PermissionCard,
  ThinkingTrace,
} from "../../apps/agent/Access"
import { ContextButton, ContextDialog } from "../../apps/agent/Context"
import { Processes } from "../../apps/agent/Processes"
import { readDocument } from "./Documents"
import {
  ChatAttachmentGroup,
  FileAttachment,
  Picture,
  SentImage,
  prepareImage,
  loadImage,
  pastedFiles,
} from "./Images"
import { api, preference, agent, IconButton, shortModel } from "./shared"
import { PromptSuggestion } from "@heroui-pro/react/prompt-suggestion"
import { chatIdeas } from "../../apps/chat/ideas"
import { LatentMark } from "./Artwork"
const Markdown = lazy(() => import("./Markdown"))

export function Models({
  services,
  choice,
  select,
  settings,
  routerModel,
}: {
  services: Services
  choice: Choice
  select: (c: Choice) => void
  settings: () => void
  routerModel: string
}) {
  const rows: {
    id: string
    name: string
    shortName: string
    provider: string
    isDisabled?: boolean
    icon: ReactNode
    choice: Choice
  }[] = []
  function row(engine: Engine, model: string, provider: string, icon: ReactNode, off = false) {
    rows.push({
      id: engine + ":" + model,
      choice: { engine, model },
      name: model || names[engine],
      shortName: model ? shortModel(model) : names[engine],
      provider,
      isDisabled: off,
      icon,
    })
  }
  if (agent)
    for (const cli of ["codex", "claude", "agy"] as const)
      row(cli, "", "Installed agents", <TerminalSquare size={16} />, !services.agents[cli])
  for (const id of services.flint) row("flint", id, "Local · Flint", <Cpu size={16} />)
  if (services.router && routerModel) row("openrouter", routerModel, "OpenRouter", <Globe size={16} />)
  const active = rows.find(
    (r) => r.choice.engine === choice.engine && r.choice.model === choice.model && !r.isDisabled,
  )
  if (!active && !rows.some((x) => !x.isDisabled))
    return (
      <Button
        variant="ghost"
        size="sm"
        onPress={settings}
        className="connectModel"
        aria-label="Connect a model"
      >
        <span className="ellipsis">
          Connect<span className="connectLabel"> a model</span>
        </span>
        <ChevronRight size={14} />
      </Button>
    )
  return (
    <ModelSelector
      aria-label="Choose model"
      models={rows}
      value={active?.id ?? ""}
      onChange={(id) => {
        const row = rows.find((x) => x.id === id)
        if (row) select(row.choice)
      }}
    >
      <Tooltip delay={300} closeDelay={0} isDisabled={!active?.choice.model}>
        <ModelSelector.Trigger className="pick" variant="ghost" size="sm">
          <span className="pickIcon">{active?.icon}</span>
          <span className="ellipsis">
            {active?.shortName || (choice.engine === "flint" ? "Flint offline" : "Choose model")}
          </span>
          <ChevronDown size={13} />
        </ModelSelector.Trigger>
        <Tooltip.Content className="modelID">{active?.choice.model}</Tooltip.Content>
      </Tooltip>
      <ModelSelector.Popover placement="top start">
        <ModelSelector.List>
          {[...new Set(rows.map((r) => r.provider))].map((group) => (
            <ModelSelector.Group key={group} title={group}>
              {rows
                .filter((x) => x.provider === group)
                .map((row) => (
                  <ModelSelector.Item key={row.id} model={row} />
                ))}
            </ModelSelector.Group>
          ))}
        </ModelSelector.List>
        <ModelSelector.Detail className="modelInfo">
          {({ model }) =>
            rows.find((row) => row.id === model.id)?.choice.model ? (
              <span className="modelID">{model.name}</span>
            ) : null
          }
        </ModelSelector.Detail>
      </ModelSelector.Popover>
    </ModelSelector>
  )
}

type ReplySegment =
  | { kind: "text"; text: string }
  | { kind: "actions"; items: (string | import("../protocol").ToolStep)[]; atEnd: boolean }

function segmentReply(
  text: string,
  actions: { item: string | import("../protocol").ToolStep; offset: number }[],
): ReplySegment[] {
  if (!actions.length) return text ? [{ kind: "text", text }] : []
  const segments: ReplySegment[] = []
  let cursor = 0
  let i = 0
  while (i < actions.length) {
    const rawOffset = Math.max(cursor, Math.min(actions[i].offset, text.length))
    if (rawOffset > cursor) {
      const chunk = text.slice(cursor, rawOffset).trim()
      if (chunk) segments.push({ kind: "text", text: chunk })
      cursor = rawOffset
    }
    const group: (string | import("../protocol").ToolStep)[] = []
    while (i < actions.length) {
      const nextOffset = Math.max(cursor, Math.min(actions[i].offset, text.length))
      // Merge consecutive actions whose intervening slice is empty/whitespace.
      if (nextOffset > cursor && text.slice(cursor, nextOffset).trim()) break
      cursor = Math.max(cursor, nextOffset)
      group.push(actions[i].item)
      i++
    }
    segments.push({ kind: "actions", items: group, atEnd: cursor >= text.length && i === actions.length })
  }
  if (cursor < text.length) {
    const tail = text.slice(cursor).trim()
    if (tail) segments.push({ kind: "text", text: tail })
  }
  return segments
}

export function Bubble({
  line,
  paused,
  branch,
  retry,
  apply,
  notify,
}: {
  line: Line
  paused?: boolean
  branch?: () => void
  retry?: () => void
  apply?: () => void
  notify: (s: string) => void
}) {
  const [details, toggle] = useState(false)
  const busy = line.status === "running",
    [copied, set] = useState(false)
  if (line.role === "user")
    return (
      <ChatMessage.User className="user">
        {!!line.files?.length && (
          <ChatAttachmentGroup aria-label="Attached files" className="userAttachments" role="group">
            {line.files.map((file, i) => (
              <FileAttachment key={file.name + i} file={file} surface="message" />
            ))}
            {line.files.length > 1 && <ChatAttachmentGroup.Toggle />}
          </ChatAttachmentGroup>
        )}
        <ChatMessage.Bubble className="balloon">
          {!!line.images?.length && (
            <div className="pictures">
              {line.images.map((id, index) => (
                <SentImage key={id} id={id} index={index} />
              ))}
            </div>
          )}
          <ChatMessage.Content className="preserve">{line.text}</ChatMessage.Content>
        </ChatMessage.Bubble>
        {branch && (
          <div className="branch">
            <IconButton label="Edit and branch" onPress={branch}>
              <GitBranch />
            </IconButton>
          </div>
        )}
      </ChatMessage.User>
    )
  // Older replies recorded Codex model selection as an action.
  let fallback = line.fallback
  const pairedActions: { item: string | import("../protocol").ToolStep; offset: number }[] = []
  const rawActivity = line.activity ?? []
  const rawOffsets = line.activityOffsets
  for (let i = 0; i < rawActivity.length; i++) {
    const message = rawActivity[i]
    if (typeof message === "string") {
      const old = message.match(/^Using the account default (\S+) because (\S+) is unavailable\.$/)
      if (old) {
        fallback ??= { used: old[1], requested: old[2] }
        continue
      }
    }
    pairedActions.push({ item: message, offset: rawOffsets ? (rawOffsets[i] ?? line.text.length) : 0 })
  }
  const segments = segmentReply(line.text, pairedActions)
  const hasWorkers = busy && !!line.working?.length
  const tailActions =
    busy && segments.at(-1)?.kind === "actions"
      ? (segments.at(-1) as Extract<ReplySegment, { kind: "actions" }>).items
      : undefined
  const renderedSegments = busy && tailActions && !hasWorkers ? segments.slice(0, -1) : segments
  return (
    <ChatMessage.Assistant className="assistant">
      <ChatMessage.Body className="responseBody">
        {!!line.thinking && (
          <ThinkingTrace
            text={line.thinking}
            streaming={busy && !line.text && !pairedActions.length}
            lineStatus={line.status}
          />
        )}
        {renderedSegments.map((seg, i) =>
          seg.kind === "actions" ? (
            <ActionTrace
              key={"a-" + i}
              items={seg.items}
              active={busy && seg.atEnd && !hasWorkers}
              lineStatus={line.status}
            />
          ) : (
            <Suspense key={"t-" + i} fallback={<ChatLoader.Dots />}>
              <Markdown text={seg.text} streaming={busy && i === renderedSegments.length - 1} />
            </Suspense>
          ),
        )}
        {busy && (hasWorkers || !!tailActions?.length) && (
          <LiveAgentProgress
            items={tailActions ?? pairedActions.map((a) => a.item)}
            working={line.working}
            paused={paused}
          />
        )}
        {busy && !line.text && !paused && !hasWorkers && !tailActions?.length && !line.thinking ? (
          <ChatLoader.Dots />
        ) : null}
        {!busy && !line.text && !line.error && line.permissionDenied && (
          <p className="sub">Permission denied.</p>
        )}
        {line.error && (
          <p role="alert" className="error">
            {line.error}
          </p>
        )}
        {!busy && (
          <ChatMessageActions className="row actions">
            {!!line.text && (
              <IconButton
                label={copied ? "Copied" : "Copy reply"}
                onPress={async () => {
                  try {
                    await navigator.clipboard.writeText(line.text)
                    set(true)
                    setTimeout(() => set(false), 1200)
                  } catch {
                    notify("Select the text to copy it.")
                  }
                }}
              >
                {copied ? <Check className="iconPop" /> : <Copy />}
              </IconButton>
            )}
            {retry && (
              <IconButton label="Retry in a new branch" onPress={retry}>
                <RefreshCw />
              </IconButton>
            )}
            {apply && line.text && (
              <Button size="sm" variant="secondary" onPress={apply}>
                Add to draft
              </Button>
            )}
            {fallback && (
              <Tooltip delay={300} closeDelay={0}>
                <Button
                  className="modelNote"
                  size="sm"
                  variant="ghost"
                  aria-expanded={details}
                  aria-label={"Model details, " + fallback.used}
                  onPress={() => toggle(!details)}
                >
                  <Info size={12} aria-hidden />
                  <span className="ellipsis">{fallback.used}</span>
                </Button>
                <Tooltip.Content className="modelID">{fallback.used}</Tooltip.Content>
              </Tooltip>
            )}
          </ChatMessageActions>
        )}
        {details && fallback && (
          <p className="fallbackNote">
            {fallback.requested} was unavailable. Codex used your account default, {fallback.used}.
          </p>
        )}
      </ChatMessage.Body>
    </ChatMessage.Assistant>
  )
}

export interface ConversationProps {
  upsert: (item: Project | Thread) => void
  thread?: Thread
  project?: Project
  heading?: ReactNode
  character?: Character
  openFolder: () => void
  git: boolean
  settings: () => void
  choice: Choice
  select: (v: Choice) => void
  services: Services
  routerModel: string
  send: (
    text: string,
    fork?: number,
    writing?: Writing,
    access?: Access,
    shareProject?: boolean,
    images?: string[],
    files?: TextAttachment[],
    thinking?: ThinkingEffort,
  ) => Promise<void>
  decide: (id: string, allow: boolean) => Promise<void>
  stop: () => void
  notify: (s: string) => void
}
const taskIdeas = [
  { title: "Explore project", icon: BookOpen, text: "Walk me through this project. Where should I start?" },
  {
    title: "Review changes",
    icon: GitBranch,
    needsGit: true,
    text: "Review the current changes for bugs and missing tests.",
  },
  {
    title: "Run tests",
    icon: FlaskConical,
    text: "Run the project's tests and summarize any failures. Don't change the code.",
  },
  {
    title: "Use subagents",
    icon: Network,
    builtin: true,
    text: "Use two read-only subagents in parallel. Have one trace the main entry points and the other review test coverage. Combine their findings and suggest the next step.",
  },
]
const codeIdeas = [
  { title: "Explain code", icon: BookOpen, text: "Explain how this code works." },
  { title: "Review code", icon: GitBranch, text: "Review this code for bugs and edge cases." },
  { title: "Write tests", icon: FlaskConical, text: "Write tests for this code, including edge cases." },
]
const sceneIdeas = [
  {
    title: "Set the scene",
    icon: BookOpen,
    text: "It's nearly midnight when I arrive. The first thing I notice is ",
  },
  { title: "Dialogue", icon: MessagesSquare, text: "“There's something I should have told you earlier.”" },
  {
    title: "Add a twist",
    icon: Lightbulb,
    text: "Three knocks interrupt us. Someone on the other side of the door calls my name.",
  },
]

const effortMeta: Record<ThinkingEffort, { label: string; short: string; description: string }> = {
  off: { label: "Off", short: "Think off", description: "Answer directly without thinking." },
  low: { label: "Low", short: "Think · Low", description: "Quick, lightweight reasoning." },
  high: { label: "High", short: "Think · High", description: "Balanced reasoning before replying." },
  xhigh: { label: "Extra high", short: "Think · XHigh", description: "Deepest reasoning for hard tasks." },
}

export function useThinkingEffort(choice: Choice, services: Services) {
  const [saved, setSaved] = useState<ThinkingEffort | null>(() => {
    const raw = preference<ThinkingEffort | null>("thinking.effort", null)
    return raw && thinkingEfforts.includes(raw) ? raw : null
  })
  const efforts = choice.engine === "flint" ? services.reasoning?.[choice.model] : undefined
  const modelDefault = (choice.engine === "flint" ? services.reasoningDefault?.[choice.model] : undefined) as
    ThinkingEffort | undefined
  const fallbackOn = (
    modelDefault && efforts?.includes(modelDefault)
      ? modelDefault
      : efforts?.includes("high")
        ? "high"
        : efforts?.[0]
  ) as ThinkingEffort | undefined
  const activeThinking: ThinkingEffort | undefined = efforts?.length
    ? saved === "off"
      ? "off"
      : saved && efforts.includes(saved)
        ? saved
        : fallbackOn
    : undefined
  function changeThinking(value: ThinkingEffort) {
    localStorage.setItem("latent.thinking.effort", JSON.stringify(value))
    setSaved(value)
  }
  return { efforts, activeThinking, changeThinking }
}

export function ThinkingControl({
  efforts,
  value,
  change,
  disabled,
  placement = "top start",
}: {
  efforts?: string[]
  value?: ThinkingEffort
  change: (v: ThinkingEffort) => void
  disabled?: boolean
  placement?: "top start" | "top end"
}) {
  if (!efforts?.length || !value) return null
  const enabled = value !== "off"
  const singleEffort = efforts.length === 1 ? (efforts[0] as ThinkingEffort) : undefined
  if (singleEffort) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-pressed={enabled}
        aria-label={enabled ? "Thinking on" : "Thinking off"}
        isDisabled={disabled}
        className="thinkTrigger"
        data-thinking={enabled ? "on" : "off"}
        onPress={() => change(enabled ? "off" : singleEffort)}
      >
        <Brain size={15} />
        <span>{enabled ? "Think" : "Think off"}</span>
      </Button>
    )
  }
  const label = effortMeta[value].short
  return (
    <Dropdown>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-label={"Thinking, " + effortMeta[value].label}
        isDisabled={disabled}
        className="thinkTrigger"
        data-thinking={enabled ? "on" : "off"}
      >
        <Brain size={15} />
        <span>{label}</span>
        <ChevronDown size={13} />
      </Button>
      <Dropdown.Popover placement={placement} className="thinkMenu">
        <Dropdown.Menu
          aria-label="Thinking"
          selectionMode="single"
          disallowEmptySelection
          selectedKeys={[value]}
          onAction={(key) => change(key as ThinkingEffort)}
        >
          {(["off", ...efforts] as ThinkingEffort[]).map((level) => {
            const meta = effortMeta[level]
            return (
              <Dropdown.Item key={level} id={level} textValue={meta.label}>
                <div className="flex flex-col gap-0.5 min-w-0 flex-1">
                  <Label>{meta.label}</Label>
                  <Description>{meta.description}</Description>
                </div>
                {level === value && <Check size={15} className="shrink-0" aria-hidden />}
              </Dropdown.Item>
            )
          })}
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  )
}

export function Conversation(props: ConversationProps) {
  const { thread, project, character, choice } = props
  const cache = "draft." + (thread?.id || character?.id || project?.id || (agent ? "agent" : "chat"))
  const [brief, update] = useState(() => localStorage.getItem(cache) || "")
  const [images, setImages] = useState<string[]>([])
  const [preparing, prepare] = useState(false)
  const [files, setFiles] = useState<TextAttachment[]>([])
  const [dropping, setDropping] = useState(false)
  const hasAttachments = images.length > 0 || files.length > 0
  const attachmentsOnly = hasAttachments && !brief.trim()
  const accessKey = "agent.access." + project?.id
  const [access, setAccess] = useState<Access>(() => {
    const saved = preference<Access>(accessKey, "full")
    return accessModes.includes(saved) ? saved : "ask"
  })
  function changeAccess(value: Access) {
    localStorage.setItem("latent." + accessKey, JSON.stringify(value))
    setAccess(value)
    focus()
  }
  const { efforts, activeThinking, changeThinking: saveThinking } = useThinkingEffort(choice, props.services)
  function changeThinking(value: ThinkingEffort) {
    saveThinking(value)
    focus()
  }
  const [fork, branch] = useState<number>()
  const [sending, wait] = useState(false)
  const [showContext, openContext] = useState(false)
  const [compacting, setCompacting] = useState(false)
  const [error, fail] = useState("")
  const busy = thread?.messages.at(-1)?.status === "running"
  const processStep = thread?.messages
    .at(-1)
    ?.activity?.findLast((step) => typeof step !== "string" && step.processId)
  const root = useRef<HTMLDivElement>(null)
  const upload = useRef<HTMLInputElement>(null)
  const cli = isCLI(choice.engine)
  const hosted = agent && choice.engine === "openrouter"
  const [share, setShare] = useState(false)
  useEffect(() => setShare(false), [choice.engine, choice.model, project?.id])
  const hasTools = agent && (!hosted || share)
  const ready = cli
    ? !!props.services.agents[choice.engine]
    : choice.engine === "flint"
      ? props.services.flint.includes(choice.model)
      : props.services.router && !!choice.model
  const empty = !thread
  const newChat = empty && !agent && !character
  const modelInHeading = newChat && ready
  const suggestions = character
    ? sceneIdeas
    : agent
      ? hasTools
        ? taskIdeas.filter((idea) => (props.git || !idea.needsGit) && (!idea.builtin || !cli))
        : codeIdeas
      : chatIdeas
  function set(text: string) {
    update(text)
    localStorage.setItem(cache, text)
    fail("")
  }
  function focus(end = false) {
    requestAnimationFrame(() => {
      const input = root.current?.querySelector("textarea")
      input?.focus()
      if (end && input) input.setSelectionRange(input.value.length, input.value.length)
    })
  }
  useEffect(() => {
    focus()
  }, [])
  async function edit(i: number) {
    if (preparing) return
    const ids = thread!.messages[i].images ?? []
    prepare(true)
    try {
      setImages(await Promise.all(ids.map(loadImage)))
    } catch {
      return fail("Could not reload this image. Please paste it again.")
    } finally {
      prepare(false)
    }
    setFiles(thread!.messages[i].files ?? [])
    set(thread!.messages[i].text)
    branch(i)
    focus(true)
  }
  async function compact(command = false) {
    if (!thread || !project) return fail("Open a conversation to compact it.")
    if (sending || busy || compacting) return
    if (command && (hasAttachments || fork != null))
      return fail("Use /compact without an attachment or a branch.")
    if ((thread.checkpoint?.through ?? 0) >= thread.messages.length) {
      openContext(true)
      if (command) set("")
      return
    }
    setCompacting(true)
    openContext(true)
    fail("")
    try {
      const result = await api<{ thread: Thread; project: Project }>("compact", {
        id: thread.id,
        updated: thread.updated,
      })
      props.upsert(result.thread)
      props.upsert(result.project)
      if (command && localStorage.getItem(cache)?.trim() === "/compact") set("")
    } catch (e) {
      props.notify((e as Error).message)
    } finally {
      setCompacting(false)
    }
  }
  async function submit() {
    if (sending || busy || compacting || preparing || (!brief.trim() && !hasAttachments)) return
    if (agent && brief.trim() === "/compact") return compact(true)
    if (agent && !project) {
      props.openFolder()
      return
    }
    if (!ready) {
      props.settings()
      return
    }
    wait(true)
    fail("")
    try {
      await props.send(
        brief.trim(),
        fork,
        undefined,
        hasTools ? access : undefined,
        hosted && share ? true : undefined,
        images.length ? images : undefined,
        files.length ? files : undefined,
        activeThinking,
      )
      setShare(false)
      setImages([])
      set("")
      setFiles([])
      branch(undefined)
      focus()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  useEffect(() => {
    const composer = root.current
    function paste(event: Event) {
      if (!(event instanceof CustomEvent) || typeof event.detail !== "string") return
      event.preventDefault()
      const bytes = Uint8Array.from(atob(event.detail), (c) => c.charCodeAt(0))
      void addFiles([new File([bytes], "Screenshot.png", { type: "image/png" })])
    }
    composer?.addEventListener("latent-image-paste", paste)
    return () => composer?.removeEventListener("latent-image-paste", paste)
  }, [preparing, sending, files, images, project])
  async function addFiles(input: File[]) {
    if (!input.length || sending) return
    if (preparing) return fail("Wait for the current attachments to finish loading.")
    if (agent && !project) return props.notify("Open a project folder before adding attachments.")
    prepare(true)
    fail("")
    const nextImages: string[] = []
    const nextFiles: TextAttachment[] = []
    const errors: string[] = []
    let used = files.reduce((sum, file) => sum + file.text.length, 0)
    try {
      for (const f of input) {
        try {
          if (f.type.startsWith("image/") && f.type !== "image/svg+xml") {
            if (images.length + nextImages.length >= maxImages) throw Error("Up to four images per message.")
            nextImages.push(await prepareImage(f))
          } else {
            if (files.length + nextFiles.length >= maxFiles) throw Error("Up to eight documents per message.")
            const doc = await readDocument(f)
            if (used + doc.text.length > textLimit) throw Error("Combined text exceeds 120,000 characters.")
            used += doc.text.length
            nextFiles.push(doc)
          }
        } catch (e) {
          errors.push(f.name + ": " + (e as Error).message.slice(0, 140))
        }
      }
      setImages((old) => [...old, ...nextImages])
      setFiles((old) => [...old, ...nextFiles])
      if (errors.length)
        fail(
          errors.slice(0, 3).join(" ") + (errors.length > 3 ? " And " + (errors.length - 3) + " more." : ""),
        )
      focus()
    } finally {
      prepare(false)
    }
  }
  return (
    <section
      className={"conversation " + (empty ? "fresh" : "ongoing")}
      data-has-draft={!!(brief || hasAttachments || preparing || sending) || undefined}
      data-dropping={dropping || undefined}
      onDragOverCapture={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return
        e.preventDefault()
        e.dataTransfer.dropEffect = "copy"
        setDropping(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false)
      }}
      onDropCapture={(e) => {
        setDropping(false)
        if (!e.dataTransfer.types.includes("Files")) return
        e.preventDefault()
        e.stopPropagation()
        void addFiles(Array.from(e.dataTransfer.files))
      }}
      ref={root}
    >
      {empty && agent && !project && (
        <div className="welcome">
          <div className="starters">
            <div className="welcomeTitle">
              <LatentMark />
              <h2>Start with a folder</h2>
              <p>Choose where Agent should work. Git is optional.</p>
            </div>
            <Button onPress={props.openFolder}>
              <FolderOpen /> Open folder
            </Button>
          </div>
        </div>
      )}
      {thread && (
        <div className="transcriptWrap">
          <ChatConversation aria-label="Messages" className="transcript" initial="instant" resize="instant">
            <ChatConversation.Content className="contentWidth messages">
              {thread.messages.map((line, i) => (
                <Bubble
                  key={i}
                  line={line}
                  paused={!!thread.approval}
                  notify={props.notify}
                  branch={!busy ? () => edit(i) : undefined}
                  retry={
                    !busy && i > 0 && thread.messages[i - 1].role === "user" ? () => edit(i - 1) : undefined
                  }
                />
              ))}
            </ChatConversation.Content>
            <ChatConversation.ScrollButton aria-label="Scroll to bottom" />
          </ChatConversation>
        </div>
      )}
      {(!agent || project) && (
        <div className="contentWidth writebox">
          {newChat && (
            <h1 className="startHeading">
              {modelInHeading ? (
                <>
                  <span>New chat with</span>
                  <Models {...props} />
                </>
              ) : (
                <strong>New chat</strong>
              )}
            </h1>
          )}
          {props.heading}
          {agent && thread && (
            <Processes
              key={thread.id}
              thread={thread.id}
              latest={typeof processStep === "object" ? processStep.id : undefined}
              notify={props.notify}
            />
          )}
          {empty && character?.greeting && (
            <div className="openingLine">
              <Bubble line={{ role: "assistant", text: character.greeting }} notify={props.notify} />
            </div>
          )}
          {busy && thread?.approval && (
            <PermissionCard key={thread.approval.id} request={thread.approval} decide={props.decide} />
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          {fork != null && (
            <div className="strip">
              <GitBranch size={15} />
              Sending creates a new branch
              <IconButton
                label="Cancel branch"
                onPress={() => {
                  branch(undefined)
                  set("")
                }}
              >
                <X />
              </IconButton>
            </div>
          )}
          {hosted && !busy && (
            <label className="notice shareProject">
              <input
                type="checkbox"
                checked={share}
                disabled={sending}
                onChange={(e) => setShare(e.target.checked)}
              />
              Enable tools and share project files, command output and browser results with OpenRouter for
              this turn
            </label>
          )}
          <PromptInput
            variant="primary"
            value={brief}
            onValueChange={set}
            maxHeight={newChat ? 168 : 180}
            lockInputOnRun={false}
            status={busy ? "streaming" : "ready"}
            onSubmit={() => void submit()}
            onStop={props.stop}
          >
            <PromptInput.Shell className="composer">
              <PromptInput.Content
                onPasteCapture={(e) => {
                  const pasted = pastedFiles(e.clipboardData)
                  if (!pasted.length) return
                  e.preventDefault()
                  e.stopPropagation()
                  void addFiles(pasted)
                }}
                onKeyDownCapture={(e) => {
                  if (e.nativeEvent.isComposing && e.key === "Enter") e.stopPropagation()
                  else if (
                    attachmentsOnly &&
                    e.key === "Enter" &&
                    !e.shiftKey &&
                    e.target instanceof HTMLTextAreaElement
                  ) {
                    e.preventDefault()
                    e.stopPropagation()
                    void submit()
                  }
                }}
              >
                {(hasAttachments || preparing) && (
                  <PromptInput.Attachments className="fileList">
                    <ChatAttachmentGroup aria-label="Attachments" role="group">
                      {images.map((src, index) => (
                        <Picture
                          key={index}
                          src={src}
                          index={index}
                          surface="composer"
                          remove={() => setImages((old) => old.filter((_, i) => i !== index))}
                        />
                      ))}
                      {files.map((attachment, i) => (
                        <FileAttachment
                          key={attachment.name + i}
                          file={attachment}
                          surface="composer"
                          remove={() => setFiles((old) => old.filter((_, idx) => idx !== i))}
                        />
                      ))}
                    </ChatAttachmentGroup>
                    {preparing && (
                      <span className="sub" role="status">
                        Preparing attachments…
                      </span>
                    )}
                  </PromptInput.Attachments>
                )}
                <PromptInput.TextArea
                  aria-label="Message"
                  placeholder={
                    busy
                      ? "Draft another message…"
                      : agent
                        ? empty
                          ? "Describe a task or paste an error…"
                          : "Describe a task or ask about this project…"
                        : character
                          ? "Message " + character.title + "…"
                          : "Ask anything…"
                  }
                />
              </PromptInput.Content>
              <PromptInput.Toolbar>
                <PromptInput.ToolbarStart>
                  {modelInHeading ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="attachFile"
                      aria-label="Attach files or images"
                      onPress={() => upload.current?.click()}
                    >
                      <Paperclip size={17} /> Attach file
                    </Button>
                  ) : (
                    <PromptInput.Action
                      variant="ghost"
                      aria-label="Attach files or images"
                      tooltip="Attach files or images"
                      onPress={() => upload.current?.click()}
                    >
                      <Paperclip size={17} />
                    </PromptInput.Action>
                  )}
                  <input
                    type="file"
                    multiple
                    ref={upload}
                    hidden
                    onChange={(e) => {
                      void addFiles(Array.from(e.target.files ?? []))
                      e.target.value = ""
                    }}
                  />
                  {!modelInHeading && <Models {...props} />}
                  <ThinkingControl
                    efforts={efforts}
                    value={activeThinking}
                    change={changeThinking}
                    disabled={busy || sending}
                  />
                  {agent && project && (
                    <ContextButton
                      thread={thread}
                      services={props.services}
                      choice={choice}
                      compacting={compacting}
                      open={() => openContext(true)}
                    />
                  )}
                </PromptInput.ToolbarStart>
                <PromptInput.ToolbarEnd>
                  {hasTools && (
                    <AccessMenu builtin={!cli} value={access} change={changeAccess} busy={busy || sending} />
                  )}
                  <Tooltip delay={450}>
                    {attachmentsOnly && !busy ? (
                      <Button
                        isIconOnly
                        className="send"
                        aria-label="Send message"
                        isDisabled={preparing || sending || compacting}
                        onPress={() => void submit()}
                      >
                        <ArrowUp size={19} />
                      </Button>
                    ) : (
                      <PromptInput.Send
                        aria-label={busy ? "Stop generating" : "Send message"}
                        isDisabled={!busy && (compacting || preparing || sending || !brief.trim())}
                        className="send"
                      >
                        {busy ? <Square size={14} /> : <ArrowUp size={19} />}
                      </PromptInput.Send>
                    )}
                    <Tooltip.Content>{busy ? "Stop generating" : "Send message"}</Tooltip.Content>
                  </Tooltip>
                </PromptInput.ToolbarEnd>
              </PromptInput.Toolbar>
            </PromptInput.Shell>
          </PromptInput>
          {agent && project && showContext && (
            <ContextDialog
              thread={thread}
              services={props.services}
              settings={props.settings}
              project={project}
              choice={choice}
              compacting={compacting}
              disabled={busy || sending}
              compact={() => void compact()}
              stop={props.stop}
              upsert={props.upsert}
              close={() => openContext(false)}
            />
          )}
          {empty && (!agent || project) && (
            <PromptSuggestion className="startIdeas">
              <PromptSuggestion.Items className="ideas">
                {suggestions.map(({ icon: Icon, title, text }) => (
                  <PromptSuggestion.Item
                    key={title}
                    aria-label={title}
                    showEndIcon={false}
                    onPress={() => {
                      set(brief.trim() ? brief + "\n\n" + text : text)
                      focus(true)
                    }}
                  >
                    <Icon />
                    {title}
                  </PromptSuggestion.Item>
                ))}
              </PromptSuggestion.Items>
            </PromptSuggestion>
          )}
        </div>
      )}
    </section>
  )
}
