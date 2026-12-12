import type { Writing } from "../protocol/manuscript"
import { useState, useEffect, useRef } from "react"
import { Button, Modal } from "@heroui/react"
import {
  SquarePen,
  Search,
  Settings,
  PanelLeft,
  BookOpen,
  Plus,
  FolderOpen,
  Folder,
  Monitor,
  ChevronDown,
  MoreHorizontal,
  PenLine,
  RefreshCw,
  FileDiff,
  Globe,
  Sun,
  Moon,
  UserRound,
  Ellipsis,
} from "lucide-react"
import { ModelSettings } from "./ModelSettings"
import { Review, ProjectDialog } from "../../apps/agent/Projects"
import {
  api,
  usePref,
  agent,
  appName,
  surface,
  native,
  Dialog,
  Field,
  IconButton,
  shortModel,
} from "./shared"
import {
  names,
  type Item,
  type Story,
  type Character,
  type Thread,
  type Services,
  type Project,
  type Snapshot,
  type Choice,
  type Send,
  type Access,
} from "../protocol"
import { Conversation, type ConversationProps } from "./Conversation"

const byDate = (a: Item, b: Item) => b.updated - a.updated
const empty: Services = { flint: [], agents: {}, router: false }
function Preferences({
  close,
  services,
  update,
  model,
  setModel,
  theme,
  setTheme,
}: {
  close: () => void
  services: Services
  update: (v: Services) => void
  model: string
  setModel: (v: string) => void
  theme: string
  setTheme: (s: string) => void
}) {
  const [key, type] = useState(""),
    [id, edit] = useState(model),
    [error, fail] = useState(""),
    [busy, pending] = useState(false)
  async function refresh() {
    pending(true)
    try {
      update(await api<Services>("models"))
    } catch (e) {
      fail(String(e))
    } finally {
      pending(false)
    }
  }
  async function apply() {
    pending(true)
    try {
      if (key.trim()) update(await api<Services>("router", { key: key.trim() }))
      setModel(id.trim())
      close()
    } catch (e) {
      fail(String(e))
    } finally {
      pending(false)
    }
  }
  return (
    <Dialog title="Settings" close={close}>
      <Modal.Body className="gap-4">
        <div className="bar">
          <b>Appearance</b>
          <span className="space" />
          <Button
            size="sm"
            variant={theme === "dark" ? "secondary" : "ghost"}
            onPress={() => setTheme("dark")}
          >
            <Moon />
            Dark
          </Button>
          <Button
            size="sm"
            variant={theme === "light" ? "secondary" : "ghost"}
            onPress={() => setTheme("light")}
          >
            <Sun />
            Light
          </Button>
        </div>
        <div>
          <div className="bar">
            <b>This Mac</b>
            <span className="space" />
            <IconButton label="Refresh connections" disabled={busy} onPress={refresh}>
              <RefreshCw />
            </IconButton>
          </div>
          <div className="service">
            Flint<span>{services.flint.length ? shortModel(services.flint[0]) : "No model running"}</span>
          </div>
          {agent &&
            (["codex", "claude", "agy"] as const).map((e) => (
              <div className="service" key={e}>
                {names[e]}
                <span>{services.agents[e] ? "CLI installed" : "Not installed"}</span>
              </div>
            ))}
          <p className="sub">
            {agent
              ? "Coding agents use the sign-in and permissions of their official clients."
              : "Load a model in Flint and refresh here to use it locally."}
          </p>
        </div>
        <div className="bar">
          <b>OpenRouter</b>
          <span className="space" />
          {services.router && (
            <Button
              size="sm"
              variant="ghost"
              onPress={async () => {
                try {
                  update(await api<Services>("router", { key: "" }))
                  type("")
                } catch (e) {
                  fail(String(e))
                }
              }}
            >
              Remove key
            </Button>
          )}
        </div>
        <Field
          title="API key"
          secret
          hint={services.router ? "Connected · enter a replacement" : "sk-or-…"}
          value={key}
          set={type}
        />
        <Field title="Model ID" hint="provider/model-name" value={id} set={edit} limit={255} />
        <p className="sub">
          Keys entered here are stored in macOS Keychain. Selecting OpenRouter sends the conversation to that
          service and may incur charges.
        </p>
        {error && <p className="error">{error}</p>}
      </Modal.Body>
      <Modal.Footer>
        <Button variant="ghost" onPress={close}>
          Cancel
        </Button>
        <Button onPress={apply} isDisabled={busy || (!!key && !id.trim())}>
          Save
        </Button>
      </Modal.Footer>
    </Dialog>
  )
}

