import { useState } from "react"
import { Button, Description, Dropdown, Label } from "@heroui/react"
import { ApprovalCard } from "@heroui-pro/react/approval-card"
import { ChatSource } from "@heroui-pro/react/chat-source"
import { Check, ChevronDown, ChevronRight, ShieldCheck, ShieldQuestion, ShieldOff } from "lucide-react"
import {
  accessModes,
  type Access,
  type Approval,
  type ToolDetail,
  type ToolStep,
} from "../../packages/protocol"
import { api, native } from "../../packages/ui/shared"

const options = {
  full: {
    label: "Full access",
    icon: ShieldOff,
    description: "Allow edits and commands without asking, including outside the project.",
  },
  auto: {
    label: "Auto",
    icon: ShieldCheck,
    description: "Let the agent review actions and ask when it needs help.",
  },
  ask: {
    label: "Ask permission",
    icon: ShieldQuestion,
    description: "Review proposed file changes and commands.",
  },
}

export function AccessMenu({
  value,
  change,
  busy,
  builtin,
}: {
  value: Access
  change: (v: Access) => void
  busy: boolean
  builtin?: boolean
}) {
  const { icon: Icon, label } = options[value]
  return (
    <Dropdown>
      <Button
        variant="ghost"
        size="sm"
        aria-label={"Access mode, " + label}
        isDisabled={busy}
        className="accessTrigger"
        data-access={value}
      >
        <Icon size={15} />
        <span>{label}</span>
        <ChevronDown size={13} />
      </Button>
      <Dropdown.Popover placement="top end" className="accessMenu">
        <Dropdown.Menu
          aria-label="Access mode"
          selectionMode="single"
          disallowEmptySelection
          selectedKeys={[value]}
          onAction={(key) => change(key as Access)}
        >
          {accessModes.map((id) => {
            const { label, icon: Glyph, description } = options[id]
            return (
              <Dropdown.Item key={id} id={id} textValue={label} data-access={id}>
                <Glyph size={17} className="shrink-0" />
                <div className="flex flex-col gap-0.5">
                  <Label>{label}</Label>
                  <Description>
                    {builtin && id === "full"
                      ? "Allow edits, commands, web requests and JavaScript in attached browser tabs."
                      : builtin && id === "auto"
                        ? "Allow edits and pane inspection. Ask before commands, web requests and browser actions."
                        : builtin && id === "ask"
                          ? "Review file changes, commands, web requests and browser actions."
                          : description}
                  </Description>
                </div>
                {id === value && <Check size={15} className="shrink-0" aria-hidden />}
              </Dropdown.Item>
            )
          })}
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  )
}

function DetailText({ body, patch }: { body: string; patch: boolean }) {
  return (
    <pre tabIndex={0}>
      {patch
        ? body.split("\n").map((row, i) => (
            <span
              key={i}
              className={row.startsWith("+") ? "plus" : row.startsWith("-") ? "minus" : undefined}
            >
              {row}
              {"\n"}
            </span>
          ))
        : body}
    </pre>
  )
}

export function StepDetails({ step }: { step: ToolStep }) {
  const [body, set] = useState<string>()
  const [sources, setSources] = useState<ToolDetail["sources"]>()
  return (
    <details
      className="toolDetail"
      onToggle={async (event) => {
        if (!event.currentTarget.open || body !== undefined) return
        try {
          const detail = await api<ToolDetail | null>("tool-detail", { id: step.id })
          setSources(detail?.sources)
          set(detail?.body ?? "This preview has expired. Only recent tool results are kept in memory.")
        } catch {
          set("Could not load this preview.")
        }
      }}
    >
      <summary>
        <ChevronRight size={12} />
        {step.label}
      </summary>
      {sources?.length ? (
        <div className="flex flex-wrap gap-1.5 py-1.5">
          {sources.map(({ url, title }) => (
            <ChatSource key={url} href={url} title={title} description={url} className="max-w-full">
              <ChatSource.Trigger
                aria-label={title}
                onClick={(event) => {
                  if (native) {
                    event.preventDefault()
                    native.postMessage({ action: "browser", url })
                  }
                }}
              >
                <ChatSource.Title className="truncate">{title}</ChatSource.Title>
              </ChatSource.Trigger>
            </ChatSource>
          ))}
        </div>
      ) : null}
      {body !== undefined ? <DetailText body={body} patch={step.kind === "patch"} /> : <span>Loading…</span>}
    </details>
  )
}

export function PermissionCard({
  request,
  decide,
}: {
  request: Approval
  decide: (id: string, allow: boolean) => Promise<void>
}) {
  const [sending, wait] = useState(false)
  const [error, fail] = useState("")
  async function answer(allow: boolean) {
    if (sending) return
    wait(true)
    try {
      await decide(request.id, allow)
    } catch (e) {
      fail((e as Error).message)
      wait(false)
    }
  }
  return (
    <ApprovalCard
      className="permissionCard"
      questions={[{ id: request.id, title: request.title }]}
      aria-label="Permission requested"
      role="group"
    >
      <ApprovalCard.Header>
        <ShieldQuestion className="shrink-0" size={17} />
        <ApprovalCard.Title aria-live="polite" />
      </ApprovalCard.Header>
      {request.detail && (
        <DetailText
          body={request.detail}
          patch={request.detail.startsWith("Index: ") || request.detail.startsWith("===")}
        />
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <ApprovalCard.Footer>
        <ApprovalCard.Actions>
          <Button size="sm" variant="secondary" isDisabled={sending} onPress={() => void answer(false)}>
            Deny
          </Button>
          <Button size="sm" isDisabled={sending} onPress={() => void answer(true)}>
            Allow
          </Button>
        </ApprovalCard.Actions>
      </ApprovalCard.Footer>
    </ApprovalCard>
  )
}
