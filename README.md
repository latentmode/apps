# Latent Apps

Three macOS apps, one local runner. Open any app on its own. Each has its own Dock icon, sidebar, search, and keyboard shortcuts.

| App | Use it for | Source |
| --- | --- | --- |
| <img src="native/icons/chat.png" width="32" alt=""> **[Latent Chat](#latent-chat)** | Ask questions, work with attachments, and branch conversations. | [Chat](apps/chat) |
| <img src="native/icons/scenes.png" width="32" alt=""> **[Latent Scenes](#latent-scenes)** | Create characters, roleplay, and revise a manuscript with version history. | [Scenes](apps/scenes) |
| <img src="native/icons/agent.png" width="32" alt=""> **[Latent Agent](#latent-agent)** | Explore code, implement changes, run tests and review results in any project folder. | [Agent](apps/agent) |

[Install](#install) · [Connect a model](#connect-a-model) · [Build from source](#build-and-install) · [Local data](#local-data-and-network) · [Development](#development)

## Install

Use an Apple Silicon Mac running macOS 14 Sonoma or later. Each app includes the local runner. You can install just one app, or run all three together. You don’t need a separate Bun installation to use the released apps.

| App | Homebrew cask |
| --- | --- |
| Latent Chat | `brew install --cask latentmode/tap/latent-chat` |
| Latent Scenes | `brew install --cask latentmode/tap/latent-scenes` |
| Latent Agent | `brew install --cask latentmode/tap/latent-agent` |

To install all three together, run

```sh
brew install --cask latentmode/tap/latent-chat latentmode/tap/latent-scenes latentmode/tap/latent-agent
```

You can also [download the signed and notarized disk images](https://github.com/latentmode/apps/releases/latest). Open the DMG for the app you want and drag it into **Applications**. Launch the app and open **Settings** to [connect a model](#connect-a-model).

For local inference, [Flint](https://github.com/latentmode/flint#install) is a separate optional install with higher system requirements. On supported Macs, run `brew install --cask latentmode/tap/flint`.

The screenshots below use sample data.

## Latent Chat

Start typing when the window opens, or choose **Write**, **Brainstorm**, or **Explain** below the composer to insert an editable prompt. Use the model name in the heading to switch models before sending. You can branch from an earlier message. Replies render Markdown as they stream. Copy a single code block or the full Markdown source.

**Attachments** work in Chat, Agent and Scenes character conversations. Paste a screenshot with **⌘V**, drop files anywhere in the conversation, or choose multiple files with the paperclip. Preview or remove them before sending. Each message accepts up to four images and eight documents totaling 120,000 text characters. Text, code, Markdown, JSON, CSV, selectable PDF text and DOCX body text are supported. For scanned pages, attach screenshots. Images are resized locally to at most 2,048 pixels on the longest edge and need a vision-capable model.

Sent images are kept in the local library. Flint and OpenRouter can use up to four recent images from the same model in follow-up requests. Switching models keeps the earlier thumbnails visible without automatically forwarding them. CLI agents receive the current turn’s images. Extracted document text is part of conversation history, including when you switch models.

![Latent Chat with recent conversations and a focused message composer](docs/images/chat.png)

## Latent Scenes

Open **Latent Scenes** directly from Applications. Its library brings together stories, characters, and roleplay. Each name generates a marble avatar. Choose one of five palettes or upload a portrait, then give your character a voice, a setting, and an opening line. Choose their name to start a new scene or **Resume** to return to your latest conversation. Stories and character conversations created in older versions of Chat appear here automatically.

![Latent Scenes showing three characters, recent roleplay, and a library of stories](docs/images/scenes.png)

In a [new scene](docs/images/roleplay.png), choose another character from the heading to switch scenes. Each character keeps a separate text draft.

Open [Cast & continuity](docs/images/cast.png) from a manuscript to choose characters or create one in place. Search appears when you have four or more characters. Cast changes and notes save automatically with the story. Each writing request includes the draft, selected profiles, and notes.

In a manuscript, select a passage and choose **Edit** to revise it in place. Leave the selection empty to request changes across the text. Use **Continue** to add prose at the end. Review each suggestion before applying it. Changed words briefly light up in the manuscript. Export the story as Markdown at any time.

<details>
<summary>See how revision history works</summary>

**History** records manual saves, applied edits, and restores. Compare a revision with its predecessor, step through changed passages, or read the complete version. Restoring an earlier version creates a new one, so later edits remain available. Deleting a story also deletes its revisions.

![Latent Scenes showing word changes, previous versions, and the restore control](docs/images/history.png)

</details>

## Latent Agent

Choose **Open folder** (⌘O) and enter a path or click **Browse** on Mac. To start in an empty directory, choose **New Folder** in the Mac picker. Connecting a folder leaves its contents untouched. Git is optional.

Only open folders you trust. Use the access menu beside Send to change permissions. Agent remembers your selection per project in this app or browser.

| Access | What happens |
| --- | --- |
| **Full access** (default) | The agent can edit files, run commands, search the web, download files and run JavaScript in its attached tabs without asking. Only use this with trusted projects, sites and instructions. |
| **Auto** | Built-in tools allow project file edits and pane inspection. They ask before commands, searches, web requests, downloads, navigation, page interactions and JavaScript. Installed clients use their own policies. |
| **Ask permission** | Review each edit, command, web request and browser action. Reads of project files can proceed. Installed clients handle their own permission rules. |

The selection applies to the next request. Stop a running turn before switching access. A pending permission expires when the turn ends. Stopping a turn leaves earlier changes in place.

With a tool-capable Flint model, try *Run the failing test, fix the underlying bug, then rerun the same test.* Expand **actions** in the response to see each file change and command result. These previews work in plain folders too. The local runner keeps up to 96 recent previews in memory. Restarting it clears them. The chat saves brief labels, file names and exit status.

The file tools support directory and tree listings (`depth`, `pattern`), literal and regex search with filename `glob` filters, bounded text reads with total line counts, new files with parent folders, and exact replacements (`replace_all` supported). Independent read-only file calls in a batch run in parallel. Edits require a prior read and a single matching passage (or `replace_all: true`), tolerate trailing-whitespace drift when unique, and report closest lines or duplicate line numbers on mismatch. If the file changes before the edit is applied, Agent asks the model to read it again. File tools skip hidden paths, common credential filenames, ignored paths, symlinks and generated directories. Other files can contain sensitive information.

**Shell commands run as your Mac user** starting in the selected folder. They can access paths outside the project, use the network and execute project scripts. The file tool filters do not constrain the shell. Use **Ask permission** to review commands and edits. Foreground commands run without interactive input, with a ten-minute timeout and limited output. The built-in tools stop the turn on denial.

### Local previews and background commands

Try *Start the dev server on localhost, check the API and open the preview. Leave it running.* With Flint or project-enabled OpenRouter, Agent can run a server or watcher in the background and continue checking the project. Common dev commands and shell launches ending in `&` are recognized automatically. For other commands the runner checks for a listening TCP port in the command’s process group. Specify `background: true` in `run_command` for custom watchers. Use `background: false` to explicitly wait for an exit code.

Each running process appears above the chat input. Select the address to open the preview, the command to see its output, or **Stop** to end that process. Agent can use `manage_process` to list, inspect or stop its own chat’s processes. A listening socket alone does not confirm a working API.

Bind previews to `127.0.0.1`. The runner stops a detected non-loopback listener during startup. This check happens after launch and does not sandbox shell commands. Up to four background processes per chat and twelve per runner can stay active for one hour each. Canceling a turn stops processes launched during that turn. Removing the chat or project, or shutting down the runner, also stops its managed processes. Closing an app window can leave the shared runner active. Installed CLI agents manage their own commands.

### Subagents

In Agent, select **Use subagents** or ask *Use two subagents to trace the API and review its tests in parallel, then summarize where coverage is missing.* A tool-capable Flint or project-enabled OpenRouter model can delegate up to three tasks per turn. Each subagent uses the same model, project, notes and access mode in a separate conversation. Delegation can increase OpenRouter usage.

Explorers search and read files concurrently. Workers can edit files and run checks, so they run one at a time. Each gets up to 16 calls within the parent’s tool budget. They cannot delegate again or control browser tabs. Stop cancels the entire group. Expand the actions above a reply to inspect recent reports. Installed coding clients handle delegation with their own tools.

### Web and browser tools

With a tool-capable Flint model, try *Find a downloadable EPUB from a publisher. Verify the link and show me the source.* When you want a local copy, name the destination file in your request. OpenRouter can use these tools when you enable project sharing for that turn. Its provider can then receive web and browser results. Installed coding clients manage their own tools.

- `websearch` sends the model’s query to [Exa](https://exa.ai/mcp). The keyless service has rate limits. Even with a local model, searches leave your Mac. Keep sensitive data out of searches. Under **Ask permission** you can review every query and URL.
- `webfetch` retrieves public HTTPS text, Markdown or raw HTML, with a 3 MiB page limit. It uses the system curl and public IPv4 addresses. `download_file` saves up to 25 MiB to a new file in the project. Direct PDF and EPUB links are checked for the expected file signature. Web requests use no browser session or saved logins.
- In **Latent Agent for Mac**, open a page using the globe or ⌘L. Ask *Inspect the rendered HTML of the main heading, then run document.title in the same tab.* Agent can list and open tabs, navigate, read rendered text, HTML or an `interactive` control/selector snapshot, inspect page `console` errors and warnings, capture a `screenshot` for vision models, find elements with selectors and attributes, click, fill (including React/framework controlled inputs), press keys, scroll, wait for selectors or text, and evaluate JavaScript. The tab picker appears when a chat has multiple tabs. Expand **actions** to review recent web results and open sources.

Page JavaScript runs in the selected WebKit page and can change that page or make requests with its session. Use **Ask permission** for pages you don't trust. Switching conversations detaches the old tabs from the active chat. A page change invalidates pending approvals. Stop cannot undo actions already executed.

### Long coding tasks

Click the ring beside the model to see **Context**. At about 75% of the working budget, Agent summarizes earlier work, including decisions, changed files, failed checks and next steps. The current request stays intact. The full conversation remains available. To summarize a chat between turns, send `/compact` or select **Compact now**.

- **Project memory** shares notes across chats in the same folder. Pin constraints or build instructions, correct learned facts, or turn off automatic updates. Check facts before relying on them and keep secrets out of notes.
- **Flint and OpenRouter** can compact during a task. Use **Change context length** in the context panel or open **Settings**. The limit is shared by all three apps for that provider and model ID. It takes effect on the next request. A built-in task can use up to 100 tool rounds or 160 calls. At the limit Agent asks the model to report remaining work. Stop cancels the current operation.
- **Codex, Claude Code and Antigravity** manage their own in-session context. Agent budgets 12,000 estimated tokens for replay between turns. Each new request starts a fresh CLI session.
- **Summaries** use the active model for automatic Flint and OpenRouter compaction. OpenRouter can charge for these requests. Manual compaction and CLI history use local Flint. If summarization fails or Flint is unavailable for a local summary, Agent keeps a shorter extract. A summary can miss details. Ask Agent to recheck files as needed.

Keep the Mac awake and the runner active. After a restart, reopen the chat and ask Agent to continue. It retains the saved chat and latest checkpoint. Interrupted commands do not restart automatically.

![Latent Agent showing a coding conversation and a Git diff in the project changes pane](docs/images/agent.png)

**Recent chats** lists conversations across folders, newest first, with the project under each title. Each chat stays tied to its original folder. To work elsewhere, choose **New chat** (⌘N) and select the project name above the composer. Each folder keeps its own draft. Search (⌘K) also finds chats by project name.

At a Git repository root, **Project changes** groups tracked diffs by file and shows Git status. Expand a file to inspect its additions and deletions. To remove a folder and its chats from Agent, select the project name on **New chat** and choose **Manage project**. The files stay on disk.

## Build and install

To build from source, use macOS 14 or later with Swift, the macOS SDK, Git, Bun 1.3.14, and a licensed HeroUI Pro account.

```sh
git clone https://github.com/latentmode/apps.git
cd apps
bunx heroui-pro login
bun install --frozen-lockfile --linker hoisted
bun run mac --install
```

Skip the login step if HeroUI Pro is already authenticated. The install command builds all three apps in `/Applications` and keeps previous bundles under `build/previous.*`. To build locally without installing, use `bun run mac`. Local development builds use ad hoc signatures by default.

When you return to a Mac app after an update, an idle home screen reloads changed UI files from the local runner. If you have a draft, an open document or a task in progress, the sidebar shows **Update ready**. Finish your work and press **⌘R** to refresh the interface. Relaunch the app for changes to the native Mac host.

Launch any app from **Applications**. The first app starts the runner and the others connect to it. The runner can stay active after windows close. After an update, finish active work and restart the runner to load backend changes. Relaunch the apps to load their new desktop code.

## Connect a model

| Provider | Available in | Setup |
| --- | --- | --- |
| Flint | All three apps | Load a model in Flint. The model picker and Settings update automatically. |
| OpenRouter | All three apps | Enter an API key and model ID in Settings and save. The key goes in macOS Keychain. |
| Codex, Claude Code, Antigravity | Agent | Install and sign in to `codex`, `claude`, or `agy` on this Mac. Select the client in the composer. |

Hover over a model in the picker or its menu to see the full model ID. When you change models in Flint, open apps pick up the change within a few seconds. If a chat’s previous Flint model is unavailable, its next turn uses the first model Flint advertises. Other providers stay selected until you switch.

In **Settings → Context length**, enter a token count or a shorthand like `128k`, `256k` or `1m`, and select **Save**. Clear the field to restore Auto. Auto uses up to 131,072 tokens when Flint reports a window, or 32,768 when the window is unknown. Custom values range from 4,096 to 2,097,152 tokens. Flint’s reported limit always takes precedence. Check the supported window before increasing an OpenRouter model’s budget. Longer inputs can increase memory usage, latency and hosted costs. Changing this budget leaves the model server’s own configuration and the separate output limit intact.

The runner reads Flint's port and key from macOS preferences. A foreground runner also accepts `FLINT_PORT`, `FLINT_API_KEY`, and `OPENROUTER_API_KEY`. Flint and OpenRouter use Pi AI's OpenAI-compatible stream.

In Agent, **Flint** uses the built-in tools with the local model. **OpenRouter** gets the conversation and attachments by default. To grant it project tools, enable sharing for that turn. This allows file excerpts, names and command results to go to the selected hosted model. Choose a model that supports function calling. The sharing checkbox resets after sending. When switching providers, earlier replies in the conversation may include code or quoted output.

Agent starts a fresh client session in the project for each request and supplies recent conversation context. It exchanges prompts and decisions over standard input and output. Clients handle sign-in, quotas, and organization policies. The access menu is hidden for text-only providers.

- **Antigravity** uses `agy acp`. Run `agy login` if prompted to sign in. Ask permission uses a temporary CLI settings folder for the turn, with explicit prompts for writes, commands, and MCP tools. It preserves existing ask and deny rules and leaves global settings unchanged.
- **Codex** uses `codex app-server` over standard input. If the configured OpenAI model is missing from the complete account catalog, Agent uses the catalog default for that turn and displays the model beside the reply controls. Select its name to see why it changed.
- **Claude Code** uses its bidirectional JSON stream. The CLI receives the chosen permission mode and sends tool requests back to Agent.

The provider wiring follows the [T3 Code adapters](https://github.com/pingdotgg/t3code/tree/main/apps/server/src/orchestration-v2/Adapters). Latent uses the clients installed on this Mac.

## Shortcuts and browsing

| Shortcut | Action |
| --- | --- |
| ⌘N | Start a chat, story, or task in the current app |
| ⌘K | Search the current app |
| ⌘B | Toggle the sidebar |
| ⌘, | Open Settings |
| ⌘L | Open the built-in browser |
| Enter / Shift-Enter | Send a message / insert a line break |

Use the globe to show or hide the WebKit pane. The plus button or **⌘T** opens a tab, **⌘L** focuses the address, and **⌘W** closes the current tab when the pane is visible. Command-click a link to open it in a new tab. Use the tab strip or **⌘⇧[** and **⌘⇧]** to switch among up to eight tabs. Each tab has its own temporary data store, separate from the app session and your regular browser. Closing a tab discards its store. Agent keeps tabs separate for each chat until you close them, remove the chat or quit the Mac app.

**File → Open in Default Browser** opens the current app in a tab on this Mac. The tab exchanges a single-use ticket that expires after 30 seconds and removes it from the address bar. Saved records are shared. Unsent drafts and appearance settings belong to each browser or WebKit profile.

## Local data and network

The runner listens only on `127.0.0.1:3300`. The apps share a local credential and database. Their separate libraries organize a single user's work. There is no remote login, public listener, or built-in Tailscale configuration.

- `~/.latent/library.sqlite` holds conversations, characters, manuscripts, revisions, and project records. Interrupted replies are marked stopped on restart.
- `~/.latent/runner.key` is the private runner credential. Keep the entire directory private. Local records and drafts have no additional application-level encryption.
- Hosted providers receive relevant prompts, conversation history, attachments, and included story or character context. Usage can incur charges. Provider requests and pages opened in the browser can access the internet.

## Development

The [Swift host](native) uses AppKit and WebKit. The [shared React UI](packages/ui) uses HeroUI Pro. The [Bun runner](apps/runner) handles SQLite, streaming, and provider access using the [shared protocol](packages/protocol).

For a release, set the version in `package.json`, `LATENT_SIGN_IDENTITY` to a Developer ID Application signing identity, and `LATENT_NOTARY_PROFILE` to a saved `notarytool` keychain profile. Run `bun run release:mac` on Apple Silicon with Xcode and Python 3 installed. The [packager](scripts/package-mac.sh) compiles a [Bun](native/Bun-License.md) executable into each app. The [release script](scripts/release-mac.sh) tests the bundled runners on temporary loopback ports, signs and notarizes one DMG per app, staples the tickets, and writes `SHA256SUMS` under `build/release/<version>/`.

After all three images pass verification, the release script updates matching apps already installed in `/Applications` on the build Mac. It keeps the previous copies in `build/previous.*`. Use `bun run release:mac --no-install` to leave installed apps untouched.

```sh
bun run build
bun test tests
```

See the [Agent audit](docs/agent-audit.md) for the layout review, streaming measurements and coding test. Run `bun scripts/bench-agent.ts` to reproduce the local streaming benchmark without contacting a provider.

The [app icons](public/assets) are separate from the [Latent mark](public/latent.svg). After editing the SVGs, run `swift scripts/render-icons.swift` from the repository root to regenerate the Dock icons before packaging.

With port 3300 free, run `bun run start` for a foreground runner. To open an app in a browser against an existing runner, choose one of the following commands.

```sh
bun scripts/open.ts chat
bun scripts/open.ts scenes
bun scripts/open.ts agent
```

For UI checks, build first and install Node.js and Playwright Chromium. Set `CHROMIUM` to a local Chrome executable to use that instead. The tests use an in-memory library, temporary projects, and an ephemeral loopback listener. The Agent UI checks use a simulated coding client to test all three access modes without submitting a hosted request.

```sh
bunx playwright install chromium
node tests/screens.mjs
node tests/story.mjs
```

To include live local inference, start Flint with a model loaded and run `CHECK_FLINT=1 node tests/screens.mjs` or `STORY_LIVE=1 node tests/story.mjs`.