const subject = { chat: "chat", scenes: "story", agent: "task" }[surface]
export default function App({ scenes }: { scenes?: typeof import("../../apps/scenes") }) {
  const [items, replace] = useState<Item[]>([])
  const [services, configure] = useState<Services>(empty)
  const [loaded, load] = useState(false),
    [problem, report] = useState("")
  const [collapsed, collapse] = usePref(surface + ".closed", false)
  const [mobile, slide] = useState(false)
  const [theme, themeTo] = usePref("theme", "dark")
  const [routerModel, setModel] = usePref("routerModel", "")
  const [projectId, projectTo] = usePref("project", "")
  const [threadId, switchTo] = useState("")
  const [storyId, openStory] = useState("")
  const [characterId, choose] = useState("")
  const [prefer, select] = usePref<Choice>(surface + ".model", {
    engine: agent ? "codex" : "flint",
    model: "",
  })
  const [custom, edit] = useState<Character>()
  const [dialog, modal] = useState("")
  const [settingsPage, setSettingsPage] = useState(!agent && !native && location.hash === "#settings")
  useEffect(() => {
    if (agent || native) return
    const sync = () => {
      setSettingsPage(location.hash === "#settings")
      slide(false)
    }
    window.addEventListener("hashchange", sync)
    return () => window.removeEventListener("hashchange", sync)
  }, [])
  function openPreferences() {
    slide(false)
    if (agent) {
      modal("settings")
      return
    }
    if (settingsPage) return
    if (!native) history.pushState({ fromWorkspace: true }, "", "#settings")
    setSettingsPage(true)
  }
  function exitPreferences() {
    if (!settingsPage) return
    setSettingsPage(false)
    if (!native && location.hash === "#settings") {
      if (history.state?.fromWorkspace) history.back()
      else history.replaceState(null, "", location.pathname)
    }
  }
  const [query, search] = useState("")
  const [target, focus] = useState<Item>()
  const [review, inspect] = useState(false)
  const [toast, alert] = useState("")
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const notice = (v: string) => {
    clearTimeout(timer.current)
    alert(v)
    timer.current = setTimeout(() => alert(""), 3300)
  }
  function upsert(item: Item) {
    replace((old) =>
      old.some((i) => i.id === item.id && i.updated >= item.updated)
        ? old
        : [item, ...old.filter((i) => i.id !== item.id)].sort(byDate),
    )
  }
  async function refresh() {
    try {
      const state = await api<Snapshot>("state", { app: surface })
      replace((old) =>
        state.items.map((i) => old.find((o) => o.id === i.id && o.updated > i.updated) || i).sort(byDate),
      )
      configure(state.services)
      report("")
      load(true)
    } catch (e) {
      report((e as Error).message)
    }
  }
  useEffect(() => {
    document.title = appName
    void refresh()
    window.addEventListener("focus", refresh)
    return () => window.removeEventListener("focus", refresh)
  }, [])
  useEffect(() => {
    document.documentElement.className = theme
    native?.postMessage({ action: "theme", theme })
  }, [theme])

  const threads = items.filter((i): i is Thread => i.kind === "thread" && i.app === surface)
  const projects = items.filter((i): i is Project => i.kind === "project")
  const project = projects.find((p) => p.id === projectId)
  const characters = items.filter((i): i is Character => i.kind === "character")
  const character = characters.find((c) => c.id === characterId)
  const stories = items.filter((i): i is Story => i.kind === "story")
  const story = stories.find((s) => s.id === storyId)
  const thread = story ? threads.find((t) => t.story === story.id) : threads.find((t) => t.id === threadId)
  const inLibrary = !!scenes && (!!story || (!thread && !character))
  const active = threads
    .filter((t) => t.messages.at(-1)?.status === "running")
    .map((t) => t.id)
    .sort()
    .join(",")
  useEffect(() => {
    if (!active) return
    let mounted = true
    let id: ReturnType<typeof setTimeout>
    async function poll() {
      try {
        await Promise.all(
          active.split(",").map(async (id) => {
            const t = await api<Thread>("poll", { id })
            if (mounted) {
              upsert(t)
              report("")
            }
          }),
        )
      } catch {
        if (mounted) report("The local runner disconnected.")
      }
      if (mounted) id = setTimeout(poll, document.hidden ? 1000 : 125)
    }
    void poll()
    return () => {
      mounted = false
      clearTimeout(id)
    }
  }, [active])
  const choice: Choice =
    prefer.engine === "flint" && !prefer.model
      ? { engine: "flint", model: services.flint[0] || "" }
      : prefer.engine === "openrouter"
        ? { engine: "openrouter", model: routerModel }
        : prefer
  function close() {
    modal("")
    edit(undefined)
    focus(undefined)
    search("")
  }
  const navigation = useRef(0)
  function fresh() {
    exitPreferences()
    navigation.current++
    slide(false)
    close()
    openStory("")
    choose("")
    switchTo("")
  }
  function library(s?: Story) {
    fresh()
    if (s) openStory(s.id)
  }
  function create() {
    if (!scenes) return fresh()
    exitPreferences()
    slide(false)
    modal("story")
  }
  function talk(c: Character) {
    fresh()
    choose(c.id)
  }
  function pick(p: Project) {
    fresh()
    projectTo(p.id)
    inspect(false)
  }
  function visit(t: Thread) {
    fresh()
    switchTo(t.id)
    choose(t.character || "")
    if (t.project) projectTo(t.project)
    if (t.story) openStory(t.story)
    select(t.choice)
  }
  function more(i: Item) {
    focus(i)
    modal("manage")
    search(i.title)
  }
  function remove(i: Item) {
    focus(i)
    modal("delete")
  }
  async function erase() {
    if (!target) return
    try {
      await api("delete", { id: target.id })
      if (target.id === threadId || target.id === projectId || target.id === characterId) {
        choose("")
        switchTo("")
      }
      if (target.id === storyId) library()
      localStorage.removeItem("story." + target.id)
      localStorage.removeItem("dismiss." + target.id)
      localStorage.removeItem("draft." + target.id)
      if (target.id === projectId) projectTo("")
      close()
      await refresh()
    } catch (e) {
      notice(String(e))
    }
  }
  function startProject(create: boolean) {
    slide(false)
    modal(create ? "create" : "open")
  }
  async function save<T extends Character | Story>(item: T) {
    const result = await api<T>("save", item)
    upsert(result)
    return result
  }
  async function send(prompt: string, fork?: number, writing?: Writing, access?: Access) {
    const data: Send = {
      app: surface,
      writing,
      prompt,
      choice,
      access,
      thread: thread?.id,
      character: character?.id,
      story: story?.id,
      project: project?.id,
      fork,
    }
    const startedAt = navigation.current
    const t = await api<Thread>("send", data)
    upsert(t)
    if (!story && navigation.current === startedAt) switchTo(t.id)
  }
  function stop() {
    if (thread) void api("stop", { id: thread.id }).catch((e) => notice(String(e)))
  }
  const chat: ConversationProps = {
    thread,
    project,
    character,
    choice,
    select,
    services,
    routerModel,
    send,
    decide: async (requestId, allow) => {
      if (thread) upsert(await api<Thread>("permission", { id: thread.id, requestId, allow }))
    },
    stop,
    startProject,
    notify: notice,
    cast: () => edit(character),
    settings: openPreferences,
  }
  const libraryProps = { characters, stories, save, remove, open: library, edit, talk, notify: notice }
  function toggle() {
    if (matchMedia("(max-width: 760px)").matches) slide((v) => !v)
    else collapse(!collapsed)
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (mobile) slide(false)
        else if (!dialog && !custom) exitPreferences()
      }
      if ((!e.metaKey && !e.ctrlKey) || dialog || custom) return
      switch (e.key.toLowerCase()) {
        case "n":
          e.preventDefault()
          create()
          break
        case "k":
          e.preventDefault()
          modal("search")
          break
        case "b":
          e.preventDefault()
          toggle()
          break
        case ",":
          e.preventDefault()
          openPreferences()
          break
      }
    }
    window.addEventListener("keydown", key)
    return () => window.removeEventListener("keydown", key)
  })
  function threadRow(t: Thread) {
    return (
      <div className={"threadRow " + (t.id === threadId && !settingsPage ? "current" : "")} key={t.id}>
        <button className="threadBtn" onClick={() => visit(t)}>
          {t.messages.at(-1)?.status === "running" && (
            <i
              className={t.approval ? "dot waiting" : "dot"}
              title={t.approval ? "Permission requested" : "Working"}
            />
          )}
          <span className="ellipsis">{t.title}</span>
        </button>
        <IconButton label={"Manage " + t.title} onPress={() => more(t)}>
          <Ellipsis />
        </IconButton>
      </div>
    )
  }
  const recents = threads.filter((t) => !t.story)
  const filtered = items
    .filter((i) => i.kind !== "thread" || !i.story)
    .filter(
      (i) =>
        !query ||
        [
          i.title,
          i.kind === "thread" ? i.messages.map((m) => m.text).join(" ") : i.kind === "story" ? i.text : "",
        ]
          .join(" ")
          .toLowerCase()
          .includes(query.toLowerCase()),
    )
  const title = agent ? project?.title || "Latent Agent" : story?.title || character?.title || thread?.title
  return (
    <div
      className={`shell ${surface} ${collapsed ? "narrow" : ""} ${mobile ? "showNav" : ""} ${native ? "native" : "web"}`}
    >
      {mobile && <button aria-label="Close sidebar" className="scrim" onClick={() => slide(false)} />}
      <aside className="side">
        <div className="brand">
          <img src="/latent.svg" alt="" />
          {appName}
          <span className="space" />
          <IconButton label="Collapse sidebar" onPress={toggle}>
            <PanelLeft />
          </IconButton>
        </div>
        <nav>
          {scenes ? (
            <button
              className={"navBtn" + (inLibrary && !story && !settingsPage ? " new" : "")}
              onClick={() => library()}
            >
              <BookOpen /> Library
            </button>
          ) : (
            <button className="navBtn new" onClick={fresh}>
              <SquarePen />
              New {subject}
              <kbd>⌘ N</kbd>
            </button>
          )}
          <button className="navBtn" onClick={() => modal("search")}>
            <Search />
            Search<kbd>⌘ K</kbd>
          </button>
          {agent && (
            <button className="navBtn" onClick={() => startProject(false)}>
              <FolderOpen />
              Open project
            </button>
          )}
        </nav>
        <div className="sideScroll">
          {agent ? (
            <>
              <div className="group">
                <span>Projects</span>
                <IconButton label="Create project" onPress={() => startProject(true)}>
                  <Plus />
                </IconButton>
              </div>
              {projects.map((p) => (
                <div key={p.id}>
                  <div className={"threadRow " + (project === p ? "current" : "")}>
                    <button className="threadBtn" onClick={() => pick(p)}>
                      <Folder />
                      <span className="ellipsis">{p.title}</span>
                    </button>
                    <IconButton label={"Manage " + p.title} onPress={() => more(p)}>
                      <Ellipsis />
                    </IconButton>
                  </div>
                  {project === p && (
                    <div className="children">{recents.filter((t) => t.project === p.id).map(threadRow)}</div>
                  )}
                </div>
              ))}
              {!projects.length && (
                <button className="minor" onClick={() => startProject(true)}>
                  <Plus />
                  Create project
                </button>
              )}
            </>
          ) : (
            <>
              {scenes && !!stories.length && (
                <>
                  <div className="group">
                    Stories
                    <IconButton label="Create story" onPress={create}>
                      <Plus />
                    </IconButton>
                  </div>
                  {stories.slice(0, 5).map((s) => (
                    <button
                      className={"navBtn compact" + (story === s ? " new" : "")}
                      key={s.id}
                      onClick={() => library(s)}
                    >
                      <BookOpen />
                      <span className="ellipsis">{s.title}</span>
                    </button>
                  ))}
                </>
              )}
              {scenes && !!characters.length && (
                <>
                  <div className="group">
                    Characters
                    <IconButton label="Add character" onPress={() => edit(scenes.blank)}>
                      <Plus />
                    </IconButton>
                  </div>
                  {characters.slice(0, 5).map((c) => (
                    <button key={c.id} className="navBtn compact" onClick={() => talk(c)}>
                      <UserRound />
                      <span className="ellipsis">{c.title}</span>
                    </button>
                  ))}
                </>
              )}
              <div className="group">{scenes ? "Roleplay" : "Recent"}</div>
              {recents.length ? (
                recents.map(threadRow)
              ) : (
                <p className="emptyList">
                  {scenes ? "Choose a character to start a scene." : "Your chats will appear here."}
                </p>
              )}
            </>
          )}
        </div>
        {!agent && (
          <button
            className={"navBtn prefsNav" + (settingsPage ? " current" : "")}
            aria-current={settingsPage ? "page" : undefined}
            aria-label="Settings"
            onClick={openPreferences}
          >
            <Settings />
            Settings<kbd>⌘ ,</kbd>
          </button>
        )}
        <div className="sideFoot">
          <button onClick={openPreferences} className="computer">
            <span className="displayIcon">
              <Monitor />
              <i className={"dot " + (!loaded || problem ? "off" : "")} />
            </span>
            <span>
              <b>This Mac</b>
              <small>{problem ? "Disconnected" : loaded ? "Local runner" : "Connecting…"}</small>
            </span>
          </button>
          {agent && (
            <IconButton label="Settings" onPress={openPreferences}>
              <Settings />
            </IconButton>
          )}
        </div>
      </aside>
      <main className="main bg-surface shadow-surface">
        {settingsPage && (
          <ModelSettings
            previous={scenes ? "Scenes" : "Chat"}
            back={exitPreferences}
            toggleSidebar={toggle}
            services={services}
            update={configure}
            model={routerModel}
            setModel={setModel}
            theme={theme}
            setTheme={themeTo}
          />
        )}
        <header className="top" hidden={settingsPage}>
          <div className="left">
            <span className="expand">
              <IconButton label="Show sidebar" onPress={toggle}>
                <PanelLeft />
              </IconButton>
            </span>
            {agent && project ? (
              <button className="projectTitle ellipsis" onClick={() => modal("search")}>
                <Folder size={15} />
                {title}
                <ChevronDown size={14} />
              </button>
            ) : (
              <span className="ellipsis">{!agent && title}</span>
            )}
          </div>
          <div className="headActions">
            {agent && project && (
              <IconButton label="Project changes" active={review} onPress={() => inspect(!review)}>
                <FileDiff />
              </IconButton>
            )}
            {native && (
              <IconButton label="Browser" onPress={() => native?.postMessage({ action: "browser" })}>
                <Globe />
              </IconButton>
            )}
            {character && (
              <IconButton label="Edit character" onPress={() => edit(character)}>
                <PenLine />
              </IconButton>
            )}
            {thread && !story && (
              <IconButton label="Conversation options" onPress={() => more(thread)}>
                <MoreHorizontal />
              </IconButton>
            )}
            <span className="quickNew">
              <IconButton label={"New " + subject} onPress={create}>
                <SquarePen />
              </IconButton>
            </span>
          </div>
        </header>
        {problem ? (
          <div className="disconnected" hidden={settingsPage}>
            <h2>{problem}</h2>
            <Button variant="secondary" onPress={refresh}>
              <RefreshCw />
              Retry
            </Button>
          </div>
        ) : !loaded ? (
          <div className="disconnected" hidden={settingsPage}>
            Connecting to this Mac…
          </div>
        ) : (
          <div className="workspace" hidden={settingsPage}>
            {scenes && inLibrary ? (
              story ? (
                <scenes.Manuscript
                  record={upsert}
                  key={story.id}
                  story={story}
                  {...libraryProps}
                  chat={chat}
                />
              ) : (
                <scenes.Scenes {...libraryProps} create={() => modal("story")} />
              )
            ) : (
              <Conversation key={threadId || characterId || projectId || "new"} {...chat} />
            )}
            {agent && project && review && (
              <Review
                project={project}
                close={() => inspect(false)}
                revision={thread?.messages.at(-1)?.status || ""}
              />
            )}
          </div>
        )}
      </main>
      {scenes && dialog === "story" && <scenes.NewStory {...libraryProps} close={close} />}
      {agent && dialog === "settings" && (
        <Preferences
          close={close}
          services={services}
          update={configure}
          model={routerModel}
          setModel={setModel}
          theme={theme}
          setTheme={themeTo}
        />
      )}
      {dialog === "search" && (
        <Dialog title="Search" close={close} wide>
          <Modal.Body>
            <input
              aria-label="Search"
              className="field"
              autoFocus
              placeholder={
                agent
                  ? "Search tasks and projects…"
                  : scenes
                    ? "Search stories, characters and roleplay…"
                    : "Search chats…"
              }
              value={query}
              onChange={(e) => search(e.target.value)}
            />
            {filtered.slice(0, 80).map((i) => (
              <button
                className="searchRow"
                key={i.id}
                onClick={() =>
                  i.kind === "thread"
                    ? visit(i)
                    : i.kind === "story"
                      ? library(i)
                      : i.kind === "project"
                        ? pick(i)
                        : talk(i)
                }
              >
                <span className="ellipsis">{i.title}</span>
                <small>{i.kind}</small>
              </button>
            ))}
            {!filtered.length && <p className="sub">No results yet.</p>}
          </Modal.Body>
        </Dialog>
      )}
      {target && dialog === "manage" && (
        <Dialog title={target.kind === "thread" ? "Conversation" : "Project"} close={close}>
          <Modal.Body>
            {target.kind === "thread" ? (
              <Field title="Title" value={query} set={search} auto limit={130} />
            ) : (
              target.kind === "project" && <code className="path">{target.path}</code>
            )}
          </Modal.Body>
          <Modal.Footer>
            <Button variant="danger-soft" onPress={() => remove(target)}>
              {target.kind === "project" ? "Remove" : "Delete"}
            </Button>
            <span className="space" />
            <Button variant="ghost" onPress={close}>
              Close
            </Button>
            {target.kind === "thread" && (
              <Button
                isDisabled={!query.trim()}
                onPress={async () => {
                  try {
                    upsert(await api<Thread>("rename", { id: target.id, title: query }))
                    close()
                  } catch (e) {
                    notice(String(e))
                  }
                }}
              >
                Save
              </Button>
            )}
          </Modal.Footer>
        </Dialog>
      )}
      {target && dialog === "delete" && (
        <Dialog
          title={target.kind === "project" ? "Remove project?" : "Delete " + target.kind + "?"}
          close={close}
        >
          <Modal.Body>
            <p className="sub">
              {target.kind === "project"
                ? "This removes its tasks from Latent. Project files stay on disk."
                : target.kind === "story"
                  ? "This deletes the manuscript and its saved versions. Past assistant threads will remain in your history."
                  : "This permanently deletes “" + target.title + "”."}
            </p>
          </Modal.Body>
          <Modal.Footer>
            <Button variant="ghost" onPress={close}>
              Cancel
            </Button>
            <Button variant="danger" onPress={erase}>
              {target.kind === "project" ? "Remove" : "Delete"}
            </Button>
          </Modal.Footer>
        </Dialog>
      )}
      {(dialog === "open" || dialog === "create") && (
        <ProjectDialog
          close={close}
          create={dialog === "create"}
          done={(p) => {
            upsert(p)
            pick(p)
          }}
        />
      )}
      {scenes && custom && (
        <scenes.CharacterEditor
          {...libraryProps}
          initial={custom}
          close={close}
          done={(c) => {
            close()
            if (!custom.id) talk(c)
          }}
        />
      )}
      {toast && (
        <div className="appToast" role="status">
          {toast}
        </div>
      )}
    </div>
  )
}
