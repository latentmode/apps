import { useEffect, useRef, useState } from "react"
import { Button, Input, Label, TextField } from "@heroui/react"
import { Segment } from "@heroui-pro/react/segment"
import { ArrowLeft, Moon, PanelLeft, Sun } from "lucide-react"
import { names, type Services } from "../protocol"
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

  useEffect(() => {
    const previousTitle = document.title
    document.title = "Settings · " + appName
    heading.current?.focus({ preventScroll: true })
    return () => {
      document.title = previousTitle
    }
  }, [])

  async function save() {
    if (busy || missingModel) return
    setBusy(true)
    setError("")
    try {
      if (remove || key.trim()) update(await api<Services>("router", { key: remove ? "" : key.trim() }))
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
          isDisabled={busy || missingModel}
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
