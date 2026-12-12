import { useEffect, useRef, useState } from "react"
import { Button, Input, Label, TextField } from "@heroui/react"
import { Segment } from "@heroui-pro/react/segment"
import { ArrowLeft, Moon, PanelLeft, Sun } from "lucide-react"
import { names, contextBudget, maxBudget, minBudget, modelKey, type Choice, type Services } from "../protocol"
import { api, appName, IconButton } from "./shared"

type Props = {
  back: () => void
  previous: "Chat" | "Scenes" | "Agent"
  toggleSidebar: () => void
  theme: string
  setTheme: (theme: string) => void
  model: string
  setModel: (id: string) => void
  services: Services
  update: (value: Services) => void
}

function parseTokens(raw: string) {
  if (!raw.trim()) return null
  const match = raw
    .trim()
    .replaceAll(",", "")
    .match(/^(\d+)\s*([km]?)$/i)
  if (!match) return NaN
  return Number(match[1]) * (match[2].toLowerCase() === "m" ? 1048576 : match[2] ? 1024 : 1)
}

export function ModelSettings({
  back,
  previous,
  toggleSidebar,
  theme,
  setTheme,
  model,
  setModel,
  services,
  update,
}: Props) {
  const [key, setKey] = useState("")
  const [modelId, setModelId] = useState(model)
  const [remove, setRemove] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const heading = useRef<HTMLHeadingElement>(null)
  const local = services.flint[0]
  const missingModel = Boolean(key.trim() && !modelId.trim())
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const changes = Object.fromEntries(
    Object.entries(drafts)
      .filter(([id]) =>
        id === "openrouter/" + modelId.trim()
          ? !remove
          : id.startsWith("flint/") && services.flint.includes(id.slice(6)),
      )
      .map(([key, text]) => [key, parseTokens(text)]),
  )
  function invalid(id: string, n: number | null) {
    const max = id.startsWith("flint/") ? services.windows?.[id.slice(6)] : undefined
    return n !== null && (!Number.isInteger(n) || n < minBudget || n > Math.min(max ?? maxBudget, maxBudget))
  }
  const invalidBudget = Object.entries(changes).some(([id, n]) => invalid(id, n))
  function budget(choice: Choice) {
    const id = modelKey(choice)
    const max = choice.engine === "flint" ? services.windows?.[choice.model] : undefined
    const auto = contextBudget(choice.engine, undefined, max)
    const bad = id in changes && invalid(id, changes[id])
    return (
      <div className="prefRow budgetRow" key={id}>
        <div className="grow">
          <strong>Context length</strong>
          {choice.engine === "flint" && services.flint.length > 1 && <p className="sub">{choice.model}</p>}
          <p className={bad ? "error" : "sub"}>
            {bad
              ? `Enter ${minBudget.toLocaleString()}–${Math.min(max ?? maxBudget, maxBudget).toLocaleString()} tokens or clear for Auto.`
              : max
                ? `Flint reports ${max.toLocaleString()} tokens. Clear for Auto.`
                : "Use the model’s supported length. Clear for Auto."}
          </p>
        </div>
        <TextField
          aria-label={"Context length for " + choice.model}
          value={drafts[id] ?? String(services.budgets?.[id] ?? "")}
          onChange={(text) => setDrafts((previous) => ({ ...previous, [id]: text }))}
          isInvalid={bad}
          isDisabled={busy}
        >
          <Input
            placeholder={"Auto · " + auto.toLocaleString()}
            maxLength={12}
            spellCheck={false}
            autoComplete="off"
          />
        </TextField>
      </div>
    )
  }

  useEffect(() => {
    const previousTitle = document.title
    document.title = "Settings · " + appName
    heading.current?.focus({ preventScroll: true })
    return () => {
      document.title = previousTitle
    }
  }, [])

  async function save() {
    if (busy || missingModel || invalidBudget) return
    setBusy(true)
    setError("")
    try {
      let next = services
      if (remove || key.trim()) next = await api<Services>("router", { key: remove ? "" : key.trim() })
      if (Object.keys(changes).length)
        next = { ...next, budgets: await api<Record<string, number>>("model-budgets", { changes }) }
      update(next)
      setModel(modelId.trim())
      back()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      className="settingsPage"
      aria-labelledby="settings-title"
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      <header className="top">
        <div className="bar">
          <span className="expand">
            <IconButton label="Show sidebar" onPress={toggleSidebar}>
              <PanelLeft />
            </IconButton>
          </span>
          <Button type="button" size="sm" variant="ghost" className="backTo" onPress={back} isDisabled={busy}>
            <ArrowLeft size={16} /> Back to {previous}
          </Button>
        </div>
        <Button
          size="sm"
          type="submit"
          className="savePrefs"
          isDisabled={busy || missingModel || invalidBudget}
          isPending={busy}
        >
          Save
        </Button>
      </header>
      <div className="settingsScroll">
        <div className="prefsContent">
          <h1 id="settings-title" tabIndex={-1} ref={heading}>
            Settings
          </h1>
          <section className="prefRow" aria-labelledby="theme-title">
            <h2 id="theme-title">Appearance</h2>
            <Segment
              size="sm"
              aria-label="Appearance"
              selectedKey={theme}
              onSelectionChange={(option) => setTheme(String(option))}
            >
              <Segment.Item id="light">
                <Sun size={15} />
                Light
              </Segment.Item>
              <Segment.Item id="dark">
                <Moon size={15} />
                Dark
              </Segment.Item>
            </Segment>
          </section>
          <section aria-labelledby="local-title">
            <h2 id="local-title">{previous === "Agent" ? "Connections" : "Local model"}</h2>
            {previous === "Agent" && (
              <div className="clientList">
                {(["codex", "claude", "agy"] as const).map((engine) => (
                  <div className="prefRow" key={engine}>
                    <strong>{names[engine]}</strong>
                    <span className="connection">
                      <i className={services.agents[engine] ? "dot" : "dot off"} />
                      {services.agents[engine] ? "CLI installed" : "Not installed"}
                    </span>
                  </div>
                ))}
              </div>
            )}
            <div className="localInfo" role="status">
              <svg
                width="24"
                height="24"
                viewBox="0 0 100 100"
                fill="none"
                strokeWidth="9"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden
              >
                <path d="M50 11v18M32 22l9 11m27-11-9 11" stroke="#fa9e26" />
                <path d="M50 45 79 88H21Z" stroke="currentColor" />
              </svg>
              <div className="grow">
                <strong>Flint</strong>
                <p className="sub">{local || "Load a model in Flint. It will appear here automatically."}</p>
              </div>
              <span className="connection">
                <i className={local ? "dot" : "dot off"} />
                {local ? "Ready" : "Offline"}
              </span>
            </div>
            {services.flint.map((model) => budget({ engine: "flint", model }))}
            {previous === "Agent" && (
              <p className="sub clientHint">
                Sign in with each coding client in Terminal. Flint can use project tools. OpenRouter needs
                sharing enabled for each request.
              </p>
            )}
          </section>
          <section aria-labelledby="cloud-title">
            <div className="prefRow">
              <h2 id="cloud-title">OpenRouter</h2>
              {services.router && (
                <Button
                  size="sm"
                  type="button"
                  variant="ghost"
                  onPress={() => {
                    setRemove(!remove)
                    setKey("")
                  }}
                >
                  {remove ? "Keep key" : "Remove key"}
                </Button>
              )}
            </div>
            <p className="sub">
              Optional. Only requests using OpenRouter are sent to it. Usage may incur charges.
            </p>
            <div className="prefFields">
              <TextField type="password" value={key} onChange={setKey} isDisabled={remove || busy}>
                <Label>API key</Label>
                <Input
                  autoComplete="off"
                  placeholder={remove ? "Removal pending" : services.router ? "Key configured" : "sk-or-…"}
                  maxLength={500}
                />
              </TextField>
              <TextField value={modelId} onChange={setModelId} isDisabled={busy} isInvalid={missingModel}>
                <Label>Model ID</Label>
                <Input
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="provider/model-name"
                  maxLength={255}
                />
              </TextField>
            </div>
            <p className="sub" role="status">
              {remove
                ? "Save to remove the key from macOS Keychain."
                : missingModel
                  ? "Enter a model ID to use this key."
                  : "New keys are stored in macOS Keychain."}
            </p>
            {!!modelId.trim() && !remove && budget({ engine: "openrouter", model: modelId.trim() })}
          </section>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
        </div>
      </div>
    </form>
  )
}
