# Latent Agent audit

## Tool coverage in 0.1.6

Agent can complete a file edit and run tests through an installed coding client. Tool availability depends on the selected provider. This comparison covers the implementation and documented product features. A controlled comparison of task success rates is still outstanding.

| Workflow | Latent Agent | Reference and gap |
| --- | --- | --- |
| Find, edit and test code | [Client adapters](../apps/runner/clients.ts) connect Codex, Claude Code and Antigravity to the chosen directory and handle tool approvals. [Built-in tools](../apps/runner/project-tools.ts) support directory listings, reads, search, file creation, targeted edits and foreground commands for Flint and, with per-turn sharing enabled, OpenRouter. | [OpenCode tools](https://opencode.ai/docs/tools/) expose file operations, patches and shell execution through a common interface. |
| Continue a task | [Sessions](../apps/runner/sessions.ts) start a fresh process each turn and replay a bounded transcript. A follow-up can require re-reading files or repeating searches. | [T3 Code](https://t3.codes/docs) supports steering and delegation. The first improvement here would be to resume a compatible client session for the same chat, folder, provider and access mode. |
| Review work | [Project changes](../apps/runner/projects.ts) shows the working tree relative to Git, which can include edits the user made before the turn. Plain folders work without Git. | [T3 Code diffs](https://t3.codes/docs/diffs) support per-turn review and inline comments. Its [terminal](https://t3.codes/docs/terminal) gives direct access to the host shell. Latent shows activity summaries and has no integrated terminal. |
| Research and extend | [Web tools](../apps/runner/web.ts) offer Exa search, HTTPS fetch and downloads. [Desktop browser actions](../apps/runner/browser.ts) address WebKit tabs in this chat. Client integrations supply their own tools. | [OpenCode’s browser plugin](https://github.com/anomalyco/opencode/tree/dev/packages/plugin-browser) also provides Chromium diagnostics, tracing, screenshots and audits. Latent uses WebKit and a single browser tool with named actions. |

**Local model check.** In a disposable plain folder, Qwen through Flint ran a failing Python check, read the source, proposed a one-line fix, passed the rerun and created a summary in a new directory. Tests also cover rejected edits, cancellation, stale files and bounded command output. Interactive terminals and rollback of shell side effects remain outside the built-in tool set.

**First priority for subscription clients** is reliable follow-up context and visible command results. Track each turn's changes separately so a user can review what the agent did without mixing in their existing edits. Use the same multi-turn fixtures with each client and compare test outcomes, unexpected edits, repeated tool calls and time to first useful action.

## Browser implementation

The runner owns permissions and issues one-use requests through the existing authenticated poll. Each pending command belongs to one chat and the desktop window that sent the message. The desktop owns tabs and WebKit. It returns bounded results through the local API. Only the trusted app frame has the native handler. Inspection helpers use an isolated JavaScript world and explicit evaluation runs in the page world. Approval binds to the tab and document inspected before prompting.

Run `bun tests/browser-mac.ts` on macOS to exercise rendered HTML, input, clicks, synchronous and asynchronous evaluation, navigation and stale document rejection against a temporary loopback page. `bun test tests` covers the runner, permissions, output bounds, redirects and file creation.

## What changed

Agent sends the folder name and tool definitions when the built-in tools are enabled. Only a tool call triggers file inspection. A turn allows up to 100 tool rounds and 160 executed calls, with a final response pass. Each command can run for ten minutes. Expand an action to load a recent patch or command preview from local memory.

[Context management](../apps/runner/context.ts) summarizes earlier turns and completed tool batches near 75% of the estimated budget. The latest batch retains paired calls and results, with oversized results shortened. The current request stays intact. The checkpoint uses action labels and progress notes. The assistant can still quote file contents in its messages. The original transcript, latest checkpoint and optional project notes live in the local library. A fork or provider change starts from visible messages and any permitted project notes. Hosted turns without project sharing exclude project notes and checkpoints derived from project tools.

The activity log used to occupy a column beside the answer. [Conversation](../packages/ui/Conversation.tsx) now puts expandable tool activity above the answer in the same HeroUI message body. A model substitution appears beside the reply controls. Select the model name to see the reason. This works with previously saved messages.

At 1152 × 730, the second reply in the two-exchange example had 288 pixels available. Both replies now start at the same position and use 714 pixels. The vertical distance between the two user messages fell from 162 to 130 pixels. The composer is 90 pixels tall, down from 112. A separate macOS WebKit check kept both replies at 714 pixels with the model explanation and tool activity expanded.

The sidebar lists recent chats with a project name under each title. The project picker appears on new chats. Existing chats keep the original folder and display it in the header. The [review pane](../apps/agent/Projects.tsx) groups tracked changes by file, with line counts and collapsible sections. At narrow widths it opens over the conversation. Settings has a full page with provider status and a route back to the draft.

## Local streaming

Run `bun scripts/bench-agent.ts` from the repository root. It uses an isolated temporary library, a local HTTP server and a simulated coding client. The test starts with 40 exchanges of 1,024 characters per message, emits 20 chunks of 120 characters about 125 ms apart, polls once more after completion and checks the assembled reply.

| Measured for one turn | Before | After |
| --- | ---: | ---: |
| Polls | 21 | 21 |
| Response body bytes | 1,802,370 | 6,681 |
| SQLite record writes | 22 | 5 |

Only the response bodies of the polls are counted. Writes include the start and finish of the turn. Timing and chunk cadence can affect the write count. This measures local transport and persistence. It does not measure model generation speed.

- [The runner](../apps/runner/runner.ts) serves the active reply from memory. [The window](../packages/ui/App.tsx) requests the text since its last offset, plus current status and permissions. A new turn or invalid offset triggers a fresh snapshot. The original full response remains available to older windows.
- Agent writes progress to SQLite on a 750 ms timer and saves on permission prompts, decisions and completion. An abrupt process failure can lose roughly the last 750 ms of unsaved output. Inspect the project before retrying an interrupted task because file changes can already have happened.
- [Conversation context](../apps/runner/sessions.ts) sends the summary and recent turns to a new CLI session. Local compaction starts at 75% of a 12,000-token replay budget. A 40,000-character secondary limit on earlier turns guards against unexpectedly long inputs. Agent marks omissions, denials and interruptions.

## Live checks

One Codex run in Auto used the account default after the preferred model was unavailable. In a temporary project the task was to repair a title filter while preserving order and duplicates. The test failed before the edit. Agent changed only the requested source file. An independent rerun passed the original assertions for mixed case, whitespace, duplicate preservation, an empty query and a missing match. The first text arrived after 5.86 seconds, the first tool activity after 7.61 seconds and completion after 14.72 seconds. One example cannot establish an accuracy rate or a speedup.

Three separate startup probes launched fresh Codex processes, initialized them, opened an ephemeral thread and requested the model list without sending a prompt. Totals were 4.24 s, 0.26 s and 0.26 s. Thread creation accounted for 3.84 s on the first run. Listing models took 1.4–3.0 ms. These probes were independent of the coding task and cannot explain its entire latency.

## Harness audit and optimizations in 0.1.11

Audited the full Latent Agent harness (built-in runner, file/edit/search tools, native WebKit browser pane, context compaction, subagents, Flint integration, and CLI client adapters) against modern coding and browser agent harnesses (Claude Code, Codex, OpenCode, Playwright MCP).

### Browser harness (`native/Browser.swift`, `native/AgentBrowser.swift`, `apps/runner/browser.ts`, `packages/ui/App.tsx`)

- **Interactive DOM snapshots (`format: "interactive"`).** Walks visible controls, headings, alerts, links and inputs and emits compact entries with computed unique CSS selectors so models no longer have to burn tokens parsing raw `<head>`/`<style>` HTML or guessing selectors. `find` now returns `selector`, `role`, `type`, `name`, `placeholder`, `href`, `value` and `disabled` up to 25 matches.
- **Runtime console and exception capture (`console`).** Injects a main-frame `WKUserScript` at document start that records `console.error`, `console.warn`, uncaught `error` events and `unhandledrejection` into a non-enumerable `Symbol.for("latent.diagnostics")` ring buffer with zero `WKScriptMessageHandler` exposure, preserving full bridge isolation.
- **Visual inspection (`screenshot`).** Captures the WebKit viewport via `WKWebView.takeSnapshot` with `snapshotWidth` scaling (≤1024px JPEG) and attaches an `ImageContent` block to the tool result for vision-capable models (Flint vision models and OpenRouter), while failing fast with guidance on text-only Flint models and keeping raw base64 out of activity logs and SQLite.
- **Framework-safe form interaction (`fill`, `press`, `click`, `wait`).** `fill` now invokes the native `HTMLInputElement`/`HTMLTextAreaElement` value setter so React/Vue controlled inputs update reliably, matches `<select>` options by value or text, and supports `contenteditable`. Added `press` for keyboard events (with form submission on `Enter`), scroll-into-view before `click`, text-matching `wait`, brief loading-settlement grace period, and surfacing real provisional navigation errors instead of a generic missing-page error.
- **Zero-delay browser round-trip wake-up.** After the desktop posts `/api/browser-result`, the UI poll loop wakes immediately (~10 ms) instead of waiting for the next 125 ms / 1000 ms poll tick, cutting the `inspect` → action round-trip overhead.

### File, search, edit and execution loop (`apps/runner/project-tools.ts`, `project-edit.ts`, `providers.ts`, `context.ts`, `subagents.ts`, `clients.ts`)

- **Faster repository discovery and deep search.** `list_files` accepts optional `depth` (1–4) and recursive `pattern` matching. `search_files` adds optional `glob` and `regex` parameters, expands limits from 32 dirs / 150 files / 32 KiB / 16 hits to 512 dirs / 1000 files / 256 KiB / 40 hits (max 8 per file so one noisy file cannot starve the rest of the project), and reports when results are capped.
- **Resilient editing and diagnostics.** `edit_file` adds `replace_all: true`, safe unique trailing-whitespace-trimmed fallback, pre-approval staleness checks, exact duplicate occurrence line numbers on multiple matches, and closest-line context hints on mismatch. `read_file` reports total line counts, supports `limit`, and distinguishes missing files, directories and out-of-range lines.
- **Parallel read-only execution and loop polish.** Consecutive `list_files`, `read_file` and `search_files` calls in one model turn now execute concurrently while preserving call order and keeping mutating/approval calls strictly sequential. Clearing duplicate-read tracking after `fitResults` truncation lets models re-read narrowed ranges as instructed. Raised agent output cap to 16,384 tokens on large-window models, added bounded retry for transient hosted 429/502/503/529 failures before text streams, passed Flint request `priority` (`foreground` for turns, `normal` for subagents, `background` for compaction), enriched `toolProgress` compaction ledgers with sanitized command/path/tab targets, raised subagent worker call budget to 24 with failure reasons, and added concise file/command targets to Claude Code and Codex activity labels.

## Repetition and loop-guard fixes in 0.1.12

- **Multi-call cycle & repeated outcome detection (`apps/runner/loop-guard.ts`, `providers.ts`).** Fingerprints every `(toolCall, toolResult)` pair across rounds (resetting after mutating edits, writes, downloads, work subagents, or mutating browser actions like `navigate`/`click`/`fill`/`press`). Detects both 3× identical calls and 3× consecutive identical cycles of length 1–6 (such as repeated 3-step `browser.evaluate` sequences). Strike 1 interrupts with a strategy-change steering prompt and slightly raises local sampling diversity; strike 2 removes tools and forces a final summary.
- **Duplicate progress paragraph suppression (`ParagraphDeduper`).** Buffers only while incoming round text matches a previously emitted paragraph prefix; novel text flushes immediately while verbatim repeated progress paragraphs are suppressed before reaching the UI or SQLite.
- **Local Flint agent sampling & browser prompt trailer.** Tuned local Flint agent tool runs to `temperature: 0.4`, `repetition_penalty: 1.05`, and `presence_penalty: 0.2` (escalating to `0.55` / `0.4` after a loop strike) and replaced the unconditional `"Continue the current request."` browser result trailer with loop-aware guidance.
- **Loopback `NO_PROXY` preservation (`native/Latent.swift`).** Ensures `LatentRunner` always includes `127.0.0.1,localhost,::1` in `NO_PROXY` so local Flint discovery works even when launched from a proxied environment.

## Thinking effort, browser network diagnostics, micro-compaction and multi-edit in 0.1.13

- **Flint thinking effort & `cache_salt` (`packages/protocol`, `providers.ts`, `runner.ts`, `Conversation.tsx`).** Reads `reasoning.thinks` and `reasoning.efforts` from Flint `/v1/models`, adds an Off / Low / High / Extra high selector in the composer, streams `reasoning_content` (`thinking_delta`) incrementally over poll cursors into a collapsible **Thought** block, auto-escalates local Flint to `low` thinking on a `LoopGuard` strike 1 recovery pass, and sends a per-thread/worker `cache_salt` to isolate prefix caches.
- **Browser network capture & auto-error hints (`native/Browser.swift`, `AgentBrowser.swift`, `browser.ts`).** Wraps `fetch` and `XMLHttpRequest` inside the existing document-start diagnostics script (with sensitive query parameters redacted and zero message handlers), adds read-only `browser({ action: "network", value? })` inspection, and appends a 1-line hint to `click`/`fill`/`press` results whenever new console or network errors occur.
- **Micro-compaction (`context.ts`, `providers.ts`).** On large-window sessions (`limit >= 65536`), prunes stale tool outputs and screenshots older than the last 3 batches into 1-line stubs once context reaches 55% of budget, avoiding expensive full-history LLM summarization passes while preserving recent working state.
- **Atomic multi-edit `edit_file` (`project-edit.ts`, `project-tools.ts`).** Supports `edits: [{ old_text, new_text, replace_all? }]` (up to 20 replacements) validated sequentially and applied atomically as a single unified diff.

## Priorities for the next iteration

1. **Measure the quality of edits across providers.** Run the same isolated fixtures for Codex, Claude Code and Antigravity. Include a multi-file fix, an interrupted follow-up and a denied edit. Verify tests, unexpected files, missed instructions and permission behavior independently. Record the actual model, time to first visible text, first tool action and completion. Compare medians and slow runs across repetitions.
2. **Test keeping one client warm.** Start with Codex in the active project. Reuse a process only while project, branch, client, account and access policy match. Keep separate task threads, discard pending permissions, expire idle processes and compare memory and latency against fresh starts. Keep fresh starts if the measured gain is small. The model catalog is a low priority given its measured cost.
3. **Load large libraries on demand.** [Library.forApp](../apps/runner/db.ts) decodes every record before filtering. The window refreshes its full library on focus. Benchmark focus time and memory with thousands of threads, then fetch summaries and the selected thread separately. Preserve search, older manuscript routing and active replies in other windows.
