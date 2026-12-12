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
  PenLine,
  MessagesSquare,
  Lightbulb,
  Paperclip,
  GitBranch,
  RefreshCw,
  FolderOpen,
  FolderPlus,
  BookOpen,
  FlaskConical,
  ChevronDown,
  ChevronRight,
  Info,
  FileText,
  X,
  Globe,
  TerminalSquare,
  Cpu,
  Check,
  Copy,
  UserRound,
} from "lucide-react"
import {
  type Services,
  type Choice,
  type Engine,
  type Thread,
  type Project,
  type Character,
  type Access,
  accessModes,
  type Line,
  names,
  isCLI,
} from "../protocol"
import { AccessMenu, PermissionCard } from "../../apps/agent/Access"
import { preference, agent, IconButton, shortModel } from "./shared"
import { PromptSuggestion } from "@heroui-pro/react/prompt-suggestion"
import { ChatGreeting } from "../../apps/chat/ChatGreeting"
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
    provider: string
    isDisabled?: boolean
    icon: ReactNode
    choice: Choice
  }[] = []
  function row(engine: Engine, model: string, name: string, provider: string, icon: ReactNode, off = false) {
    rows.push({ id: engine + ":" + model, choice: { engine, model }, name, provider, isDisabled: off, icon })
  }
  if (agent)
    for (const cli of ["codex", "claude", "agy"] as const)
      row(cli, "", names[cli], "Installed agents", <TerminalSquare size={16} />, !services.agents[cli])
  for (const id of services.flint) row("flint", id, shortModel(id), "Local · Flint", <Cpu size={16} />)
  if (services.router && routerModel)
    row("openrouter", routerModel, shortModel(routerModel), "OpenRouter", <Globe size={16} />)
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
        <ChevronDown size={14} />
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
      <ModelSelector.Trigger className="pick" variant="ghost" size="sm">
        <span className="pickIcon">{active?.icon}</span>
        <span className="ellipsis">{active?.name || "Choose model"}</span>
        <ChevronDown size={13} />
      </ModelSelector.Trigger>
      <ModelSelector.Popover placement="top start" className="min-w-[246px]">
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
      </ModelSelector.Popover>
    </ModelSelector>
  )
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
        <ChatMessage.Bubble className="balloon">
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
  const actions = line.activity?.filter((message) => {
    const old = message.match(/^Using the account default (\S+) because (\S+) is unavailable\.$/)
    if (!old) return true
    fallback ??= { used: old[1], requested: old[2] }
    return false
  })
  return (
    <ChatMessage.Assistant className="assistant">
      <ChatMessage.Body className="responseBody">
        {!!actions?.length && (
          <details className="log">
            <summary>
              <ChevronRight size={13} aria-hidden />
              {actions.length} {actions.length === 1 ? "action" : "actions"}
            </summary>
            <ol>
              {actions.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ol>
          </details>
        )}
        {busy && !line.text && !paused ? (
          <ChatLoader.Dots />
        ) : line.text ? (
          <Suspense fallback={<ChatLoader.Dots />}>
            <Markdown text={line.text} streaming={busy} />
          </Suspense>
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
                {copied ? <Check /> : <Copy />}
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
  thread?: Thread
  project?: Project
  taskHeading?: ReactNode
  character?: Character
  startProject: (create: boolean) => void
  settings: () => void
  choice: Choice
  select: (v: Choice) => void
  services: Services
  routerModel: string
  send: (text: string, fork?: number, writing?: Writing, access?: Access) => Promise<void>
  decide: (id: string, allow: boolean) => Promise<void>
  stop: () => void
  cast: () => void
  notify: (s: string) => void
}
const taskIdeas = [
  { title: "Explore project", icon: BookOpen, text: "Walk me through this project. Where should I start?" },
  {
    title: "Review changes",
    icon: GitBranch,
    text: "Review the current changes for bugs and missing tests.",
  },
  {
    title: "Run tests",
    icon: FlaskConical,
    text: "Run the project's tests and summarize any failures. Don't change the code.",
  },
]
const codeIdeas = [
  { title: "Explain code", icon: BookOpen, text: "Explain how this code works." },
  { title: "Review code", icon: GitBranch, text: "Review this code for bugs and edge cases." },
  { title: "Write tests", icon: FlaskConical, text: "Write tests for this code, including edge cases." },
]
const ideas = [
  {
    title: "Write",
    icon: PenLine,
    text: "Write the opening of a mystery about a letter delivered twenty years late.",
  },
  {
    title: "Brainstorm",
    icon: Lightbulb,
    text: "Give me five unexpected ideas for a short story set entirely on a train.",
  },
  {
    title: "Explain",
    icon: MessagesSquare,
    text: "Explain a difficult concept using an everyday analogy. Start with ",
  },
]
function PromptIdeas({ onPick }: { onPick: (text: string) => void }) {
  return (
    <Dropdown>
      <Button size="sm" variant="ghost" className="ideaTrigger" aria-label="Prompt ideas">
        <Lightbulb size={16} /> Ideas
      </Button>
      <Dropdown.Popover placement="bottom start" className="ideaMenu">
        <Dropdown.Menu aria-label="Prompt ideas">
          {ideas.map(({ icon: Icon, title, text }) => (
            <Dropdown.Item key={title} id={title} textValue={title} onAction={() => onPick(text)}>
              <Icon className="size-4 shrink-0 text-muted" />
              <div className="flex flex-col gap-0.5">
                <Label>{title}</Label>
                <Description>
                  {text.trimEnd()}
                  {text.endsWith(" ") ? "…" : ""}
                </Description>
              </div>
            </Dropdown.Item>
          ))}
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  )
}

export function Conversation(props: ConversationProps) {
  const { thread, project, character, choice } = props
  const cache = "draft." + (thread?.id || character?.id || project?.id || (agent ? "agent" : "chat"))
  const [brief, update] = useState(() => localStorage.getItem(cache) || "")
  const [attachment, attach] = useState<{ name: string; text: string }>()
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
  const [fork, branch] = useState<number>()
  const [sending, wait] = useState(false)
  const [error, fail] = useState("")
  const busy = thread?.messages.at(-1)?.status === "running"
  const root = useRef<HTMLDivElement>(null)
  const upload = useRef<HTMLInputElement>(null)
  const cli = isCLI(choice.engine)
  const ready = cli
    ? !!props.services.agents[choice.engine]
    : choice.engine === "flint"
      ? props.services.flint.includes(choice.model)
      : props.services.router && !!choice.model
  const empty = !thread && !character
  const newChat = empty && !agent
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
  function edit(i: number) {
    set(thread!.messages[i].text)
    branch(i)
    focus(true)
  }
  async function submit() {
    if (sending || busy || !brief.trim()) return
    if (agent && !project) {
      props.startProject(false)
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
        brief.trim() + (attachment ? "\n\nFile: " + attachment.name + "\n" + attachment.text : ""),
        fork,
        undefined,
        cli ? access : undefined,
      )
      set("")
      attach(undefined)
      branch(undefined)
      focus()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  async function addFile(f?: File) {
    if (!f) return
    if (f.size > 92000) return fail("Choose a text file under 92 KB.")
    const text = await f.text()
    if (/[\u0000\uFFFD]/.test(text)) return fail("Only plain text and code can be attached.")
    attach({ name: f.name, text })
    focus(true)
  }
  const list: Line[] =
    thread?.messages || (character?.greeting ? [{ role: "assistant", text: character.greeting }] : [])
  return (
    <section className={"conversation " + (empty ? "fresh" : "ongoing")} ref={root}>
      {empty && agent && !project && (
        <div className="welcome">
          <div className="starters">
            <div className="welcomeTitle">
              <LatentMark />
              <h2>Start with a project</h2>
              <p>Open a folder or create a Git repository on this Mac.</p>
            </div>
            <div className="projectButtons">
              <Button variant="secondary" onPress={() => props.startProject(false)}>
                <FolderOpen /> Open folder
              </Button>
              <Button onPress={() => props.startProject(true)}>
                <FolderPlus /> New project
              </Button>
            </div>
          </div>
        </div>
      )}
      {!empty && (
        <ChatConversation aria-label="Messages" className="transcript">
          <ChatConversation.Content className="contentWidth messages">
            {character && (
              <button className="personaLabel" onClick={props.cast}>
                <UserRound size={14} />
                {character.title}
              </button>
            )}
            {list.map((line, i) => (
              <Bubble
                key={i}
                line={line}
                paused={!!thread?.approval}
                notify={props.notify}
                branch={thread && !busy ? () => edit(i) : undefined}
                retry={!busy && i > 0 && list[i - 1].role === "user" ? () => edit(i - 1) : undefined}
              />
            ))}
          </ChatConversation.Content>
          <ChatConversation.ScrollButton aria-label="Scroll to bottom" />
        </ChatConversation>
      )}
      {(!agent || project) && (
        <div className="contentWidth writebox">
          {newChat && <ChatGreeting />}
          {props.taskHeading}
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
          {agent && !cli && (
            <div className="notice">Model only · Attach text or code for context. No project tools.</div>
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
                onKeyDownCapture={(e) => {
                  if (e.nativeEvent.isComposing && e.key === "Enter") e.stopPropagation()
                }}
              >
                {attachment && (
                  <PromptInput.Attachments className="fileList">
                    <div className="filePill">
                      <FileText size={15} />
                      <span className="ellipsis">{attachment.name}</span>
                      <IconButton label="Remove file" onPress={() => attach(undefined)}>
                        <X />
                      </IconButton>
                    </div>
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
                  <PromptInput.Action
                    variant="ghost"
                    aria-label="Attach text or code"
                    tooltip="Attach text or code"
                    onPress={() => upload.current?.click()}
                  >
                    <Paperclip size={17} />
                  </PromptInput.Action>
                  <input
                    type="file"
                    ref={upload}
                    hidden
                    onChange={(e) => {
                      void addFile(e.target.files?.[0])
                      e.target.value = ""
                    }}
                  />
                  {newChat ? (
                    <PromptIdeas
                      onPick={(text) => {
                        set(brief.trim() ? brief + "\n\n" + text : text)
                        focus(true)
                      }}
                    />
                  ) : (
                    <Models {...props} />
                  )}
                </PromptInput.ToolbarStart>
                <PromptInput.ToolbarEnd>
                  {newChat && <Models {...props} />}
                  {cli && <AccessMenu value={access} change={changeAccess} busy={busy || sending} />}
                  <Tooltip delay={450}>
                    <PromptInput.Send
                      aria-label={busy ? "Stop generating" : "Send message"}
                      isDisabled={!busy && !brief.trim()}
                      className="send"
                    >
                      {busy ? <Square size={14} /> : <ArrowUp size={19} />}
                    </PromptInput.Send>
                    <Tooltip.Content>{busy ? "Stop generating" : "Send message"}</Tooltip.Content>
                  </Tooltip>
                </PromptInput.ToolbarEnd>
              </PromptInput.Toolbar>
            </PromptInput.Shell>
          </PromptInput>
          {empty && project && (
            <PromptSuggestion className="taskIdeas">
              <PromptSuggestion.Items className="ideas">
                {(cli ? taskIdeas : codeIdeas).map(({ icon: Icon, title, text }) => (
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
