# Latent Agent audit

## What changed

The activity log used to occupy a column beside the answer. [Conversation](../packages/ui/Conversation.tsx) now puts expandable tool activity above the answer in the same HeroUI message body. A model substitution appears beside the reply controls. Select the model name to see the reason. This works with previously saved messages.

At 1152 × 730, the second reply in the two-exchange example had 288 pixels available. Both replies now start at the same position and use 714 pixels. The vertical distance between the two user messages fell from 162 to 130 pixels. The composer is 90 pixels tall, down from 112. A separate macOS WebKit check kept both replies at 714 pixels with the model explanation and tool activity expanded.

The project picker, task list and new task view use tighter spacing. The [review pane](../apps/agent/Projects.tsx) groups tracked changes by file, with line counts and collapsible sections. At narrow widths it opens over the conversation. Settings has a full page with provider status and a route back to the draft.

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
- [Conversation context](../apps/runner/sessions.ts) keeps the current request intact. When older messages exceed the 40,000-character history budget, Agent retains up to 2,000 characters of the opening instruction and recent progress. It marks omitted text, denied permissions and interruptions.

## Live checks

One Codex run in Auto used the account default after the preferred model was unavailable. In a temporary project the task was to repair a title filter while preserving order and duplicates. The test failed before the edit. Agent changed only the requested source file. An independent rerun passed the original assertions for mixed case, whitespace, duplicate preservation, an empty query and a missing match. The first text arrived after 5.86 seconds, the first tool activity after 7.61 seconds and completion after 14.72 seconds. One example cannot establish an accuracy rate or a speedup.

Three separate startup probes launched fresh Codex processes, initialized them, opened an ephemeral thread and requested the model list without sending a prompt. Totals were 4.24 s, 0.26 s and 0.26 s. Thread creation accounted for 3.84 s on the first run. Listing models took 1.4–3.0 ms. These probes were independent of the coding task and cannot explain its entire latency.

## Priorities for the next iteration

1. **Measure the quality of edits across providers.** Run the same isolated fixtures for Codex, Claude Code and Antigravity. Include a multi-file fix, an interrupted follow-up and a denied edit. Verify tests, unexpected files, missed instructions and permission behavior independently. Record the actual model, time to first visible text, first tool action and completion. Compare medians and slow runs across repetitions.
2. **Test keeping one client warm.** Start with Codex in the active project. Reuse a process only while project, branch, client, account and access policy match. Keep separate task threads, discard pending permissions, expire idle processes and compare memory and latency against fresh starts. Keep fresh starts if the measured gain is small. The model catalog is a low priority given its measured cost.
3. **Load large libraries on demand.** [Library.forApp](../apps/runner/db.ts) decodes every record before filtering. The window refreshes its full library on focus. Benchmark focus time and memory with thousands of threads, then fetch summaries and the selected thread separately. Preserve search, older manuscript routing and active replies in other windows.
