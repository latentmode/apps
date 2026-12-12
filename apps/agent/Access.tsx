import { useState } from "react"
import { Button, Description, Dropdown, Label } from "@heroui/react"
import { ApprovalCard } from "@heroui-pro/react/approval-card"
import { Check, ChevronDown, ShieldCheck, ShieldQuestion, ShieldOff } from "lucide-react"
import { accessModes, type Access, type Approval } from "../../packages/protocol"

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
}: {
  value: Access
  change: (v: Access) => void
  busy: boolean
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
                  <Description>{description}</Description>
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
      {request.detail && <pre tabIndex={0}>{request.detail}</pre>}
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
