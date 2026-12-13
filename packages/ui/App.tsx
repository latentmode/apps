import type { Writing } from "../protocol/manuscript"
import { useState, useEffect, useEffectEvent, useRef, useLayoutEffect } from "react"
import { Button, Modal } from "@heroui/react"
import {
  SquarePen,
  Search,
  Settings,
  PanelLeft,
  BookOpen,
  Plus,
  Monitor,
  MoreHorizontal,
  PenLine,
  RefreshCw,
  FileDiff,
  Globe,
  Ellipsis,
  ArrowDownToLine,
  RotateCw,
} from "lucide-react"
import { LatentMark } from "./Artwork"
import { ModelSettings } from "./ModelSettings"
import { Review, ProjectDialog, ProjectMenu, useProjectGit } from "../../apps/agent/Projects"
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
  type AppUpdateState,
} from "./shared"
import {
  type Item,
  type Story,
  type Character,
  type Thread,
  type Services,
  type Project,
  type Snapshot,
  type ReplyUpdate,
  type BrowserCommand,
  cursor,
  mergeReply,
  type Choice,
  type Send,
  type Access,
  type ThinkingEffort,
} from "../protocol"
import { Conversation, type ConversationProps } from "./Conversation"

const byDate = (a: Item, b: Item) => b.updated - a.updated
const empty: Services = { flint: [], agents: {}, router: false }
const subject = { chat: "chat", scenes: "story", agent: "chat" }[surface]
const pane = agent && window.webkit?.messageHandlers?.agentPane
const browser = pane ? crypto.randomUUID() : undefined

async function executeInPane(id: string, command: BrowserCommand) {
  if (!pane) return
  const result = { id, browser, request: command.id }
  let response
  try {
    response = { value: await pane.postMessage({ ...command, session: id }) }
  } catch (e) {
    response = { error: (e as Error).message || "The browser could not run that action." }
  }
  // Commands are single-use. Never replay an evaluation after losing an acknowledgement.
  await api("browser-result", { ...result, ...response })
}

