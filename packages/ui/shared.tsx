import { Button, Modal, Tooltip } from "@heroui/react"
import type { ReactNode } from "react"
import { useEffect, useState } from "react"
import { X } from "lucide-react"
import type { Character, Item, Story } from "../protocol"

export type AppUpdatePhase =
  "idle" | "checking" | "upToDate" | "available" | "downloading" | "installing" | "ready" | "error"

export type AppUpdateState = {
  currentVersion: string
  latestVersion?: string | null
  releaseNotes?: string
  releaseURL?: string | null
  downloadURL?: string | null
  assetSizeBytes: number
  phase: AppUpdatePhase
  downloadPct: number
  downloadedBytes: number
  totalBytes: number
  autoUpdate: boolean
  errorMessage?: string | null
}

export function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB"
  if (bytes >= 1024 * 1024 * 1024) return (bytes / (1024 * 1024 * 1024)).toFixed(2) + " GB"
  if (bytes >= 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + " MB"
  return Math.max(1, Math.round(bytes / 1024)) + " KB"
}

declare global {
  interface Window {
    webkit?: {
      messageHandlers?: {
        latent?: { postMessage(message: object): void }
        agentPane?: { postMessage(message: object): Promise<string> }
      }
    }
    latentFolder?: (path: string) => void
    latentUpdate?: (state: AppUpdateState) => void
    latentNotice?: (message: string) => void
  }
}
export const native = window.webkit?.messageHandlers?.latent
export const agent = location.pathname.startsWith("/agent")
export const scenes = location.pathname.startsWith("/scenes")
export const appName = agent ? "Latent Agent" : scenes ? "Latent Scenes" : "Latent Chat"
export const surface = agent ? "agent" : scenes ? "scenes" : "chat"
export const appIcon = "/assets/" + surface + ".svg"
const fragment = location.hash.slice(1)
async function redeem() {
  if (!/^ticket=[0-9a-f]{64}$/.test(fragment)) return
  history.replaceState(null, "", location.pathname)
  sessionStorage.removeItem("access")
  const res = await fetch("/api/redeem", {
    method: "POST",
    headers: { Authorization: "Ticket " + fragment.slice(7) },
    redirect: "error",
  })
  if (res.ok) sessionStorage.setItem("access", (await res.json()).token)
}
const launch = redeem().catch(() => {})
export function preference<T>(key: string, initial: T) {
  try {
    return JSON.parse(localStorage.getItem("latent." + key) ?? "null") ?? initial
  } catch {
    return initial
  }
}
export function usePref<T>(key: string, initial: T) {
  const [value, set] = useState<T>(() => preference(key, initial))
  useEffect(() => {
    localStorage.setItem("latent." + key, JSON.stringify(value))
  }, [value, key])
  return [value, set] as const
}
export async function api<T>(action: string, payload: unknown = {}): Promise<T> {
  await launch
  const token = sessionStorage.getItem("access")
  if (!token) throw Error("Open this app from the Mac launcher or use the local browser shortcut.")
  const res = await fetch("/api/" + action, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
    body: JSON.stringify(payload),
    redirect: "error",
  })
  const data = await res.json()
  if (!res.ok) throw Error(data.error || "Request failed.")
  return data
}
export function IconButton({
  label,
  children,
  onPress,
  active,
  disabled,
}: {
  label: string
  children: ReactNode
  onPress: () => void
  active?: boolean
  disabled?: boolean
}) {
  return (
    <Tooltip delay={450}>
      <Button
        size="sm"
        isIconOnly
        aria-label={label}
        isDisabled={disabled}
        variant={active ? "secondary" : "ghost"}
        className="ic"
        onPress={onPress}
      >
        {children}
      </Button>
      <Tooltip.Content>{label}</Tooltip.Content>
    </Tooltip>
  )
}
export function Dialog({
  title,
  children,
  close,
  wide = false,
}: {
  title: string
  children: ReactNode
  close: () => void
  wide?: boolean
}) {
  return (
    <Modal.Backdrop isOpen onOpenChange={(v) => !v && close()}>
      <Modal.Container placement="center">
        <Modal.Dialog className={"pop " + (wide ? "max-w-[590px]" : "max-w-[456px]")}>
          <Modal.Header className="flex-row items-center justify-between gap-2">
            <Modal.Heading className="text-base">{title}</Modal.Heading>
            <IconButton label="Close dialog" onPress={close}>
              <X />
            </IconButton>
          </Modal.Header>
          {children}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
export function Field({
  title,
  value,
  set,
  hint,
  rows,
  required = false,
  secret = false,
  auto = false,
  limit = 5000,
}: {
  title: string
  value: string
  set: (v: string) => void
  hint?: string
  rows?: number
  required?: boolean
  secret?: boolean
  auto?: boolean
  limit?: number
}) {
  const props = {
    className: "field",
    value,
    onChange: (e: { currentTarget: { value: string } }) => set(e.currentTarget.value),
    autoFocus: auto,
    placeholder: hint,
    required,
    maxLength: limit,
  }
  return (
    <label className="fieldLabel">
      {title}
      {rows ? (
        <textarea rows={rows} {...props} />
      ) : (
        <input type={secret ? "password" : "text"} autoComplete="off" {...props} />
      )}
    </label>
  )
}
export type Editor = {
  save: (item: Story | Character) => Promise<any>
  remove: (item: Item) => void
  notify: (m: string) => void
}
export const shortModel = (s: string) =>
  s
    .split("/")
    .pop()!
    .replace(/-mlx-/gi, " ")
    .replace(/-?heretic-ara/i, " Heretic")
    .replace("-26B-A4B", "")
    .replace("Gemma-4", "Gemma 4")
    .replace(/-(\d+bit)/i, " · $1")
