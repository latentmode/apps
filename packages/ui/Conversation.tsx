import type { Writing } from "../protocol/manuscript"
import { useRef, useState, useEffect, lazy, Suspense, type ReactNode } from "react"
import { Button, Description, Dropdown, Label, Modal, Tooltip } from "@heroui/react"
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
  ChevronDown,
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
  type Mode,
  type Line,
  names,
  isCLI,
} from "../protocol"
import { Dialog, agent, IconButton, shortModel } from "./shared"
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
  branch,
  retry,
  apply,
  notify,
}: {
  line: Line
  branch?: () => void
  retry?: () => void
  apply?: () => void
  notify: (s: string) => void
}) {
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
  return (
    <ChatMessage.Assistant className="assistant">
      {line.activity?.length ? (
        <details className="log">
          <summary>
            {line.activity.length} {line.activity.length === 1 ? "action" : "actions"}
          </summary>
          {line.activity.map((s, i) => (
            <div key={i}>{s}</div>
          ))}
        </details>
      ) : null}
      <ChatMessage.Body className="responseBody">
        {busy && !line.text ? (
          <ChatLoader.Dots />
        ) : line.text ? (
          <Suspense fallback={<ChatLoader.Dots />}>
            <Markdown text={line.text} streaming={busy} />
          </Suspense>
        ) : null}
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
          </ChatMessageActions>
        )}
      </ChatMessage.Body>
    </ChatMessage.Assistant>
  )
}

export interface ConversationProps {
  thread?: Thread
  project?: Project
  character?: Character
  startProject: (create: boolean) => void
  settings: () => void
  choice: Choice
  select: (v: Choice) => void
  services: Services
  routerModel: string
  send: (text: string, mode: Mode, fork?: number, writing?: Writing) => Promise<void>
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
  const [mode, setMode] = useState<Mode>("plan")
  const [fork, branch] = useState<number>()
  const [confirm, ask] = useState(false)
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
  useEffect(() => {
    if (!cli) setMode("plan")
  }, [cli])
  function edit(i: number) {
    set(thread!.messages[i].text)
    branch(i)
    focus(true)
  }
  async function submit(approved = false) {
    if (sending || busy || !brief.trim()) return
    if (agent && !project) {
      props.startProject(false)
      return
    }
    if (!ready) {
      props.settings()
      return
    }
    if (mode === "build" && !approved) {
      ask(true)
      return
    }
    ask(false)
    wait(true)
    fail("")
    try {
      await props.send(
        brief.trim() + (attachment ? "\n\nFile: " + attachment.name + "\n" + attachment.text : ""),
        mode,
        fork,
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
      {empty && agent && (
        <div className="welcome">
          <PromptSuggestion className="starters">
            <PromptSuggestion.Header className="welcomeTitle">
              <LatentMark />
              <PromptSuggestion.Title>
                {project ? "What are we building?" : "Start with a project"}
              </PromptSuggestion.Title>
              {!project && (
                <PromptSuggestion.Description>
                  Open a folder or create a new project on this Mac.
                </PromptSuggestion.Description>
              )}
            </PromptSuggestion.Header>
            {!project ? (
              <div className="projectButtons">
                <Button variant="secondary" onPress={() => props.startProject(false)}>
                  <FolderOpen /> Open folder
                </Button>
                <Button onPress={() => props.startProject(true)}>
                  <FolderPlus /> New project
                </Button>
              </div>
            ) : (
              <PromptSuggestion.Items className="ideas">
                {taskIdeas.map(({ icon: Icon, title, text }) => (
                  <PromptSuggestion.Item
                    key={title}
                    aria-label={title}
                    showEndIcon={false}
                    onPress={() => {
                      set(text)
                      focus(true)
                    }}
                  >
                    <Icon />
                    {title}
                  </PromptSuggestion.Item>
                ))}
              </PromptSuggestion.Items>
            )}
          </PromptSuggestion>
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
                        ? "Describe a task or ask about this project…"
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
                  {cli && (
                    <button
                      type="button"
                      className={"mode " + mode}
                      onClick={() => setMode(mode === "plan" ? "build" : "plan")}
                      title={mode === "plan" ? "Switch to Build" : "Switch to Plan"}
                    >
                      {mode === "plan" ? "Plan" : "Build"}
                      <ChevronDown size={13} />
                    </button>
                  )}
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
        </div>
      )}
      {confirm && (
        <Dialog title="Allow this build?" close={() => ask(false)}>
          <Modal.Body>
            <p className="sub">
              {names[choice.engine]} can change files and run commands under its own permissions for this
              request. Use a trusted project.
            </p>
            <code className="path">{project?.path}</code>
          </Modal.Body>
          <Modal.Footer>
            <Button variant="ghost" onPress={() => ask(false)}>
              Cancel
            </Button>
            <Button onPress={() => void submit(true)}>Allow build</Button>
          </Modal.Footer>
        </Dialog>
      )}
    </section>
  )
}