// An app bundle can be exchanged while its WebKit window is still open.
// Check the runner's actual entry points, including CSS-only rebuilds.
function useDesktopUpdate(idle: boolean) {
  const [pending, setPending] = useState(false)
  const apply = useEffectEvent((changed: boolean) => {
    if (changed && idle && !document.querySelector('[data-has-draft], [role="dialog"], [role="menu"]')) {
      location.reload()
    } else {
      setPending(changed)
    }
  })
  useEffect(() => {
    if (!native) return
    const assets = (doc: Document) => [
      doc.querySelector('script[type="module"][src]')?.getAttribute("src"),
      doc.querySelector('link[rel="stylesheet"]')?.getAttribute("href"),
    ]
    const current = assets(document)
    let request: AbortController | undefined
    async function check() {
      request?.abort()
      request = new AbortController()
      const { signal } = request
      try {
        const res = await fetch(location.pathname, { cache: "no-store", redirect: "error", signal })
        if (!res.ok) return
        const next = assets(new DOMParser().parseFromString(await res.text(), "text/html"))
        if (!signal.aborted && next.every(Boolean)) apply(next.some((url, i) => url !== current[i]))
      } catch {
        // The runner may be restarting. Try again on the next activation.
      }
    }
    window.addEventListener("focus", check)
    return () => {
      request?.abort()
      window.removeEventListener("focus", check)
    }
  }, [])
  return pending
}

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
  const [settingsPage, setSettingsPage] = useState(!native && location.hash === "#settings")
  useEffect(() => {
    if (native) return
    const sync = () => {
      setSettingsPage(location.hash === "#settings")
      slide(false)
    }
    window.addEventListener("hashchange", sync)
    return () => window.removeEventListener("hashchange", sync)
  }, [])
  function openPreferences() {
    slide(false)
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
  const [appUpdate, setAppUpdate] = useState<AppUpdateState | null>(null)
  const [toast, alert] = useState("")
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const notice = (v: string) => {
    clearTimeout(timer.current)
    alert(v)
    timer.current = setTimeout(() => alert(""), 3300)
  }
  const showNotice = useEffectEvent((v: string) => notice(v))
  useEffect(() => {
    if (!native) return
    window.latentUpdate = (state) => setAppUpdate(state)
    window.latentNotice = (message) => showNotice(message)
    native.postMessage({ action: "updateState" })
    return () => {
      delete window.latentUpdate
      delete window.latentNotice
    }
  }, [])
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
      replace((old) => {
        const known = new Map(old.map((i) => [i.id, i]))
        return state.items
          .map((i) => {
            const current = known.get(i.id)
            return current && current.updated >= i.updated ? current : i
          })
          .sort(byDate)
      })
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
  // Poll only Flint. Re-reading the library or Keychain every few seconds
  // would be expensive, especially with all three apps open.
  useEffect(() => {
    if (!loaded) return
    let timer: ReturnType<typeof setTimeout>
    let disposed = false
    let checking = false
    async function sync() {
      clearTimeout(timer)
      if (document.hidden || checking) return
      checking = true
      try {
        const { flint, windows, budgets, reasoning, reasoningDefault } = await api<Services>("models", {
          localOnly: true,
        })
        if (
          !disposed &&
          JSON.stringify([flint, windows, budgets, reasoning, reasoningDefault]) !==
            JSON.stringify([
              services.flint,
              services.windows,
              services.budgets,
              services.reasoning,
              services.reasoningDefault,
            ])
        )
          configure((current) =>
            current === services
              ? { ...current, flint, windows, budgets, reasoning, reasoningDefault }
              : current,
          )
      } catch {
        // Preserve the last known list while the runner reconnects.
      } finally {
        checking = false
        if (!disposed && !document.hidden) timer = setTimeout(sync, 3000)
      }
    }
    if (!document.hidden) timer = setTimeout(sync, 3000)
    document.addEventListener("visibilitychange", sync)
    return () => {
      disposed = true
      clearTimeout(timer)
      document.removeEventListener("visibilitychange", sync)
    }
  }, [loaded, services])
  useEffect(() => {
    document.documentElement.className = theme
    native?.postMessage({ action: "theme", theme })
  }, [theme])

  const threads = items.filter((i): i is Thread => i.kind === "thread" && i.app === surface)
  const projects = items.filter((i): i is Project => i.kind === "project")
  const projectById = new Map(projects.map((p) => [p.id, p]))
  const characters = items.filter((i): i is Character => i.kind === "character")
  const character = characters.find((c) => c.id === characterId)
  const stories = items.filter((i): i is Story => i.kind === "story")
  const story = stories.find((s) => s.id === storyId)
  const thread = story ? threads.find((t) => t.story === story.id) : threads.find((t) => t.id === threadId)
  // The selected folder is a default for new chats. Existing chats own their working directory.
  const project = projectById.get(thread ? thread.project || "" : projectId)
  const paneSession = thread?.id ?? "draft:" + (project?.id ?? "")
  useLayoutEffect(() => {
    if (pane && loaded) native?.postMessage({ action: "browserSession", session: paneSession })
  }, [loaded, paneSession])
  const git = useProjectGit(project?.id)
  const inLibrary = !!scenes && (!!story || (!thread && !character))
  const active = threads
    .filter((t) => t.messages.at(-1)?.status === "running")
    .map((t) => t.id)
    .sort()
    .join(",")
  const updateReady = useDesktopUpdate(
    loaded &&
      !problem &&
      !active &&
      !dialog &&
      !settingsPage &&
      !custom &&
      !thread &&
      !story &&
      !character &&
      !review,
  )
  useEffect(() => {
    if (!active) return
    let mounted = true
    const views = new Map(
      threads.filter((t) => t.messages.at(-1)?.status === "running").map((t) => [t.id, t]),
    )
    let id: ReturnType<typeof setTimeout>
    let polling = false
    let pending = false
    const schedule = (delay: number) => {
      clearTimeout(id)
      if (!mounted) return
      id = setTimeout(poll, delay)
    }
    const wake = () => {
      if (!mounted) return
      if (polling) pending = true
      else schedule(10)
    }
    async function poll() {
      if (polling) return
      polling = true
      pending = false
      try {
        await Promise.all(
          Array.from(views, async ([id, view]) => {
            const update = await api<Thread | ReplyUpdate | null>("poll", { ...cursor(view), browser })
            if (update?.kind === "update" && update.command)
              void executeInPane(id, update.command)
                .then(wake)
                .catch(() => report("Browser disconnected."))
            if (!mounted) return
            report("")
            if (!update) return
            const t = mergeReply(view, update)
            views.set(id, t)
            upsert(t)
            if (t.checkpoint?.count !== view.checkpoint?.count) void refresh()
          }),
        )
      } catch {
        if (mounted) report("The local runner disconnected.")
      } finally {
        polling = false
        if (mounted) schedule(pending ? 10 : document.hidden ? 1000 : 125)
      }
    }
    void poll()
    return () => {
      mounted = false
      clearTimeout(id)
    }
  }, [active])
  const choice: Choice =
    prefer.engine === "flint" && !services.flint.includes(prefer.model)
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
    inspect(false)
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
      if (pane) {
        const sessions =
          target.kind === "project"
            ? ["draft:" + target.id, ...threads.filter((t) => t.project === target.id).map((t) => t.id)]
            : [target.id]
        for (const session of sessions) native?.postMessage({ action: "browserForget", session })
      }
      if (target.id === threadId || target.id === projectId || target.id === characterId) {
        choose("")
        switchTo("")
      }
      if (target.id === storyId) library()
      localStorage.removeItem("story." + target.id)
      localStorage.removeItem("dismiss." + target.id)
      localStorage.removeItem("draft." + target.id)
      if (target.id === projectId) {
        inspect(false)
        projectTo(projects.find((p) => p.id !== target.id)?.id || "")
      }
      close()
      await refresh()
    } catch (e) {
      notice(String(e))
    }
  }
  function openFolder() {
    slide(false)
    modal("open")
  }
  async function save<T extends Character | Story>(item: T) {
    const result = await api<T>("save", item)
    upsert(result)
    return result
  }
  async function send(
    prompt: string,
    fork?: number,
    writing?: Writing,
    access?: Access,
    shareProject?: boolean,
    images?: string[],
    files?: Send["files"],
    thinking?: ThinkingEffort,
  ) {
    const data: Send = {
      images,
      files,
      browser,
      app: surface,
      writing,
      prompt,
      choice,
      access,
      thinking,
      shareProject,
      thread: thread?.id,
      character: character?.id,
      story: story?.id,
      project: project?.id,
      fork,
    }
    const startedAt = navigation.current
    const t = await api<Thread>("send", data)
    upsert(t)
    if (!story && navigation.current === startedAt) {
      if (pane && !thread)
        native?.postMessage({ action: "browserSession", session: t.id, previous: paneSession })
      switchTo(t.id)
    }
  }
  function stop() {
    if (thread) void api("stop", { id: thread.id }).catch((e) => notice(String(e)))
  }
  const chat: ConversationProps = {
    upsert,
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
    openFolder,
    git,
    heading:
      !thread &&
      (scenes && character ? (
        <scenes.SceneHeading current={character} characters={characters} talk={talk} edit={edit} />
      ) : (
        agent &&
        project && (
          <h2 className="startHeading">
            <span>New chat in</span>
            <ProjectMenu
              current={project}
              projects={projects}
              pick={pick}
              openFolder={openFolder}
              manage={more}
            />
          </h2>
        )
      )),
    notify: notice,
    settings: openPreferences,
  }
  const libraryProps = { characters, stories, save, remove, open: library, edit, talk, notify: notice }
  function toggle() {
    if (matchMedia("(max-width: 760px)").matches) slide((v) => !v)
    else collapse(!collapsed)
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.target instanceof Element && e.target.closest('[role="dialog"]')) return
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
        case "o":
          if (agent) {
            e.preventDefault()
            openFolder()
          }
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
    const folder = t.project ? projectById.get(t.project) : undefined
    const running = t.messages.at(-1)?.status === "running"
    return (
      <div className={"threadRow " + (t.id === threadId && !settingsPage ? "current" : "")} key={t.id}>
        <button
          className="threadBtn"
          onClick={() => visit(t)}
          title={folder?.path}
          aria-label={folder ? t.title : undefined}
          aria-describedby={folder ? "folder-" + t.id : undefined}
        >
          <span className="threadTitleRow">
            <span className="threadTitle ellipsis">{t.title}</span>
            {running && (
              <i
                className={t.approval ? "dot live waiting" : "dot live"}
                title={t.approval ? "Permission requested" : "Live"}
                aria-label={t.approval ? "Permission requested" : "Live"}
              />
            )}
          </span>
          {folder && (
            <small id={"folder-" + t.id} className="threadProject ellipsis">
              {folder.title}
            </small>
          )}
        </button>
        <IconButton label={"Manage " + t.title} onPress={() => more(t)}>
          <Ellipsis />
        </IconButton>
      </div>
    )
  }
  const recents = threads.filter((t) => !t.story)
  const filtered =
    dialog !== "search"
      ? []
      : items
          .filter((i) => i.kind !== "thread" || !i.story)
          .filter(
            (i) =>
              !query ||
              [
                i.title,
                i.kind === "thread" && i.project ? projectById.get(i.project)?.title : "",
                i.kind === "project" ? i.path : "",
                i.kind === "thread"
                  ? i.messages.map((m) => m.text).join(" ")
                  : i.kind === "story"
                    ? i.text
                    : "",
              ]
                .join(" ")
                .toLowerCase()
                .includes(query.toLowerCase()),
          )
  const title = story?.title || character?.title || thread?.title
  return (
    <div
      className={`shell ${surface} ${collapsed ? "narrow" : ""} ${mobile ? "showNav" : ""} ${native ? "native" : "web"}`}
    >
      {mobile && <button aria-label="Close sidebar" className="scrim" onClick={() => slide(false)} />}
      <aside className="side">
        <div className="brand">
          <LatentMark />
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
            <button className={agent && (thread || settingsPage) ? "navBtn" : "navBtn new"} onClick={fresh}>
              <SquarePen />
              New {subject}
              <kbd>⌘ N</kbd>
            </button>
          )}
          <button className="navBtn" onClick={() => modal("search")}>
            <Search />
            Search<kbd>⌘ K</kbd>
          </button>
        </nav>
        <div className="sideScroll">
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
                  <scenes.Portrait character={c} />
                  <span className="ellipsis">{c.title}</span>
                </button>
              ))}
            </>
          )}
          <div className="group">{scenes ? "Roleplay" : agent ? "Recent chats" : "Recent"}</div>
          {recents.length ? (
            recents.map(threadRow)
          ) : (
            <p className="emptyList">
              {scenes ? "Choose a character to start a scene." : "Your chats will appear here."}
            </p>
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
        {appUpdate &&
          (appUpdate.phase === "available" ||
            appUpdate.phase === "downloading" ||
            appUpdate.phase === "installing" ||
            appUpdate.phase === "ready") && (
            <div className="updateCard" role="status">
              <div className="updateCardRow">
                <span className="ellipsis">
                  {appUpdate.phase === "ready"
                    ? `v${appUpdate.latestVersion} ready`
                    : appUpdate.phase === "installing"
                      ? "Verifying…"
                      : appUpdate.phase === "downloading"
                        ? `Updating v${appUpdate.latestVersion}`
                        : `v${appUpdate.latestVersion} available`}
                </span>
                {appUpdate.phase === "available" && (
                  <Button
                    size="sm"
                    variant="secondary"
                    className="updateAction"
                    onPress={() => native?.postMessage({ action: "installUpdate" })}
                  >
                    <ArrowDownToLine size={12} />
                    Update
                  </Button>
                )}
                {appUpdate.phase === "ready" && (
                  <Button
                    size="sm"
                    className="updateAction"
                    onPress={() => native?.postMessage({ action: "installUpdate" })}
                  >
                    <RotateCw size={12} />
                    Restart
                  </Button>
                )}
                {appUpdate.phase === "downloading" && (
                  <span className="updatePct">{Math.round(appUpdate.downloadPct)}%</span>
                )}
              </div>
              {appUpdate.phase === "downloading" && (
                <div
                  className="updateTrack"
                  role="progressbar"
                  aria-label="Update download progress"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(appUpdate.downloadPct)}
                >
                  <div
                    className="updateFill"
                    style={{ width: `${Math.max(2, Math.min(100, appUpdate.downloadPct))}%` }}
                  />
                </div>
              )}
            </div>
          )}
        <div className="sideFoot">
          <button onClick={openPreferences} className="computer">
            <span className="displayIcon">
              <Monitor />
              <i className={"dot " + (!loaded || problem ? "off" : "")} />
            </span>
            <span>
              <b>This Mac</b>
              <small>
                {problem
                  ? "Disconnected"
                  : updateReady
                    ? "Update ready · ⌘R"
                    : loaded
                      ? "Local runner"
                      : "Connecting…"}
              </small>
            </span>
          </button>
          {agent && (
            <IconButton label="Settings" active={settingsPage} onPress={openPreferences}>
              <Settings />
            </IconButton>
          )}
        </div>
      </aside>
      <main className="main bg-surface shadow-surface">
        {settingsPage && (
          <ModelSettings
            previous={agent ? "Agent" : scenes ? "Scenes" : "Chat"}
            back={exitPreferences}
            toggleSidebar={toggle}
            services={services}
            update={configure}
            model={routerModel}
            setModel={setModel}
            theme={theme}
            setTheme={themeTo}
            appUpdate={appUpdate}
          />
        )}
        <header className="top" hidden={settingsPage}>
          <div className="left">
            <span className="expand">
              <IconButton label="Show sidebar" onPress={toggle}>
                <PanelLeft />
              </IconButton>
            </span>
            {agent && thread ? (
              <>
                {project && (
                  <strong className="chatProject ellipsis" title={project.path}>
                    {project.title}
                  </strong>
                )}
                <span className="chatTitle ellipsis" title={thread.title}>
                  {thread.title}
                </span>
              </>
            ) : (
              !agent &&
              (!character || thread) && (
                <>
                  {scenes && character && <scenes.Portrait character={character} />}
                  <span className="ellipsis">{title}</span>
                </>
              )
            )}
          </div>
          <div className="headActions">
            {agent && git && (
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
                <scenes.Scenes
                  {...libraryProps}
                  threads={recents}
                  visit={visit}
                  create={() => modal("story")}
                />
              )
            ) : (
              <Conversation key={threadId || characterId || projectId || "new"} {...chat} />
            )}
            {agent && project && git && review && (
              <Review
                key={project.id}
                project={project}
                close={() => inspect(false)}
                revision={thread?.messages.at(-1)?.status || ""}
              />
            )}
          </div>
        )}
      </main>
      {scenes && dialog === "story" && <scenes.NewStory {...libraryProps} close={close} />}
      {dialog === "search" && (
        <Dialog title="Search" close={close} wide>
          <Modal.Body>
            <input
              aria-label="Search"
              className="field"
              autoFocus
              placeholder={
                agent
                  ? "Search chats and folders…"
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
                <small>{i.kind === "thread" && i.project ? projectById.get(i.project)?.title : i.kind}</small>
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
                ? "This removes the project and all its chats from Latent. Files stay on disk."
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
      {agent && dialog === "open" && (
        <ProjectDialog
          close={close}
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
