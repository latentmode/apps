import { useEffect, useRef, useState } from "react"
import { Button, Description, Dropdown, Label } from "@heroui/react"
import {
  AgentProgress,
  type AgentProgressStatus,
  type AgentProgressTaskStatus,
} from "@heroui-pro/react/agent-progress"
import { ApprovalCard } from "@heroui-pro/react/approval-card"
import { ChainOfThought, type ChainOfThoughtStepStatus } from "@heroui-pro/react/chain-of-thought"
import { ChatSource } from "@heroui-pro/react/chat-source"
import { Reasoning, type ReasoningStatus } from "@heroui-pro/react/reasoning"
import { TextShimmer } from "@heroui-pro/react/text-shimmer"
import { Check, ChevronDown, ChevronRight, ShieldCheck, ShieldQuestion, ShieldOff } from "lucide-react"
import {
  accessModes,
  type Access,
  type Approval,
  type Line,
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

function stepError(label: string) {
  return (
    label.startsWith("Tool stopped") ||
    label === "Permission denied" ||
    /\bExit [1-9]\d*\b/.test(label) ||
    /\bexited [1-9]\d*\b/i.test(label) ||
    /\bTimed out\b/.test(label) ||
    /· Failed$/.test(label)
  )
}

function stepLabel(item: string | ToolStep) {
  return typeof item === "string" ? item : item.label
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
        <span>{step.label}</span>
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

export function ActionTrace({
  items,
  active,
  lineStatus,
}: {
  items: (string | ToolStep)[]
  active: boolean
  lineStatus?: Line["status"]
}) {
  if (!items.length) return null
  const status: ReasoningStatus = active
    ? "streaming"
    : lineStatus === "error"
      ? "error"
      : lineStatus === "stopped"
        ? "stopped"
        : "complete"
  const count = items.length
  const latest = stepLabel(items[count - 1])
  return (
    <Reasoning className="log actionTrace" status={status} autoExpand={false} collapseDelay={Infinity}>
      <Reasoning.Trigger>
        {active ? <Reasoning.Loader /> : null}
        <Reasoning.Label>
          {active ? (
            <span className="actionSummary">
              <TextShimmer>{latest}</TextShimmer>
              {count > 1 ? <span className="actionCount">· {count} actions</span> : null}
            </span>
          ) : (
            `${count} ${count === 1 ? "action" : "actions"}`
          )}
        </Reasoning.Label>
        <Reasoning.Indicator />
      </Reasoning.Trigger>
      <Reasoning.Content>
        <ChainOfThought status={status}>
          {items.map((item, i) => {
            const label = stepLabel(item)
            const isLast = i === count - 1
            const stepStatus: ChainOfThoughtStepStatus =
              active && isLast ? "active" : stepError(label) ? "error" : "complete"
            return (
              <ChainOfThought.Step
                key={typeof item === "string" ? `${i}:${item}` : item.id}
                status={stepStatus}
              >
                {typeof item === "string" ? (
                  <ChainOfThought.StepTitle>{item}</ChainOfThought.StepTitle>
                ) : (
                  <ChainOfThought.StepTitle>
                    <StepDetails step={item} />
                  </ChainOfThought.StepTitle>
                )}
              </ChainOfThought.Step>
            )
          })}
        </ChainOfThought>
      </Reasoning.Content>
    </Reasoning>
  )
}

export function ThinkingTrace({
  text,
  streaming,
  lineStatus,
}: {
  text: string
  streaming: boolean
  lineStatus?: Line["status"]
}) {
  const startedRef = useRef<number | null>(streaming ? Date.now() : null)
  const [elapsed, setElapsed] = useState<string | undefined>(undefined)
  useEffect(() => {
    if (streaming) {
      if (startedRef.current === null) startedRef.current = Date.now()
    } else if (startedRef.current !== null) {
      const secs = Math.max(1, Math.round((Date.now() - startedRef.current) / 1000))
      setElapsed(`${secs}s`)
      startedRef.current = null
    }
  }, [streaming])
  const status: ReasoningStatus = streaming
    ? "streaming"
    : lineStatus === "error"
      ? "error"
      : lineStatus === "stopped"
        ? "stopped"
        : "complete"
  return (
    <Reasoning
      className="log thinking"
      status={status}
      duration={elapsed}
      autoExpand={true}
      collapseDelay={800}
    >
      <Reasoning.Trigger />
      <Reasoning.Content>
        <Reasoning.Text>{text}</Reasoning.Text>
      </Reasoning.Content>
    </Reasoning>
  )
}

export function LiveAgentProgress({
  items,
  working,
  paused,
}: {
  items: (string | ToolStep)[]
  working?: string[]
  paused?: boolean
}) {
  const hasWorkers = !!working?.length
  const hasSteps = items.length > 0
  if (!hasWorkers && !hasSteps) return null
  const status: AgentProgressStatus = paused ? "awaiting-input" : "running"
  const latest = hasWorkers ? working![working!.length - 1] : stepLabel(items[items.length - 1])
  const title = hasWorkers
    ? working!.length === 1
      ? "Subagent running"
      : `${working!.length} subagents running`
    : "Working"
  return (
    <AgentProgress
      className="agentProgress"
      size="sm"
      status={status}
      defaultExpanded={hasWorkers}
      collapseOnComplete
    >
      {({ isExpanded }) => (
        <>
          <AgentProgress.Header>
            <AgentProgress.Title>{title}</AgentProgress.Title>
            {isExpanded ? null : <AgentProgress.StatusMark />}
            <AgentProgress.Summary
              statusLabel={
                paused ? "Needs approval" : !isExpanded ? <TextShimmer>{latest}</TextShimmer> : undefined
              }
            >
              {isExpanded
                ? hasWorkers
                  ? `${working!.length} active`
                  : `${items.length} ${items.length === 1 ? "action" : "actions"}`
                : hasSteps && !hasWorkers
                  ? `${items.length} ${items.length === 1 ? "action" : "actions"}`
                  : undefined}
            </AgentProgress.Summary>
            <AgentProgress.Indicator />
          </AgentProgress.Header>
          <AgentProgress.Content>
            <AgentProgress.List>
              {hasWorkers
                ? working!.map((task) => {
                    const [who, ...rest] = task.split(" · ")
                    const detail = rest.join(" · ")
                    return (
                      <AgentProgress.Task
                        key={who}
                        status={paused ? "requires-action" : "active"}
                        activeLabel={detail || who}
                      >
                        <AgentProgress.TaskTitle>{who}</AgentProgress.TaskTitle>
                        {detail ? (
                          <AgentProgress.TaskDescription>{detail}</AgentProgress.TaskDescription>
                        ) : null}
                      </AgentProgress.Task>
                    )
                  })
                : items.slice(-8).map((item, idx, arr) => {
                    const label = stepLabel(item)
                    const isLast = idx === arr.length - 1
                    const taskStatus: AgentProgressTaskStatus =
                      isLast && paused
                        ? "requires-action"
                        : isLast
                          ? "active"
                          : stepError(label)
                            ? "error"
                            : "complete"
                    return (
                      <AgentProgress.Task
                        key={typeof item === "string" ? `${idx}:${item}` : item.id}
                        status={taskStatus}
                      >
                        <AgentProgress.TaskTitle>
                          {typeof item === "string" ? item : <StepDetails step={item} />}
                        </AgentProgress.TaskTitle>
                      </AgentProgress.Task>
                    )
                  })}
            </AgentProgress.List>
          </AgentProgress.Content>
        </>
      )}
    </AgentProgress>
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
