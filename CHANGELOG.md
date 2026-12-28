# Changelog

## 0.52.1

This release fixes a security problem in the bb desktop app. If you use it, please update. It also adds a reasoning slider, keeps threads and diffs still while you read, and fixes many bugs across the composer, sidebar, Git and mobile.

### Security

- **Links can't take over the desktop window:** a crafted link in a thread, such as one inside a Mermaid diagram, could open a website in bb's own window, and that website could then run commands on your computer. This affects the desktop app in 0.52.0 and earlier. Links to other sites now open in your browser, and only pages from your bb server can use the desktop app's features. Thank you to [Adam Palmer](https://github.com/adam-palmer1) of [CWA Security](https://cwasec.com) for reporting it.
- **Safer MCP connections (experiment):** bb checks the address of every request to an MCP server, not only the ones used to sign in, and connects to the exact address it checked.

### Highlights

- **Reasoning slider:** set how hard a model thinks by dragging a slider in the model picker. Click the level's name for the full list. Codex's **Persistent** level is there too, and the timeline shows when Codex is sleeping.
- **Less movement while you read:** replies stay in place when you reopen a thread with screenshots, links and buttons no longer move away as you click them, and highlighted code stays still while a reply streams.
- **Parts of bb are now plugins:** Terminals, Local network, Prompt history and the Skills marketplace are bundled plugins you can turn off in Settings → Plugins. They are on by default and work as before.

### Improvements

- **Threads and search:** results keep the words you searched for in view, a search with a mistyped word ends sooner, and picking a thread with Cmd+K starts loading it right away. The Info tab and context card also list child threads from other projects.
- **Composer:** Ctrl+Enter or Cmd+Enter sends when no other action is set for it, attachments keep the order you added them in, and "Turn failed" shows above every other banner.
- **Sidebar and menus:** select a whole environment group with Shift-click, and start a new thread in an environment from its row on desktop. Long menus scroll instead of running past the edge of the window.
- **Agents:** Pi is now 1.12.0, which fixes threads that got stuck when compaction failed at high thinking levels. Provider usage shows Codex member spending limits.
- **Desktop:** the loading window shows right away, even when your login shell is slow.
- **Names in any language:** branch names bb creates keep letters from every script instead of dropping them.

### Fixes

- **Server:** fix a crash loop caused by a bug in Node's HTTP client, and pauses while bb cleans up many environments or a plugin reads a lot of stored data.
- **Git:** fix changes not refreshing when a thread runs in a subfolder of a repository, wrong totals for files with brackets in their names, errors reading files that aren't committed yet, and Git Changes jumping to another file as the list changes.
- **Composer and queue:** fix attachments being left out when you switch projects during an upload, a second click on the queue deleting your message, and New thread forgetting your Worktree choice.
- **Messages:** fix single-line code blocks running together and videos in Markdown showing as broken images.
- **Mobile:** fix swipes that stop working after you fold or unfold an Android phone, and panels closing when you swipe across a wide diff.
- **Machines:** fix Tailscale status on macOS, connections that timed out behind a proxy, and plugins that couldn't be built on added machines.
- **Keyboard:** fix Option shortcuts on macOS with a Russian layout.
- **Plugins:** plugins that failed to load while you were offline load when you're back online.

### Experiments

These are on for early adopters. Everyone else can turn them on in Settings → Experiments.

- **Faster timelines (new):** bb keeps a thread's timeline ready instead of rebuilding it each time you open the thread.
- **MCP connections:** connect servers that run as a local command, after you approve the exact command. Threads can show a server's own interactive views (MCP Apps), agents can use a server's skills, and you can sign in through your company or with machine credentials.
- **bb harness:** new models show up without a bb update, the picker says which provider each model comes from, and you can clear a thread's context. The timeline shows the pictures the agent looks at, and edits made at the same time no longer overwrite each other.

### Plugins

- **Your plugins keep working:** plugins built with `@get-bb/plugin-sdk` need no changes and no rebuild.
- **New plugin API preview.**
- **Better development on Linux:** `bb plugin dev` now notices every save.
- `@get-bb/plugin-sdk` goes from 0.6.255 to 0.6.343.

### Thanks

Thank you to [@Danielalnajjar](https://github.com/Danielalnajjar), [@OXI-717](https://github.com/OXI-717), [@cleanunicorn](https://github.com/cleanunicorn), [@frenme](https://github.com/frenme), [@humanbeeng](https://github.com/humanbeeng), [@idrevnii](https://github.com/idrevnii), [@lanjak](https://github.com/lanjak), [@nazzysar](https://github.com/nazzysar), and [@salemsayed](https://github.com/salemsayed) for contributions to this release.

## 0.52.0

A faster, steadier bb with six new early-adopter experiments. On performance and stability: spinners and shimmer animations no longer burn a fifth of a CPU core while agents work, the app boots with a smaller payload and starts thread reads before React mounts, long-lived windows stay fast across days of uptime, failed turns offer one-click Resend or Continue, and ACP notices no longer kill running commands. For early adopters, this release adds **bb harness**, **MCP connections**, **Multiple server routes and device sign-in**, **Reply to several threads (Bulk reply)**, **Sidebar pagination**, and **remote inline-vis assets**.

### Experiments

New for early adopters (off by default; enable in Settings → Experiments or turn on **Become an early adopter**):

- **bb harness:** a built-in agent that runs inside the bb server and reaches your machines through JavaScript `codemode` scripts and tools, so a thread needs no project and no machine to start. Supports background scripts (shown above the composer, kept across restarts and stoppable), saved and grep-able cut script outputs (`script_output`), image reading, web search, compaction, creating or attaching worktrees and machines (shown in the Diff tab, Terminals, Info tab, sidebar PR badges, Tasks and GitHub PR tab), multiple sign-in accounts per provider, Google AI Ultra sign-in, and routing through Account Pooler's Claude and ChatGPT accounts.
- **MCP connections:** connect an HTTP or OAuth MCP server to bb once in Settings → MCP connections (or import servers from Claude Code, Codex, OpenCode and Gemini) and make its tools available across Claude Code, Codex, ACP agents (including stdio-only ones through a local proxy) and bb harness. Control access per project, thread and tool, sign in with OAuth right from the thread when needed, and let agents propose adding, importing, changing or removing connections behind your approval card.
- **Multiple server routes and device sign-in:** expands `serverRoutes` with **Settings → Devices**, where you sign in other browsers, phones and computers and can enable **Require sign-in** (required for the Local network route). Outdated mobile apps get an update prompt while device sign-in is available.
- **Reply to several threads (Bulk reply):** multi-select threads in the sidebar and choose **Reply to N threads** to send one follow-up to all of them from a single composer.
- **Sidebar pagination:** loads the Custom thread list in pages (default 50 roots) on desktop and mobile when using default sorting and grouping, with pinned threads always shown.
- **Show images in remote inline visualizations:** embeds sibling images, stylesheets, scripts and media (up to 16 MiB and 256 files) into `inline-vis` HTML previews so they render when viewing bb through bb connect.

### Performance

- **Far less CPU while agents work:** spinners, pulses, shimmer and indeterminate progress bars now animate on HTML wrappers with compositor-only transforms, pause when scrolled off screen or when the window is hidden, and respect `prefers-reduced-motion`. A visible window with running agents used to spend about 17% of a CPU core restyling SVGs every frame.
- **Lighter boot and faster thread opens:** `index.html` ships a lean plugin summary instead of the full plugin list (20 KB down to 8 KB gzipped on a 63-plugin install), and the command palette, status overlays, compact mobile drawer, page-only data code and rarely rendered plugin SDK components load after first paint. Opening a thread starts its detail and timeline fetches on click or at boot before React mounts, and tab or phone wake signals coalesce into one probe per socket and one catch-up per wake.
- **Capped file-change diffs:** large `fileChange` diffs are capped at store time (32 KiB per file, 256 KiB per event, with the original kept for 7 days and full line counts preserved), stopping threads with large generated files from blocking timeline loads (one 449 MB thread used to take 44 seconds).
- **Faster timelines and streaming:** unchanged timeline rows keep their object identity across streamed deltas, pagination budgets measure inline previews instead of full accumulated child output, outline previews stop scanning at the 200-character cutoff, detached scrolls skip duplicate layout passes, and remaining timeline and prompt-history SQLite readers use cached prepared statements.
- **Faster `@` mentions and pickers:** plugin mention search streams each provider's group as it answers instead of waiting for the slowest provider, cached GitHub issue and PR mentions resolve without spawning `gh`, and large command groups in the composer picker are windowed instead of mounting hundreds of buttons at once.
- **Faster git refreshes and disk scans:** dirty git status refreshes reuse cached branch totals and re-diff only edited files (370 ms down to 70 ms on a 300-commit branch), marketplace search batches its database reads, host RPC and timeline row validation dispatch directly by type/kind, and skill listing, plugin hashing, installs and process checks run per-file disk work 16 at a time.
- **Faster mobile Home:** mobile Recent threads render incrementally (30 rows initially, extending by 40 as you scroll) instead of mounting every thread at once (on 1,277 threads in iOS Safari, longest frame dropped from 812 ms to 74 ms).

### Reliability

- **Resend or Continue a failed turn:** when a turn fails, a bar above the composer offers **Not delivered · Resend** (sending your message again verbatim when the provider never accepted it) or **Turn failed · Continue** (sending a continuation when it was accepted), and stays hidden while a retry is already queued. `bb thread show` reports the failed turn and its retry command, and `POST /threads/:id/retry` refuses threads whose environment setup failed instead of retrying an older turn.
- **ACP notices no longer kill running commands:** on ACP agents without in-place steering (such as Antigravity), steers wait for an open tool call to finish before cancelling, and bb's own notices (such as a child thread finishing) and `bb thread tell` use a non-interrupting mode so they run after the current prompt instead of stopping a shell command in progress.
- **No duplicate turns on flaky connections:** if a browser or phone re-sends a Send request after losing the response on a dropped connection, bb answers with the first send's result instead of queuing a second copy.
- **Long-lived windows stay fast:** the renderer bounds unsubscribed keyed plugin RPC caches (256 keys) and trims timeline rows that accumulate far above the latest window (past 200 extra rows), so leaving bb open for days no longer slows every live update down.
- **Zero-byte attachment downloads fixed:** the host daemon keeps the HTTP response alive while opening the destination file, preventing Node's garbage collector from cancelling the unread body and staging 0-byte images.
- **Skills no longer break thread starts:** bb raises the skill file limit to 10,000, skips oversized skills and skills with file names the daemon refuses to stage (such as backslashes or Windows drive prefixes), and re-reads stale or corrupt cached skill trees instead of failing every thread start.
- **SQLite WAL locks survive plugin reloads:** detaching a database in the checkpoint worker no longer closes a raw `-shm` descriptor and releases POSIX locks held by other open connections, preventing outside readers from truncating `-shm`.
- **Stuck queues and forks fixed:** queued messages parked while a machine was offline are re-offered on periodic sweeps if the reconnect wake missed them; messages sent while an empty fork or side chat starts now dispatch instead of waiting on "Waiting for environment"; idle forks wait in the queue during a hold or offline host instead of failing with HTTP 500; and automatic queue dispatch skips archived threads.
- **Environment cleanup and stop recovery:** environments whose machine has already been removed finish cleanup cleanly instead of getting stuck in "Needs recovery." Pressing Stop while an environment is setting up keeps the startup intent so your next message provisions a fresh environment instead of stalling on "Preparing environment."
- **Plugin RPC reads don't freeze until reload:** tagged plugin RPC reads (such as Git status and PR status) time out after 75 seconds so a lost response after sleep or resume no longer leaves the Diff panel and commit menu stale until reload.
- **Stalled machine-auth proxy TLS handshakes retry:** on machines enrolled through bb connect, the host daemon retries an upstream request on a new connection when a TLS handshake stalls silently instead of hanging until the caller times out.
- **Slow login shells still finish loading:** when a busy machine's interactive login shell probe misses its 3-second startup wait, it keeps running in the background for up to 30 seconds and applies its PATH once ready. When `$SHELL` is unset (such as under macOS `launchd`), terminals, PATH probes and Ghostty fall back to the account's login shell instead of `/bin/zsh` or `/bin/sh`.
- **Push notifications:** Expo push batches split across different Expo projects (such as stable and nightly mobile apps) instead of failing the whole batch with `PUSH_TOO_MANY_EXPERIENCE_IDS`, and device tokens reported as unregistered in Expo delivery receipts are removed automatically.
- **Workflows:** a workflow job that grows the QuickJS WASM heap keeps its run result instead of aborting on disposal.
- **Desktop:** Electron is upgraded to 45. Startup times out and shows "Could not reach this bb server" when a server accepts a connection and stops responding instead of hanging on "Opening bb," and a closed `stderr` pipe no longer opens an uncaught `EPIPE` error dialog.
- **Windows and macOS:** on Windows, the host watcher names the native backend explicitly so `@parcel/watcher` never flashes a stray `cmd.exe` watchman window at startup, and closing a terminal releases `conhost.exe` processes through ConPTY. On macOS, local Browser Automation sessions shut Chrome down gracefully so Chrome 156+ stops leaving behind APFS app-bundle clones.

### Usability

- **Machine icons and quieter offline warnings:** bb detects each machine's kind (laptop, desktop, server or cloud) and OS (macOS, Windows and 21 Linux distributions) and draws both in its icon. You can override the type and toggle **Warn when offline** per machine in Settings → Machines → a machine (and via CLI/SDK); offline warnings default to off for laptops so closing your lid no longer triggers sidebar attention badges.
- **Cleaner Settings and Updates:** every Settings page shares a consistent header breadcrumb and action layout with no duplicate page headings, and the Updates page and sidebar update card have cleaner typography, alignment and mobile wrapping. Loading states show one matching placeholder per surface instead of stepping through generic skeletons.
- **Clearer terminology:** UI, CLI output and docs now call an agent's directory a **folder**, its lifecycle an **environment**, and a git working copy a **checkout**, instead of overloading "workspace" (persisted settings, paths, CLI flags and API identifiers are unchanged).
- **Account Pooler selection modes and Ultra plans:** Settings → Account Pooler and `bb pool account list` now mark the **Active** account, label Claude Max 20x subscriptions as **Ultra**, and add account selection strategies (**Stay on current**, **Back to first**, **Spread load** and **Expiring quota first**).
- **Richer reasoning and live status:** expanded reasoning panels render Markdown, and the live status line extracts the model's current thinking heading or line instead of showing a static `Thinking…` (without flickering back to `Working...` in rolled-up turns).
- **Wider inline visualizations:** `inline-vis` frames can now grow past the text column to the same width as wide Markdown tables.
- **More flexible file opening:** Search files and `bb thread open` can open files outside the thread's folder on the host; file openers can claim files by exact name or `*` pattern (so `.env`, `.env.local`, `Dockerfile` and `Dockerfile.dev` open in File Editor instead of read-only preview); and explicit host files open in Monaco Editor (with a working file tree) and PDF preview. Clicking file links in threads with no environment opens them on the server's machine with a machine picker.
- **Docs and Tasks editors:** both editors move to TipTap 3 and preserve plain URLs, lone tildes, literal HTML entities and intentional Shift+Enter hard breaks when saving Markdown.
- **Interactive POSIX terminals start as login shells:** **Open Terminal** on macOS and Linux launches with `-l` so `~/.zprofile` and `~/.bash_profile` load, matching Terminal.app and VS Code.
- **Marketplace screenshots and thumbnails:** git and local-directory marketplaces now display their declared screenshots, and catalog thumbnails open in the shared image viewer.
- **Search and pickers:** plugin catalog search and picker filtering match query words independently across fields.
- **CLI:** `bb automation create` resolves omitted `--provider` and `--model` through bb's new-thread defaults; `bb machine create --provider manual --no-wait --json` includes the enrollment command directly in JSON output; and `bb thread count` accepts `--include-archived` and `--include-hidden`.
- **Rex terminal:** Rex appears in the macOS **Open in** list.
- **Mobile:** on iOS, composer dictation records natively so background music resumes afterward; message, code-block, diff, queue and banner icon actions have 40–44 px touch targets while keeping compact row spacing; the expanded queue drawer fits above the open keyboard; the mobile thread `…` menu collapses **Open folder in…** apps into a submenu; and project names shorten cleanly before wrapping the composer footer.

### Agents

- **ACP in-prompt steering:** agents that advertise `_meta.steering` (OpenCode 2.2.7+, omp 18.13+, `claude-agent-acp` and `codex-acp`) take steers directly inside the running prompt instead of cancelling and resending, and steers no longer restart the agent process if environment variables change mid-turn.
- **ACP token usage and approvals:** the ACP bridge now emits token usage from prompt results and `/compact`, and `accept-edits` approves in-workspace `file_change` requests for every ACP agent (Antigravity, omp, fx and generic ACP), not only Grok Build.
- **Antigravity (`agy`):** lists bb plugin tools behind `bb_search_tools` and `bb_call_tool` so Antigravity's global MCP tool size cap no longer silently drops tools such as `AskUserQuestion`; reports Antigravity quota in Provider usage and `bb settings usage`; and offers Fork when `agy` advertises `session/fork` (`agy` 1.5.25+).
- **Grok Build:** reads sign-in status from `~/.grok/auth.json` or `XAI_API_KEY` on stable 1.0.x CLIs that lack `grok whoami`.
- **OpenCode and ACP reliability:** model discovery waits for OpenCode's late `config_option_update` provider list, fork capability probing runs only when an agent's thread runs instead of polling every 5 seconds on all hosts, worktree `.git` metadata roots stay out of `additionalDirectories` so agents don't load stale `AGENTS.md` from the base checkout, failed reasoning probes retry instead of caching `unknown` forever, clean idle exits no longer emit false warnings, agent-initiated turns stay open while waiting on dynamic tool results, and full stderr is shown when an ACP agent exits early.
- **Claude Code:** waits for SDK initialization before accepting a thread start or input (preventing bogus sessions when the launcher exits early), reads its update channel from settings instead of running `claude doctor`, sends its Account Pooler token in `ANTHROPIC_CUSTOM_HEADERS` so remote machine-auth proxies don't overwrite it, reports API-key/Bedrock/Vertex logins without plan usage as an error rather than signed out, and treats `session_title_changed` and `dev_intent` system events as noise.
- **Codex:** drops file write roots (`packed-refs`) on Linux so worktree bubblewrap sandboxes start cleanly instead of exiting 101; Account Pooler returns `usage_limit_reached` when Codex quota is exhausted so Provider Retry schedules a retry instead of holding a concurrency slot; `codex.ai.status` reports expired ChatGPT credentials as not ready; and active foreground turns stay out of the 5-minute start timeout when a helper turn finishes without a parent link.
- **Pi:** upgraded to Pi 1.9.0; failed catalog readiness probes kill their child process cleanly; non-display session events are treated as noise; and whitespace-only assistant blocks (`"\n\n"`) no longer split a running turn into dozens of separate steps.
- **Account Pooler and usage:** multi-account usage checks serialize per provider with 30-second to 5-minute backoff and keep current cached quota windows visible during rate limits, clear stale Claude 5-hour windows and refresh usage while an account is busy, and label consumed quota clearly in the sidebar card.
- **Model picker:** reopening the model picker while it shows a sign-in error refreshes immediately instead of holding the cached failure, and provider startup timeouts carry typed error codes so Provider Retry can retry them.

### Bug fixes

- Fix single tildes (`~`) in chat Markdown and the queued-message drawer being parsed as strikethrough; double tildes (`~~`) are now required.
- Fix chat Markdown resource references (`@thr_…`, `@proj_…` and message anchors) inside code spans and HTML-enabled replies.
- Fix Vue, Svelte and Astro diffs leaving `<style lang="scss">`, Pug and other lazy embedded language blocks unhighlighted.
- Fix Diff tab and changed-files links doubling subfolder prefixes or missing sibling files when an environment is a git subfolder, and show the changed-files composer segment when changes exist only in extra repositories.
- Fix the thread timeline and context card shifting layout while rows mount, replies stream, or the pinned context card fills on slow connections.
- Fix assistant context written before a question or form card folding into the `Worked for` summary row.
- Fix bare-key shortcuts (such as Tasks' `c` or custom single-letter bindings) firing instead of typing into Quick palette search.
- Fix keyboard shortcut hints sticking after a modifier key is released, and browser focus dropping on sandboxed iframe pointer presses.
- Fix line breaks being lost in tool result text blocks, and inherited Mermaid flowchart labels losing contrast.
- Fix repeated "Preparing" lines in a new thread's setup log, and label an unstarted thread's empty queued row "Start thread."
- Fix ACP tool announcements mis-binding unrelated tool calls when an agent announces a bb tool in a wrapper shape.
- Fix provider maintenance probes failing update discovery when `npm` prints warnings to stderr.
- Fix automation inline script updates stacking UUID suffixes onto file names until hitting `ENAMETOOLONG`, and `concurrency-limit` probing hosts that are removing or suspending.
- Fix composer reuse lookups leaking across projects, project-default automation pickers using the wrong machine's permission ceiling, and new provider machines inheriting the primary host's permission ceiling.
- Fix `bb access logout` failing on revoked or non-JSON 401 token renewals, and Browser Automation CLI session-loss and timeout errors missing recovery hints.
- Fix native mobile settings showing desktop browser pairing controls, and hosted OAuth CIMD validation rejecting clients such as ChatGPT that advertise `token_endpoint_auth_methods_supported: ["none", ...]`.

### Plugins

- **Server-placed providers and MCP server contributions:** providers can declare `experimental_placement: "server"` with `experimental_serverBridge` (including per-model `sessionOptions`) and `experimental_activeTurnDisplay: "rollup"`; plugins can add HTTP MCP servers to host agent sessions with `experimental_contributeMcpServers` and inspect verified callers with `bb.http.experimental_caller(context)` and `experimental_oauthScope`.
- **New UI and backend surfaces:** `experimental_FollowUpComposer` (with `"threads"` composer scope and `destination`), `experimental_WideBlock`, `experimental_machineIconName` and `host.experimental_icon`, `experimental_filenames` and `experimental_matchFileName` on `fileOpener`, `experimental_experiment(key)` on backend, `experimental_alwaysListed` on agent tools, `experimental_workEnvironmentIds` on threads, `experimental_page` on sidebar hooks, `experimental_search` on panel props, and `project` target (with `mixed` state) on provider/model pickers.
- **For plugin authors upgrading:** `provider.env-resolved` events omit environment values by default (pass `recordValue: true` on non-secret plugin env entries to keep recording them). `acpPermissionCliSchema` removes the unused `readonly` key (strict configs with `readonly` now fail validation). `threads.spawn` and `threads.fork` always attribute `origin: "plugin"` to the calling plugin's own `originPluginId`. Composer voice and recording bar switch from `stream` to `levels` (`ExperimentalVoiceLevels`; built plugins still receive `stream`). `ExperimentalComposerInput.handoff` is superseded by `destination` (older built plugins still receive `handoff`). `AcpDialect` removes `asksBeforeWorkspaceEdits` and adds `deferBridgeTools`.
- `@get-bb/plugin-sdk` goes from 0.6.216 to 0.6.255.

### Security

- **Environment secrets stay out of thread logs:** `provider.env-resolved` timeline events now omit environment variable values by default unless a plugin explicitly opts a non-secret value in with `recordValue: true`, preventing Account Pooler and plugin tokens from being written into event logs and `bb thread log --json`.
- **Verified thread callers and API audit log:** agent `bb` calls now carry an HMAC-signed `BB_THREAD_TOKEN` (withdrawn when a thread is archived or deleted) so a process cannot spoof another thread's `x-bb-caller-thread`, verified agents and plugins can no longer attribute spawns or sends to another thread or plugin, and mutating API requests log their verified caller.
- **Plugin panel routes stay inside the plugin:** `.` and `..` segments (including `%2F`-encoded traversal in split panes) are stripped from plugin panel `subPath` routes so a plugin cannot navigate outside its own panel.
- **Claude Code sandbox preserved:** turning off bb's workspace sandbox or switching to Full Access now restarts Claude instead of sending `sandbox: { enabled: false }`, which previously overrode a user's own `.claude/settings.json` sandbox.
- **Dependency security updates:** upgraded `cross-spawn` (7.1.2), `ws` (8.23.1 / 7.5.14), `dompurify` (3.5.1), `node-forge` (1.4.4), `terser` (5.51.4), `glob`, `minimatch`, and moved `@bb/server-archive` to `tar` 8.1.3 for PAX/header parsing advisories.
- **MCP gateway and device sign-in hardening (experiments):** MCP gateway tokens are bound to the machine they were minted for and revoked when their thread ends, and bb connect stamps a per-start tunnel marker so LAN peers cannot forge `x-bb-gate-*` headers.

### Thanks

Thank you to [@Danielalnajjar](https://github.com/Danielalnajjar), [@KyleTryon](https://github.com/KyleTryon), [@Willhong](https://github.com/Willhong), [@afn](https://github.com/afn), [@andyshinn](https://github.com/andyshinn), [@corbt](https://github.com/corbt), [@dante01yoon](https://github.com/dante01yoon), [@lanjak](https://github.com/lanjak), [@matthewdias](https://github.com/matthewdias), [@matthiasvongrundherr](https://github.com/matthiasvongrundherr), [@salemsayed](https://github.com/salemsayed), [@smsunarto](https://github.com/smsunarto), [@steveafrost](https://github.com/steveafrost), [@tomdale](https://github.com/tomdale), and [@upokusaev](https://github.com/upokusaev) for contributions to this release.

## 0.51.0

A release about starting work faster and keeping it running. Worktree threads can start on a worktree that's already set up, projects can span more than one folder or repository, and archived threads can move out of the database into cold storage. Google Antigravity and Vercel Labs' fx join the built-in agents, Grok Build replaces Cursor, and an expired MCP login now asks you to sign in again instead of losing the server's tools. Remote machines need fewer round trips and stay connected through busy databases and noisy terminals, the server writes to disk far less often, and several server crashes and stalls are fixed. This release includes everything from 0.50.1, which shipped without notes.

### Reliability

- **Fewer server crashes:** a client that resets its connection during a WebSocket upgrade, such as a machine dropping mid-connect, no longer crashes the server with `read ECONNRESET` or `write EPIPE` (about 1,000 reset upgrades used to be enough), and neither does a malformed request path. Stopping a thread during a plugin tool call no longer exits the server on Node 26.4.0 to 26.6.0, and work a plugin started that fails without a stack trace, such as an aborted `fetch`, is logged against that plugin instead of exiting the server.
- **The server starts after a crash during thread creation:** each thread left in "starting" by a crash held up startup for 30 seconds, so three of them made startup miss the launcher's 60-second health check every time. A machine still being set up, such as one waiting for Manual enrollment, also held the server past that check, and a plugin whose files never finish reading, such as a cloud-synced file evicted to an online-only placeholder, stalled startup. bb now resumes those threads in the background, doesn't wait on machines being set up (startup took over 60 seconds, now about 1.4), and fails a stuck plugin load after a deadline.
- **No more server stalls from long histories:** looking up a thread's sent messages no longer reads every request in the thread (one lookup stalled a server with a 6.8 GB database for 28.6 seconds), and thread search reads only the page it returns (a search for `the` went from 207 ms to 37 ms, and took 2 seconds in production). Nine more history lookups, the startup check for interrupted forks and environment path lookups read only what they return.
- **Machines stay connected:** the server answers daemon heartbeats without a database write, so a slow or locked write (up to 748 ms) no longer closes a machine's connection. A terminal's output only crosses to the server while a client has it open, and is always paced. Before, a terminal printing fast over a slow link filled the daemon's send queue, and every request, terminal and turn on that machine failed in a reconnect loop every 0.6 seconds. A machine catching up after a long disconnect uploads its backlog 500 events at a time (one 150,000-event upload blocked the server for 5.7 seconds and lost every event when it failed), and a batch the server rejects as too large is split instead of resent.
- **A failed send keeps your message:** if sending fails after you've started typing the next message, the failed message comes back into the composer above what you typed, with its attachments. A queued or sent message that disappears while you edit it also goes back into the composer instead of being dropped.
- **Approvals survive a message from another thread:** a `bb thread tell` from another thread, or a child thread's outcome notice, that joins your turn no longer turns off that turn's approvals. Before, Codex restarted the turn with approvals off and dropped the step that needed approval, and Pi and ACP agents had later approval requests declined without asking.
- **Automations no longer get stuck:** an automation run, workflow call or delegated task closes when its thread ends in any way, including a deleted queued message or an archived or deleted run thread. Before, one stuck run made every later run of that automation join it. Workflows no longer cancel a worker while it returns its structured result, `bb workflows status` and `history` show the provider's error (for example a 429 rate limit) instead of `Workflow worker failed`, and a workflow no longer retries failures provider retry has already given up on.
- **Cleanup that needs recovery says so:** workspaces and worktrees with read-only folders, such as a Go module cache, are removed instead of ending up in "Needs recovery" (with storage retention on, this failed about 120 times a day), and worktrees that once had a rebase conflict can be removed. On Linux, recovery works on machines with normal login sessions instead of refusing because of `systemd --user` and `gpg-agent`. A machine whose removal keeps failing retries after 1, 2, 4 and 8 minutes, then hourly, and shows `Needs recovery:` with the error, instead of retrying every minute forever. Sending to a thread whose old environment needs recovery shows the recovery error instead of waiting forever.
- **CLI commands report failures:** `bb machine remove`, `bb machine retry-cleanup`, `bb environment cleanup --recover`, `bb environment delete` and `bb thread stop` exit non-zero when the operation failed, including with `--json`, instead of printing success. `bb-app start` stops restarting a server that won't start instead of retrying every second.
- **`bb` works on machines enrolled through bb connect:** `bb` commands no longer get HTTP 401 in plain shells, terminals and automation scripts on those machines. The `bb` command a machine puts on your PATH runs the version of bb the machine currently runs, also from ssh, cron and systemd after a server move, and Settings → General → Command line can replace it.
- **Linux memory pressure:** one agent killed for memory no longer stops every thread. The machine daemon adds `OOMPolicy=continue` and `ManagedOOMPreference=avoid` to its systemd unit when it starts, which units installed before November 4, 2026 lacked.
- Starting a thread that needs a disabled environment plugin (Project checkout, Worktree or Personal workspace) fails right away and says which plugin to enable, instead of staying in `starting`.
- A plugin @-mention provider that hangs, such as File Manager waiting on a macOS iCloud prompt, no longer piles up one stuck search per keystroke.
- A nested bb that routes through its parent's Account Pooler keeps using the pool through a slow availability check, instead of dropping off it for 30 seconds and failing Claude Code turns with `Not logged in`.
- With machine Git credentials on, bb's GitHub credential helper applies only to github.com, so your own helpers for GitLab, Bitbucket and other hosts keep working.
- Git requests that are cancelled or time out after 30 seconds stop their `git` processes instead of leaving them holding the machine's git queue.
- bb's git reads ignore your git display settings and language, so `color.ui=always`, `diff.noprefix` and similar settings, or a translated git, no longer break the Diff panel.
- Text bb shortens before sending it to an agent is no longer cut in the middle of an emoji, which made Codex drop the message.
- The timeline shows every row where its content starts: notices from a turn no longer show after its reply, and two turns running at once no longer show one whole before the other.
- A message queued for a thread just as it's archived or deleted is rejected with `thread_not_writable` instead of being stored.
- bb trims the previous run's `server-stdio.1.log` and `host-daemon-stdio.1.log` to their last 10 MB at each start. Leftover files had grown to 594 MB and 887 MB.
- **Desktop:** a window whose renderer crashes reloads itself instead of staying blank.
- **Running from source:** `pnpm start` no longer gets stuck with every bb process stopped when the login shell probe times out, and a fresh clone starts after `pnpm install`.

### Performance

- **Far fewer disk writes:** bb copies its write-ahead log into the database once 1,000 pages are waiting, instead of every 100 ms. With 34 databases on Linux, a minute of activity went from about 2,300 fsyncs and 125 MB written to about 30 fsyncs and 15 MB.
- **Faster remote machines:** connections to a machine on another computer are compressed (terminal text shrinks to about a third), small messages such as keystroke echo no longer wait behind downloads or terminal output, and downloads stream as binary. On a 45 ms relay link, downloads went from 2.1 to 3.3 MB/s and the first byte arrives in 130 ms instead of 520 ms.
- **Fewer round trips to remote machines:** on a machine 200 ms away, creating a worktree thread responds in 240 ms instead of 470 ms, refreshing branches takes 270 ms instead of 531 ms, opening a skill 219 ms instead of 584 ms, and image previews 206 ms instead of 411 ms. Each turn no longer copies every project skill's full text from the machine (73 KB down to 3 KB per turn on the bb repo).
- **Faster `@` mentions:** on a 100,000-file project each keystroke took 237–1,451 ms and now takes 36–99 ms. GitHub issue and pull request suggestions take under 0.1 ms per keystroke with 40 repositories, down from 34 ms.
- **Faster plugin and marketplace installs from git:** refreshing a git marketplace whose ref hasn't moved no longer clones it (87.7 s down to 0.75 s on one monorepo), adding one fetches only its catalog (87 s down to 3.5 s), and installing one plugin from a monorepo checks out only that plugin (86 s down to 10 s). Plugin installs and updates download only the commit they need, so large repositories no longer hit the 5-minute install timeout. Catalogs download compressed (1.84 MB down to 586 KB for bb-community).
- **A quieter Diff panel:** while an agent works, the Diff panel checks the machine once per change instead of twice a second and reloads only what changed (122 reloads a minute down to 22 in one test). Gitignored build and test output folders such as `dist/` and `coverage/` no longer trigger a git status check every second.
- **GitHub PR Status uses less of your GitHub quota:** a branch lookup costs 1 GraphQL point instead of 3, and 25 lookups in one request cost 1 point instead of 75, so many environments no longer use up the hourly allowance every `gh` call on the machine shares.
- **Faster CLI:** `bb thread wait` waits with one long-poll instead of asking every 250 ms, `bb status` and `bb thread show` send their reads together (733 ms down to 439 ms against a server 100 ms away), and plugin commands such as `bb git` start about 50 ms sooner.
- **Less to load up front:** plugins can load their UI in parts as screens need them, bundled plugins do, and reloading a thread with the Diff tab open on a slow connection starts the diff viewer 8 seconds sooner. Boot JavaScript is 9.8 KB smaller, and switching back to a thread reuses its parsed Markdown (21 ms down to 10 ms per switch).
- A machine reconnecting no longer makes every open app refetch its thread lists, the conversation outline no longer re-reads the whole thread after every turn, and timelines with many turns and questions no longer slow down faster than they grow.
- The server reuses prepared database statements for thread state, queues, timeline reads and event writes, checks each thread event against the right schema the first time (2 to 11 times faster per event), and views a 100-call workflow run in 4 ms instead of 312 ms.
- bb no longer keeps duplicate copies of command output and file-change diffs once an item finishes. Existing threads are cleaned up in the background after you update.
- bb connect no longer compresses responses the server already compressed (an 8 MB response took 258 ms of CPU, now 37 ms), and opening a terminal with a long scrollback no longer blocks the daemon and server for about 30 ms.

### Usability

- **Warm worktrees:** the Worktree plugin can keep up to 4 worktrees per project set up ahead of time and hand one to each new worktree thread, so the agent starts without waiting for `git fetch`, `git worktree add` and your setup script (24–33 seconds on the bb repo). A warm worktree behind the remote is fast-forwarded and set up again at handoff, so a thread never starts on older code. Turn it on per project in Settings → Warm worktrees or with `bb worktree pool set`, and the branch picker shows how many are ready, for example "2 warm".
- **Projects with more than one folder:** a project can list folders outside its checkout, such as sibling repositories, in Settings → Projects → a project → Folders, or with `bb project folder add`. The agent can read and write them, its instructions name them, and @-mentions search them. A worktree thread can also branch those repositories (**Also branch:** in the branch picker), each with its own worktree and setup script, and the Changes panel groups changes by repository.
- **Cold storage for archived threads:** Storage & retention can move archived threads out of `bb.db` into compressed files and bring them back. Archived threads made up 99% of the events in one 10.9 GB database. Turn on **Move archived threads to cold storage**, or run `bb storage retention --cold-store-after <days>`, and restore or delete them from the Cold storage row. `bb thread export` and `bb thread import` move one thread as a file.
- **Start worktree setup sooner:** a new thread's worktree setup no longer waits for its title, and several Local threads started on one checkout share one environment instead of failing with "Workspace is being prepared by another thread." `bb environment create` creates an environment without a thread.
- **Stop one background command:** the background-command banner lists each running command with **Stop**, so you can stop one without stopping the turn, and Codex commands that outlive their turn appear there too. From the CLI, use `bb thread background-tasks list` and `stop <task-id>`.
- **Edit a message while the agent is working:** editing a sent message during a turn stops the turn and runs the edited message. Before, the edit was discarded.
- **No more jumps while a thread loads:** Markdown images reserve their last size, so reopening a thread with images no longer pushes the reply off screen (1,050 px in one test), and a code block a plugin draws, such as an inline chart, keeps its size while the plugin loads.
- **Tailscale plugin:** install the official Tailscale plugin from Plugins → Browse plugins and set up Tailscale Serve for bb in one click from Settings → Tailscale, or with `bb tailscale setup`. Choosing Tailscale as the machine connection method enrolls new machines over `https://<machine>.<tailnet>.ts.net`. bb never replaces another Serve mapping, and teardown removes only its own.
- **Ask before quitting:** quitting the desktop app while agents are running asks first. Turn it off in Settings → General → Ask before quitting.
- **Notify the device you're using first:** turn this on in Settings → Push notifications, and the device you used in the last two minutes is notified right away, while your other devices hear 90 seconds later only if the thread is still unread.
- **Commands wait for their argument:** picking a command like `/goal`, `/loop` or `/batch` from the slash menu inserts it so you can type an argument, instead of sending it empty. Only bb's `/clear`, `/compact` and `/handoff` send on pick, and your own project and personal skills rank above an agent's bundled commands.
- **Keyboard shortcuts on any layout:** shortcuts work on Cyrillic, Greek, Hebrew, Arabic and other non-Latin layouts, and digit shortcuts work where the number row types symbols. Enter and Escape no longer submit or close fields while you confirm Chinese, Japanese or Korean input. F-keys, Ctrl+letter and Alt chords work in a focused terminal, while keys a shell reads, such as Ctrl+C, still go to it.
- **Pick which plugin renders each part of bb:** Settings → Appearance gains a Thread header title row and a Markdown section for code blocks and message directives, and all these picks sync across your devices. A crashed composer or thread list falls back to bb's own with a Reload button instead of leaving the area empty.
- **Update card:** **Skip** hides the sidebar update button until a different update arrives, and **Show provider CLI updates in the sidebar** in Settings → Updates keeps agent CLI updates out of it.
- **Turn off marketplaces:** each marketplace in Settings → Plugin marketplaces has a switch, or run `bb marketplace disable <name>`. Plugins already installed from it keep running and updating.
- **Forks:** a fork uses the model and reasoning picked in the source thread, forks from the CLI and plugins go into the source's section, and Fork works at the nesting limit.
- A thread started with only a long paste or an attached text file is titled from that text instead of `Thread thr_…`.
- A handoff continuation of a child thread sits next to its source instead of at the top level.
- Plugin message actions, such as Side chat's **Reply in side chat**, show only on the messages they work on.
- The Info tab shows Parent, Project and plugin rows for a thread with no environment, and the Info tab and thread context card list the pull request before Git.
- The GitHub PR tab lists only PRs from the thread's repositories, with a **Repository** menu for others.
- Tasks shows sub-tasks under their parent with a done/total count, shows full task keys, has a search field, and `c` creates a task.
- Questions render their Markdown. In the Active child threads card, Cancel on a child's question ends the question; use **‹ Active child threads** to go back without answering.
- Cmd/Ctrl-click a `+` in the thread list or the parent thread link to open it in a split, and a split pane becomes active when keyboard focus enters it.
- Next/previous thread shortcuts no longer open a rename when pressed twice quickly.
- `bb thread show` shows the thread's provider, model and reasoning level. `bb thread list` and `bb environment list` show 200 rows by default and say how to get the next page.
- Settings → Skills shows a skill several agents read, such as one in `~/.agents/skills`, as Shared.
- The provider usage panel shows a refresh error on the account that failed and keeps its last readings.
- bb checks agent CLI status again when a machine's environment variables change, so the composer stops saying "<Provider> not installed" once it is.
- Reload window (Cmd+R) and the new Force reload window (Cmd+Shift+R) can be rebound in Settings → Keyboard, and so can Settings' `/` search.
- VSCodium is in the **Open in** list.
- **Server switcher:** a bundled plugin, off by default, adds a **Servers** item to the sidebar footer on bb Desktop and the mobile apps.
- **Desktop:** on Windows and Linux, Shift+Alt to switch keyboard layout no longer moves focus to the menu bar, and Ctrl+= zooms in. On macOS, **Open workspace in Terminal** and **Open workspace in iTerm2** connect to remote machines again.
- **Browser automation:** a tab a page opens, such as a sign-in confirmation, stays linked to its opener, the agent can drive it, and the session continues when it closes.
- **Mobile:** pinching no longer zooms the whole interface, and tapping a notification or deep link reuses the open page instead of loading a second copy of the app. Turning on notifications gives up after 20 seconds and says why instead of spinning when no push token arrives. On Android Chrome, dragging a selection handle no longer jumps the timeline.

### Experiments

New for early adopters:

- **Reach machines over several routes:** machines learn every route to the server (bb connect, Tailscale, the local network or your own address) and connect over the first one in your order that answers, moving to the next when it stops working. Settings → Machines lists the routes and which one each machine uses, and `bb server access` manages them. In one test, a machine moved to the local network 1.5 seconds after its relay went down.

The **thread context card** folds each section under its title, remembers which you opened, and no longer makes the transcript jump as the pane resizes.

### Now on for everyone

These early-adopter experiments now ship to everyone: **Skip notifications for the thread you're viewing**, the **Thread context card** (not on phones), **Background database checkpoints**, **Faster styles inside plugins**, **Lower agent CPU priority**, and **Keep machines connected through network drops**.

### Agents

- **Antigravity and fx:** Google Antigravity's `agy` CLI (1.5 and later) and Vercel Labs' `fx` are built-in agents, shown when installed. Both support model and reasoning selection, resume, steering and bb approvals. Antigravity also supports compaction, and fx has a fast tier.
- **Cursor is now Grok Build:** the Cursor agent is replaced by Grok Build (the `grok` CLI; `cursor-agent update --channel grok` converts an existing Cursor CLI). It lists every Grok Build model, including Grok, Claude, GPT, Gemini and Composer, shows questions in bb's question card, and reports usage and updates. In Accept edits, bb approves its edits inside the workspace. Grok Build can't fork threads, and existing Cursor threads show their provider as unavailable.
- **MCP sign-in and forms:** when an MCP server's login has expired, Codex and Claude Code threads show "MCP server "<name>" needs you to sign in again" with the command to run, instead of the server's tools disappearing. In Claude Code, MCP server forms such as Gmail's or Supabase's confirmations show in a card instead of being declined automatically.
- **Questions and approvals:** an agent is no longer told you declined a question or approval that bb stopped waiting on for another reason, and an approval card the agent withdraws, for example when a Claude Code hook answers it, closes instead of holding every later message in the queue.
- **Claude Code:** the context breakdown and context ring stay visible during a turn, a notice that blocks a turn shows as an error, and the plan badge shows Pro after a downgrade. On Windows, bb's skills load without Developer Mode. A forked session no longer runs the source thread's scheduled tasks again, and reading an image shows the image preview.
- **Codex:** installing or updating a plugin that adds skills no longer restarts Codex and stops its background commands. Forking no longer times out on replies with U+2028 or U+2029, switching to or from account pool routing keeps history, and plugin environment variables and `BB_THREAD_ID` reach `codex app-server` and its MCP servers and hooks.
- **ACP agents:** servers in the workspace's `.mcp.json` start for ACP agents. Calls to bb's own tools such as `check_ui` no longer ask for approval in Accept edits and Auto, compaction shows as a "Compacting context" row, and an agent that loses its session starts a new one on the next message. OpenCode's model list no longer drops plugin-backed models such as z.ai's GLM, and after a steer the reply starts a new message.
- **Account Pooler and usage:** when a provider is unreachable, Account Pooler backs off for that provider instead of retrying every account at once, a Codex account at its spending cap still serves what its plan includes, and Codex shows the pool's model list. The usage panel no longer shows old percentages for limits that have reset, and says when Anthropic or OpenAI is rate-limiting usage checks.
- When a child thread's turn fails, its parent gets the reason, for example a provider policy refusal, instead of just "failed."
- When a plugin reloads, updates or stops while an agent's tool call to it is waiting, the agent is told the call failed instead of waiting forever.
- Workflow `agent()` calls can use any model the model picker lists, and `bb provider models` lists the models under **More models**.
- A new bundled `provider-usage` skill lets agents answer questions about usage and limits.

### Bug fixes

- Fix command output showing raw terminal codes such as `?25l`, turning text red, and printing progress redraws as new lines.
- Fix uploads failing with HTTP 500 for attachment names over about 240 characters.
- Fix Windows file links written as `/C:/...` failing to open, preview or copy.
- Fix "Loading latest messages…" staying on a finished thread, and a message link to a reply newer than your cached thread showing "Message not found."
- Fix creating a child of a scheduled thread failing with a 500, and a held scheduled message sending right away when a plugin let it through.
- Fix **New thread in environment** starting in the project checkout when the environment had no threads in the sidebar.
- Fix the composer and thread list disappearing when the plugin pinned for them in Settings → Appearance is disabled or removed.
- Fix keyboard shortcuts not working while the text selection actions showed, and `1`–`9` picking a question choice behind an open menu.
- Fix plugin commands failing with `fetch failed` when the CLI reaches the server only through `HTTP(S)_PROXY`.
- Fix links in the Docs and Tasks editors doing nothing, and links into folders being removed when a note loads.
- Fix **Pin** and **Move to section** appearing on hidden threads, the Prompts… row in the message editor doing nothing, and header thread actions losing their icon.
- Fix thread rows growing taller with Organize → Rows → Metadata on or on hover, and parent titles truncating early.
- Fix an older child thread that just finished sorting below a newer sibling.
- Fix Provider usage showing a provider id instead of its name for plugin-contributed usage, and the outline showing "Agent" for a message from an archived thread.
- Fix Workflows cleanup failing with `FOREIGN KEY constraint failed`.
- Fix the built-in bb CLI skill showing as outdated on Windows.
- Fix the background commands banner overlapping its Stop button in narrow composers, and the update card flying to the corner when you click **Details**.
- **Desktop:** fix the browser pane covering dialogs such as Send later.
- **Mobile:** fix the compact sidebar drawer on a folded iPhone Duo leaving space on its right edge.

### Plugins

- **Callbacks get `sdk` and `navigate`:** commands, message and thread actions, panel and footer actions, and composer commands receive `{ sdk, navigate, panel }` for the surface that invoked them. `experimental_panel` is renamed `panel`; the old name still works.
- **Navigation:** `toThread(threadId, { split, messageSeq })` opens a thread at a message, `experimental_threadHref` builds a link, `experimental_toSettings({ section })` opens a settings page, and `toCompose` gains `split`, `experimental_replacePrompt` and an `initialPrompt` of insert parts.
- **New surfaces:** `app.slots.experimental_threadContextItem` for one piece of thread context in the banner and card, `experimental_threadRailOutline` and `experimental_threadRail`, `experimental_ThreadInfo` for the Info tab with bb's own rows as ordinary registrations, `experimental_lazy(load)` to load a surface from its own chunk, `experimental_useThread(threadId)`, `experimental_useActiveComposer()`, `experimental_useCommandShortcut`, and `experimental_showErrorToast`. Plugins can run bb's own Archive and Delete flows.
- **Message actions on the public slot:** `slots.messageAction` can choose the messages it shows on, and bb's own Copy, Edit, Copy link, Add to chat and Fork use it.
- **Environment providers, contract v2:** providers get `branchName()`, `setup(path)` and `locate()` as calls, can keep environments ready with `experimental_create({ hold: "plugin" })` and `ctx.adopt`, and can add project folders with `additionalPaths`. Version 1 providers keep working.
- **Plugin files and logs:** `bb.storage.experimental_directory()` returns a folder for a plugin's own files, deleted on uninstall and restored on rollback. Factory, handler, RPC, CLI and service failures appear in `bb plugin logs <id>` with their stack, and a crashed provider bridge shows in the plugin's status.
- **Publish without a pull request:** `bb plugin publish --check` runs the public marketplace's checks locally and prints the steps to publish from GitHub (`bb-plugin` topic) or npm, and the `publish-a-plugin` skill walks through it.
- **MCP forms:** `/provider-bridge` exports `experimental_normalizeMcpElicitation` and related helpers, and provider warnings can carry `mcpSignIn: { server }`.
- Command suggestions take `submitOnSelect`, mention searches get an abort `experimental_signal`, `threads.experimental_export` / `experimental_import` read and write a thread file, `experimental_backgroundTasks` stops one background command, and a `thread.delete_finalize` hook can hold the end of a delete.
- zod 4 schemas, including `zod/mini`, typecheck in `defineRpcContract`.
- bb refuses the plugin ids `npm`, `cache`, `runtime` and `snapshots`.
- **For plugin authors upgrading:** plugin RPC route failures carry codes such as `plugin_not_found` instead of `code: null`. A `background.schedule` run that came due while bb was down now runs once at the next check instead of being skipped. `ThreadChatProps.messageActions` is removed from the types (built plugins keep working, with a warning), `ExperimentalComposerEditorState` is only `{ layout }`, `limit` is required in the types of `threads.list` and `environments.list`, and `bb thread wait --poll-interval` and `pollIntervalMs` are removed. Built-in ACP agents lose the `primaryModels` option; custom agents keep `modelCli.primaryModels`. `experimental_THREAD_INFO_ROW_GROUPS.pullRequest` is now `2_pullRequest`.
- `@get-bb/plugin-sdk` goes from 0.6.157 to 0.6.216.

### Security

- **Each thread writes only its own storage:** agents could write to every thread's storage folder. Each session now gets only its own thread's folder.
- **Codex no longer forces secrets into commands:** bb copied every thread environment variable, including tokens such as `GH_TOKEN`, into Codex's `shell_environment_policy.set`, overriding a stricter policy of your own (`inherit = "core"` or `"none"`, or an `exclude`). Your policy now decides, and bb's own `BB_*` variables still reach commands.
- **bb-community plugins say they aren't reviewed:** installing a bb-community plugin shows its author and exact source and asks you to confirm, as third-party marketplaces do, and the install is bound to that commit or version.
- **bb can't be framed:** the bb app and getbb.app pages, including `/link` where you approve a bb sign-in, refuse to load inside another site's frame. Before, a bb connect share link could frame a signed-in bb and steer clicks into it.

### Thanks

Thank you to [@Kiryushin-Andrey](https://github.com/Kiryushin-Andrey), [@OXI-717](https://github.com/OXI-717), [@afn](https://github.com/afn), [@alexkli](https://github.com/alexkli), [@antonvnukov](https://github.com/antonvnukov), [@architawr](https://github.com/architawr), [@bottlebrushes](https://github.com/bottlebrushes), [@cebelerk](https://github.com/cebelerk), [@cleanunicorn](https://github.com/cleanunicorn), [@dillonzq](https://github.com/dillonzq), [@hemaaanth](https://github.com/hemaaanth), [@iamhenry](https://github.com/iamhenry), [@jshph](https://github.com/jshph), [@kongenpei](https://github.com/kongenpei), [@lanjak](https://github.com/lanjak), [@matthiasvongrundherr](https://github.com/matthiasvongrundherr), [@mistakeknot](https://github.com/mistakeknot), [@pascal-de-ladurantaye](https://github.com/pascal-de-ladurantaye), [@salemsayed](https://github.com/salemsayed), [@smsunarto](https://github.com/smsunarto), and [@vburojevic](https://github.com/vburojevic) for contributions to this release.

## 0.50.0

A speed and steadiness release. bb can now update itself once no thread is running, opens and reloads faster, long answers stream without slowing the app down, and the thread view, sidebar and composer redraw only what changed. Messages sent just as a turn ends are no longer lost or answered one message late, and a server restart or a dropped machine connection no longer fails a running turn. Deleting threads, forking long threads, and pruning no longer stall the server.

### Reliability

- **Messages sent at the end of a turn arrive:** a steer or new message sent just as a turn finishes is no longer dropped or rejected as a competing turn. bb holds the turn until the message reaches the agent, keeps the newer turn when a steer misses its target, and retries Codex steers that arrive after their turn ended. In Claude Code, the turn stays open until every message pushed into it has run, so replies no longer drift one message behind. A message sent to an idle thread just as the agent starts a turn on its own, for example when a background task finishes, joins that turn.
- **Turns survive restarts and dropped connections:** bb now records which messages, steers and stops are still on their way to the agent. A server restart or a dropped machine connection no longer marks a running turn failed while the agent answers it, loses the next message, leaves a stopped thread showing as working, or forgets a steer. A stop that arrives after a reconnect no longer interrupts a turn the agent started in the meantime.
- A queued message on an idle thread sends right away instead of waiting up to 10 seconds, and a steered send with Enter set to queue shows once instead of twice. A queued message a plugin is holding, such as a saved draft, no longer holds up the messages behind it.
- A long turn that has just finished is no longer stopped as "a turn that never started."
- Editing a sent message no longer warns "The message being edited is no longer available" after the edit succeeds.
- **Automations and Workflows wait for provider retry:** when provider retry is already retrying a failed turn, an automation no longer also re-runs it in a new thread, and a workflow no longer replaces its worker. The automation records a skipped run that says which retry is in hand.
- **No more server stalls from large jobs:** deleting threads, including storage retention's delete-after policy and project deletion, now runs in small background batches. Before, it blocked the server for 250 ms to 1.5 s per thread. Forking a long thread copies its history without blocking (one fork used to take 5 seconds). `bb thread show`, `bb thread commands` and `bb thread options` no longer build a timeline page on every call. On one self-hosted server, polling these on an active thread stalled the server and disconnected every device. Startup no longer spends up to 6 seconds checking interrupted commands, and several database queries that slowed down as threads got longer now use indexes.
- Event pruning no longer makes open apps reload a thread's timeline, and one failing thread no longer holds up background cleanup for every other thread.
- Scrolling back through a long thread no longer shows rows out of order or fails to load when an earlier steer was rejected.
- **Updates survive a dropped connection:** provider CLI updates, skill installs and old server copy deletions run as server jobs. A bb connect blip, a reload or a backgrounded phone no longer reports a finished update as "Connection lost during update," and the Updates row keeps tracking the job.
- **Environments:** two threads created at once on the same checkout wait for each other instead of failing with "Cannot checkout branch while another thread is using this workspace." A deleted environment no longer gets stuck after you unarchive its thread, cleanup keeps going while one machine is slow to remove a worktree, and bb checks a worktree for its own refs and unfinished git operations before removing it. A new branch in a project checkout starts from `origin/main` when your local `main` is behind it, as worktrees already did.
- Deleting thread storage no longer floods the machine with `lsof` processes after a reconnect or project deletion.
- The machine daemon starts after a Mac boots with its clock behind, which can happen after the battery runs flat.
- `bb-app start` recovers when the server rejects the machine's saved key, instead of exiting and restarting in a loop.
- The daemon's server connection and bb connect tunnel now go through `HTTP(S)_PROXY`.
- `bb` commands inside script automations reach the server the automation runs on instead of whatever is listening on port 38886.
- In-app updates of source checkouts build with the newly installed turbo.
- **Desktop:** fix a main-process crash when showing a browser tab that never finished loading. On first launch, bb opens once this computer has connected, so the setup guide's first checks no longer fail.

### Performance

- **Live timeline updates:** an open thread's changes now arrive over the live connection, instead of bb reloading the latest part of the timeline after each update.
- **Plugin styles stay in their plugin:** each plugin's stylesheet now only matches that plugin's own UI, which makes style updates cheaper when many plugins are installed.
- **Faster loading:** the page bb serves now includes the plugin list, so plugins start loading without a second request, and plugins the first screen doesn't need load after it paints. Boot JavaScript is 26 KB smaller. Reloading or closing a tab no longer unmounts every plugin first, which took up to 760 ms on a slow machine.
- **Long answers stream smoothly:** each update sends only the new text instead of the whole message so far (up to about 27 KB per update), and the finished part of the message no longer re-renders. Messages with a `<` in them, as in code, now also render only their new part.
- **A lighter thread view:** timeline updates no longer re-render the header, composer and every message (about 183 component renders per update before). Typing re-renders only the composer. Scrolling no longer forces layout as new rows appear, and older messages start loading three screen heights ahead, so a fast scroll up doesn't hit a blank "Loading older messages…" edge. Switching threads renders the new thread as part of the navigation.
- **A lighter sidebar:** a change to one thread, a rename, or a split layout change redraws only the rows it affects.
- **Faster pickers:** the model, project, machine, branch and permission pickers no longer restyle the whole page when they open, which took 290–530 ms with plugins installed. Opening and closing the right panel also does less work.
- **No more one-frame jumps on resize:** about 30 layouts that depend on a measured size now update in the same frame as the resize, including the thread context card when the right panel opens.
- **Cheaper timelines on the server:** phone and desktop views of a thread share one timeline build, live updates cost closer to the rows that changed, and expanding turn details or loading the outline no longer re-reads whole turns.
- **Fewer leftover branches:** removing a worktree now also deletes the `bb/*` branch bb created for it, unless that branch has work you would lose. One repository had 3,953 leftover branches, and git reads every branch on each status check and branch listing.
- Skills download in parallel when a session starts (64 skills: 65 seconds down to 11).
- Very long lines of agent output no longer stall the daemon (a 32 MB line took 1 second to read, now 20 ms).

### Usability

- **Update bb automatically:** turn on **Restart and update bb automatically** in Settings → Updates, or run `bb updates app auto on`, and bb checks for updates every hour and installs one once no thread is running, so an update never cuts off an agent's work. Messages you send while bb restarts wait in the queue and go out once it's back. **Skip this version** holds a version back until a newer one appears, and `bb updates app apply --when-idle` updates once when running threads finish. Automatic updates are off until you turn them on.
- **Resume interrupted threads after a restart:** a new setting in Settings → General. When an update, crash or restart cuts off a running thread or stops a background command it's waiting on, bb resumes the thread a few seconds after it comes back and tells the agent what was cut off. It's off by default; turn it on from the CLI with `bb settings general resumeThreadsAfterRestart true`. If you had turned on the experiment, it stays on.
- **Notifications clear once you've read the thread:** reading a thread on any device removes its notifications from your phones and open bb windows. Phones need an app version that supports it.
- **Thread details under the title:** check **Metadata** in the thread list's Organize → Rows menu, and plugins such as GitHub PR Status show details like a thread's pull request on a line under its title.
- **One update button:** the sidebar's separate bb, CLI and plugin update chips are now one button. Its card lists what's pending, with **Restart now** and **Update all**, and keeps failed updates listed so you can try again. On touch screens, the card opens in a drawer sized for phone text. Source checkouts list a pending bb update whenever the card is open.
- **Plugin releases outside the saved range:** Settings → Updates now offers plugin releases that the range saved at install excludes, such as a new 0.x minor version. Review and take one without removing and reinstalling the plugin. Update all doesn't apply these, and a failed update rolls back to the previous release and range.
- **`/handoff`** starts a handoff from the composer, and deleting the `Continue from` pill cancels it.
- **Storage cleanup:** remove worktrees created outside bb by how long they've gone unused, remove all development instances or archived-thread storage at once, and clean up leftover worktrees in one step. Interrupted teardowns are recovered every hour when nothing is running in them and they have no uncommitted changes, and each kept checkout says why it was kept. Cleanup status survives reloads and connection blips. From the CLI, use `bb storage cleanup --kind externalWorktrees --unused-for <days>` and `--kind worktrees --include-uncommitted`. Recovering interrupted cleanups now works on macOS.
- **Setup guide:** every new install gets the redesigned setup guide. Each agent appears as soon as it's checked, and the agent step keeps loading while slower checks finish. An agent that doesn't answer gets its own row with Retry. The repository scan waits for your answer to macOS's Desktop and Documents access prompts, and bb connect's Set up button waits until its status has loaded.
- Clicking a changed file that's outside the workspace, or that has no diff to show, opens the file instead of an unrelated diff.
- The Diff tab compares against `origin/main` when your local `main` is behind it, so commits already on the remote no longer show as branch changes.
- Messages sent by plugins, such as scheduled wake-ups, no longer mark the thread as read.
- `bb thread show` puts the archive state on its status line, for example `Status: idle (archived …)`, and `bb thread archive` says when a thread was already archived.
- Opening a thread in one window or browser no longer re-expands sidebar groups you collapsed in another.
- Sidebar threads show their provider's icon when that provider is only installed on another machine.
- The sidebar usage panel sizes to the window instead of cutting off the last account, and usage rows show the right provider icons.
- A voice recording with no speech ends quietly instead of showing "Voice input failed."
- Slash command names stay visible when a command has a long argument hint.
- Plugin settings pages use the same width and cards as bb's own settings.
- **Mobile:** sidebar and right panel swipes no longer get stuck partway, and on Android a long-press menu no longer opens after you stop a scroll. On a phone, the right panel opens straight into its final loading layout, and the sidebar button no longer floats over it while you swipe it open. The Android app uses the system's overlay scrollbars, so content no longer shifts sideways when it starts scrolling.

### Experiments

New for early adopters:

- **Keep machines connected through network drops:** when a machine loses its connection to the server for under 30 seconds, it picks up where it left off instead of reconnecting from scratch, so its terminals and running requests carry on.
- **Faster styles inside plugins:** each plugin's styles are keyed so the browser can skip them inside other plugins' UI, such as the sidebar and composer. Applies after a reload.
- **Lower agent CPU priority:** agents, setup scripts and the builds and tests they run get a lower CPU priority, and on macOS the bb server and daemon get app-level scheduling, so bb stays responsive when agents keep the CPU busy. Terminals keep normal priority. Takes effect after bb restarts.
- **Background database checkpoints:** bb copies recent writes into its database files on a background thread, so heavy writing doesn't pause the server.

**Thread context card** is now on for early adopters.

### Agents

- **Claude Code:** bb's background metadata checks no longer connect to your MCP servers, which used to see a dropped connection every turn. A Claude Code startup failure, for example after waking from sleep, no longer breaks later turns with "No conversation found with session ID." A hook that answers `ask` without a reason no longer breaks the session with "content cannot be empty." A skill picked mid-sentence keeps its word in the sentence. With Account Pooler, the model picker lists the pooled accounts' Claude models, including new ones.
- **Codex:** Stop works when a turn hasn't started 5 seconds after Codex accepted it. Codex 0.145 and later no longer warn that `[features].multi_agent` is deprecated.
- **Pi:** after pi exits, the next message continues the conversation instead of failing with "No active Pi session." If pi's session file is missing or corrupt, bb starts a fresh session and says the earlier context was lost. A prompt handled by a pi extension command finishes right away instead of leaving the thread working for 2 minutes.
- **ACP agents:** bb no longer switches your agent through every model to read their reasoning levels, so agents that save the selected model as your default stay on yours. Forking a thread whose session is still running works, including with Kimi Code. On Linux, bb's tools stay available to agents with large tool lists. Kimi Code titles no longer start with `<system_instructions>`, running commands show their updated input, and messages and commands that are still running are finished properly when a turn fails or compacts. An agent that exits while bb restores its session no longer breaks every later message. On Windows, a missing agent command is reported as missing. Bob, Kimi Code, Kiro, Muse Code and OpenCode 2 get their own icons.
- Provider warnings now appear where they happened in the turn, not after its final answer.
- Subagent details expand and load in delegated tool calls. A subagent's warnings and errors stay inside its delegation instead of showing as extra "Worked for" rows or out-of-order errors.
- A child thread's question asked through a form, as `AskUserQuestion` does on Codex, Pi and ACP agents, now notifies its parent.
- A Personal thread that moved into a folder can start Personal child threads.

### Bug fixes

- Fix model submenus closing as soon as you open them from the keyboard or with a click, and → in a submenu changing the reasoning level.
- Fix the archive confirmation leaving out the stop-work warning when a running child thread would be archived with its parent.
- Fix **Move to section** on a pinned thread briefly putting it back in Pinned when the move failed.
- Fix file search skipping lowercase names when the query has non-English capital letters.
- Fix the Settings → Updates row crashing against an older server.
- Fix a plugin update being unreviewable after an earlier failed activation, and plugins that track a branch reporting updates for changes elsewhere in their repository.
- Fix a dismissed plugin warning coming back after a reload or restart, and error toasts showing raw HTTP errors.
- Fix a saved plugin setting briefly showing its old value.
- Fix the conversation outline showing messages from before a rewind or edit after the server restarts.
- Fix `bb thread send` hiding the original error when its recovery lookup failed.
- Fix the desktop find bar's clipped shadow.
- **Browser automation:** fix large outputs losing their result or closing the session, runs longer than 30 seconds failing, and sessions closing when saving activity fails.

### Plugins

- **New surfaces:** `app.slots.experimental_threadHeaderRow` and `experimental_threadHeaderTitle` for content under and in a thread's header, `headerTitle` and `hideFromNavigation` on nav panels, `threads.experimental_headState` for a thread's to-dos, commands, options and context usage without a timeline read, and `hosts.experimental_startProviderCliInstall` and `experimental_providerCliInstallJobs` for provider CLI installs.
- `experimental_useRpcQuery` and `experimental_useRpcKeyedQuery` return the same result and `refetch` across renders until the data changes.
- `bb.sdk.environments.pullRequest`, `markPullRequestReady`, `markPullRequestDraft` and `mergePullRequest`, removed in 0.47.0, work again through the GitHub PR Status plugin, with a build warning that names the replacement. Plugins such as genui and linear that still call them work again.
- The timeline's `summaryOnly` option is removed. Use `threads.experimental_headState` instead.
- A plugin's queued message keeps its owner when another plugin's dispatch hook runs first, and finished plugin calls no longer leak memory.
- The published `bb-app` and `@get-bb/plugin-sdk` packages now declare their MIT license.

### Security

- **OpenCode 2 asks before running commands again:** in Accept edits, OpenCode 2 ran shell commands without asking, because it no longer reads the permission settings bb passed it. bb now sets the rules on each session, and the session fails to start rather than run unguarded if they can't be set.
- **"Allow for session" stays in the session:** with Cursor, approving a command for the session saved it to Cursor's global allowlist, so every later thread ran it without asking. bb now keeps the approval for that thread's session only.

### Thanks

Thank you to [@MGrin](https://github.com/MGrin), [@MarcoFlare](https://github.com/MarcoFlare), [@MateoCerquetella](https://github.com/MateoCerquetella), [@dillonzq](https://github.com/dillonzq), [@dpolishuk](https://github.com/dpolishuk), [@galligan](https://github.com/galligan), [@hemaaanth](https://github.com/hemaaanth), [@kongenpei](https://github.com/kongenpei), [@lanjak](https://github.com/lanjak), [@pascal-de-ladurantaye](https://github.com/pascal-de-ladurantaye), [@salemsayed](https://github.com/salemsayed), and [@smsunarto](https://github.com/smsunarto) for contributions to this release.

## 0.49.0

A reliability release: threads get unstuck on their own, retries and automations ride out provider outages, reconnecting machines catch up on what they missed, and the server no longer stalls on database maintenance or long threads. bb also loads pages and creates threads faster. This release includes everything from 0.48.1, which shipped without notes.

### Reliability

- **Stuck turns end:** a turn the provider accepts but never starts now fails after 5 minutes instead of leaving the thread running. A steer or new message whose start times out keeps the thread running instead of failing a turn that's still going.
- **Retries don't pile up:** a thread that hits a subscription limit keeps one pending retry instead of one per message (one thread had 28 "Please continue." turns waiting). A retry is dropped or held once a newer message overtakes it, retries of a turn that never started no longer send their input twice, and Pi overloads and dropped connections now retry automatically.
- **Reconnects catch up:** when a machine reconnects, bb syncs open questions and background tasks with it and re-sends a Stop you pressed while it was away. Background commands are settled when their bridge, Claude Code or daemon stops, and after a restart bb waits for plugins to load before it handles interrupted turns.
- **Recurring automations survive provider outages:** a failed turn no longer pauses every automation that targets the thread, and three failures in a row no longer retire it. A thread that received a scheduled prompt can schedule its own follow-ups, `bb automation update --script-file` keeps the script's env vars and timeout, and script runs clean up the processes they leave behind.
- **No more server stalls:** bb no longer scans the whole database every hour, or runs a full VACUUM on its own, on databases created before May 29, 2026 or moved from one with `bb server move`. On a 3.9 GB database that scan blocked the server for 12.5 seconds after every start and again each hour. Sending into a long, active thread no longer blocks the server for seconds either.
- Two threads starting at once in the same environment no longer shut down each other's agent. With Composer Predictions installed, this rejected messages sent just after a Claude Code thread went idle.
- **Safer under memory pressure:** on Linux, the out-of-memory killer now stops agent processes before bb's server and daemon. Prompt history skips very large prompts, such as ones with inline images, that could exhaust the server's memory. Editing or forking a Claude Code thread works with transcripts over 512 MiB, and runs in a worker so a large fork can't crash other threads.
- **Account Pooler:** a pinned conversation retries its own account on transient errors before failing over, accounts past the switch threshold keep serving until the provider refuses them, and a rejected token refresh no longer marks an account as failed while its token still works. A Claude account no longer keeps an old 5-hour limit after Anthropic stops reporting it, which showed "resets in 1m" or kept the account exhausted, and API-key accounts no longer appear in Provider usage.
- **bb connect:** large uploads no longer overload the tunnel, bb waits for slow responses on a healthy tunnel, a sidebar refetch loop that slowed thread loads is fixed, and thread titles from bb cloud no longer time out at peak hours. Attachments over the 35 MB limit are refused before uploading, with a message that says why.
- **Desktop:** on Windows, opening bb during an update waits for the installer instead of showing "Could not start bb". Desktop uses the server port you saved, waits for a moved server to be ready, and agents it launches can use Computer Use that sends Apple Events on macOS.
- Machines installed with fnm keep working after a reboot, and daemon self-updates send your configured server headers.

### Performance

- **Faster page loads:** the app now loads a few files per page instead of about 150 small ones. Over HTTP/1.1, such as direct LAN or Tailscale access, cold loads take about half as long. Bundled plugins share one copy of zod instead of twelve, about 540 KB less per cold load. Provider CLI status, which used to finish last at 3–5 seconds, now comes from a cache that refreshes in the background.
- **New threads appear sooner:** creating a thread checks only the git checkout instead of listing every branch, about 400 ms down to 60 ms on a large repository.
- **Switching between busy threads:** the server caches timeline windows by size instead of row count, and a streaming thread no longer pushes the others out of the cache. Switching among 150 busy threads, every one now reopens from the cache, where about half used to be rebuilt from scratch.
- **Cheaper live updates:** each update to a running thread extends its latest timeline window instead of rebuilding it, which cuts server CPU and garbage collection.
- **Less git work:** branch pickers cache branch lists and fetch only `origin`, status checks no longer list every untracked file, pull request actions reuse the pull request bb already found, and storage scans skip bb's own worktrees. When a branch moves, bb lists a repository's branches once instead of once for every worktree, and only the worktrees that use that branch refresh. Creating or deleting a branch refreshes only branch lists.
- **Less disk use:** event history is pruned even while other threads are busy, finished terminals are deleted after 7 days, plugin databases created from now on give back their free space, and a plugin update's rollback copy is removed once the update succeeds.
- **Snappier UI:** clicking or renaming in the sidebar redraws only the affected rows, resizing the right panel runs at 60 fps instead of 30, Stop no longer waits 5 seconds when no turn is starting, the desktop app restores saved windows in parallel, and skills are only re-read when they change.

### Usability

- **Release notes in Settings → Updates:** click **Changelog** next to the bb or Desktop version to read a release's notes without leaving bb. Nightly builds show the newest release they include, and source checkouts list the commits an update would pull from `main`.
- **Desktop updates in one step:** the desktop app keeps checking for updates after one has downloaded, so you no longer have to update twice to reach the latest build.
- **`bb terminal run`** runs a command on any machine and returns its output and exit code in one call.
- **Send your own notifications:** `bb push-notifications send --title <title>` and the push notifications plugin's `notifications.send` RPC notify your web, desktop and phone clients, with or without a thread.
- **Badges:** the desktop Dock shows unread and waiting threads, and the phone app icon counts threads waiting for input. Clicking a notification brings the desktop window forward on every platform.
- **Better titles:** thread titles are written in the task's language, and **Regenerate title** in the thread menu, or `bb thread regenerate-title`, writes a new title from the conversation so far.
- **Message times** show in each message's action row when you use a mouse or trackpad.
- **Edit queued messages:** change a scheduled message's send time, model, reasoning level or permission mode from the queue, or with `bb thread queue update --send-at`, `--model` and related flags.
- **Question cards work from the keyboard:** Cmd/Ctrl+Enter submits, ←/→ move between questions, Cmd/Ctrl+. cancels, and Enter in a free-text answer sends, like the composer. You can remap these in Settings → Keyboard. Agents can now ask up to 10 questions and mark some as optional.
- Arrow keys, Home and End move through the branch pickers.
- **Quieter child-thread notices:** notices that arrive while the parent is busy merge into one, ownership changes to several children arrive as one notice, `/compact` turns don't notify, and a completion notice quotes the turn that finished instead of an earlier one.
- Set **Notify parent** from the thread menu, or for several selected threads at once.
- Hide project groups with no threads: turn off **Empty projects** in the sidebar's Filter menu.
- **Change folder** in a project's Checkouts settings works for every online machine.
- Claude Code command rows show the command's description and its real exit code.
- On desktop, right-click an image to **Copy Image** or **Save Image As…**, and the embedded browser has the same context menu as the window.
- Expanded inline-vis pages keep bb's theme, and inline-vis pages load in the iOS app.
- In thread rows, the unread dot shows over the background agent and command icons.
- Open in external browser stays visible in narrow file previews, and links in Markdown file previews work, including `#heading` links.
- Inline code that looks like a file name becomes a link only when the file exists.
- The model picker shows new models from a provider within a minute instead of ten, and Codex models appear as soon as a Codex session sees them.
- Source checkouts show the sidebar update badge once they are 30 commits or six hours behind `main`, and count incoming commits from the commit that's running.
- Some new installs see a redesigned setup guide while we compare it with the current one.

### Now on for everyone

These early-adopter experiments now ship to everyone: **Select multiple sidebar threads**, **App links**, **Compressed live updates**, and **NEW divider before final assistant message**.

### New experiments

Turn on **Become an early adopter** in Settings → Experiments to get the first four, or turn each one on by itself.

- **Update when idle:** update once running threads finish, from Settings → Updates or `bb updates app apply --when-idle`. Turn on **Restart and update bb automatically** to check every hour and restart into a new version after no thread has run for 15 minutes. New messages wait while bb restarts, **Skip this version** holds a version back until a newer one appears, and `bb updates app cancel` and `bb updates app auto` do the same from the CLI.
- **Plugin updates:** Settings → Updates lists plugins with updates, with **Update** and **Update all**, and the sidebar updates badge counts them.
- **Skip notifications for the thread you're viewing:** no system notification for a thread that's open in a focused bb window.
- **Thread row metadata:** add Metadata to the sidebar's Organize → Rows menu, so plugins such as GitHub PR Status can show details under a thread's title. GitHub PR Status's badge shows a red cross whenever the pull request needs action, including requested changes, a base it's behind, or rules blocking it.

Off by default, even for early adopters:

- **Resume interrupted threads after a restart:** when an update, crash or restart cuts off a running thread or stops a background command it's waiting on, bb resumes the thread and tells the agent what was cut off.
- **Clear notifications once a thread is read:** reading a thread on any device removes its notifications from your phones and open bb windows. Phones need an app version that supports it.
- **Thread context card:** show a thread's changes, pull request and related threads in a card at the upper right of the thread instead of above the composer.
- **Faster plugin styles:** each plugin's stylesheet only matches that plugin's own UI, which makes style updates cheaper.

### Agents

- **Codex:** uses the project's `CODEX_HOME`, picks up changed environment variables such as rotated secrets on the next turn, ends turns that fail with error codes bb doesn't know instead of leaving them running, and pauses a Goal when you stop its turn. `/goal pause`, `/goal resume` and `/goal clear` are handled by bb. The Goal card is now part of the Codex plugin, and threads with a goal show the usual working indicator in the sidebar.
- **Claude Code:** bb asks Claude Code for the signed-in account and its usage instead of reading Claude's login files, so it reports the right account when `CLAUDE_CONFIG_DIR` points to another profile, and a working login no longer shows as expired. With `CLAUDE_CONFIG_DIR` set, the skill list no longer offers skills from `~/.claude/skills`. A skill picked mid-sentence moves to the front of the prompt so Claude loads it, turning off subagents removes their tools, and the Max 20x plan shows as Ultra.
- **Pi:** installs from Pi's own installer update with `pi update` and work behind any launcher, including on Windows. Images Pi can't read become notes for the agent, and a message that fails mid-stream stays visible when Pi retries.
- **ACP agents:** models whose reasoning levels weren't scanned no longer get a made-up Medium level, and bb asks the agent for their levels when you select one. Kimi Code's tool progress no longer shows as command output, OpenCode project commands appear, and model setup errors are shown as the agent reported them.
- Workflows no longer fail when a worker inherits a reasoning level its model doesn't list.
- `--plan` is refused for providers without plan mode, and threads can't be created with a provider that isn't registered.

### Bug fixes

- Fix script automations that call `bb` starting `bb` again without end (also fixed in 0.48.1).
- Fix pull request status counting cancelled duplicate check runs as failures, the PR badge disappearing after a restart, a thread staying linked to a merged PR after it opened a new one from the same branch, and PRs that GitHub reports as mergeable with hooks showing "Blocked by hooks" instead of offering Merge.
- Fix images dragged onto the composer on iOS uploading empty.
- Fix browsing another provider in the model picker starting a handoff.
- Fix text typed after a mention pill joining onto it, and multi-word @ mentions with no matches keeping the menu open.
- Fix a voice recording being lost when you leave the thread while recording.
- Fix created and deleted file diffs leaving out lines that start with `-` or a space.
- Fix dollar amounts rendering as math, emoji being cut in half at the output limit, and copying inline code, links or bold text including Markdown syntax.
- Fix the timeline jumping when the changes bar appears above the composer, trackpad scrolls over inline previews snapping back to the bottom, and the Diff tab's scrollbar jumping between files.
- Fix a new terminal tab jumping back to Info, sidebar rows reloading after you leave Settings, another window's echo undoing your newer sidebar toggles, and a quick sidebar drag leaving a row faded.
- A thread that isn't in a split no longer shows a Close button that only went to New Thread.
- Fix Side chat replies inside a running turn quoting an older point in the thread. Side chat now refuses those replies.
- Fix the setup guide flashing back open after **Start using bb**, and the model picker changing while the desktop app quits.
- Fix opening files on Windows network paths (`\\server\share`).
- Fix Docs changing tables and tight task lists when you edit them, and YAML colors and comment opacity in the code editor.
- Fix self-reloading pages in the desktop browser taking focus from the composer, and the window's main card losing its rounded right corners.
- Fix the Tasks list staying on placeholder rows after switching between All, Active and a project.
- Fix the error shown when deleting an environment whose archived thread is still running.
- On mobile, fix the iOS keyboard covering the composer on unfolded phones and iPad, a long draft pushing the composer under the header while the iPhone keyboard is open, extra bottom padding on Settings pages, Android's selection toolbar covering bb's selection menu, iOS Pinyin input in the terminal, stuck sidebar drags, and the right-panel toggle moving when the drawer opens.

### Plugins

- **New surfaces:** `app.slots.experimental_messageMetadata` for details beside messages (bb's message times use it), `experimental_usePanelTabs` with `selectTab` and `closeTab` on the panel controller for every side panel tab, `experimental_useServers` for the desktop and mobile server list, `experimental_resolveThreadStatus`, host path helpers such as `experimental_joinHostPath`, the `experimental_thread.read` event, `bb.sdk.threads.experimental_regenerateTitle`, `experimental_signal` for RPC cancellation, `experimental_useThreadExtensionState` for a provider plugin's own thread state, `experimental_CollapsibleStackCard` for cards above the composer (bb's Plan card uses it), app update scheduling on `bb.sdk.system`, and New project in `experimental_NewThreadComposer`.
- Plugin instructions added with `bb.agents.configure()` or `bb.agents.contributeInstructions` can be up to 32,768 characters, up from 4,096.
- Plugins installed from a path keep working when bb deletes the thread storage or worktree they were built in.
- A plugin keeps its old UI until its new stylesheet loads, one plugin's failed update check no longer hides results for the others, and community plugins built from source reuse their cached build instead of rebuilding at every launch.
- The GitHub plugin renders pull request and issue bodies with bb's Markdown.
- **For plugin authors upgrading:** `invalidates` on RPC contracts is retired; call `bb.rpc.experimental_invalidate` where the data changes. Diff Viewed marks move from `bb.sdk.environments` to the Git plugin's RPCs, and the composer renderer's `view` and `key` are replaced by `useComposer().scope` and `.key`. The sidebar's `goal` thread indicator and the `goals` activity count are removed. Built plugins keep working, and the plugin build warns with the replacement.

### Security

- Updated dependencies to patch published security advisories, including Better Auth 1.7.17, TanStack Start, hono, drizzle-orm, undici and handlebars.

### Thanks

Thank you to [@Andrew-Girgis](https://github.com/Andrew-Girgis), [@Danielalnajjar](https://github.com/Danielalnajjar), [@JackALaing](https://github.com/JackALaing), [@MGrin](https://github.com/MGrin), [@MarcoFlare](https://github.com/MarcoFlare), [@OXI-717](https://github.com/OXI-717), [@SergeyZh](https://github.com/SergeyZh), [@Willhong](https://github.com/Willhong), [@aMoonshine](https://github.com/aMoonshine), [@ahmedhesham6](https://github.com/ahmedhesham6), [@alexandre-vl](https://github.com/alexandre-vl), [@biesnecker](https://github.com/biesnecker), [@dillonzq](https://github.com/dillonzq), [@dpolishuk](https://github.com/dpolishuk), [@hellno](https://github.com/hellno), [@lanjak](https://github.com/lanjak), [@neoromantic](https://github.com/neoromantic), [@nwlodychak](https://github.com/nwlodychak), [@ratulsarna](https://github.com/ratulsarna), [@renescheepers](https://github.com/renescheepers), [@salemsayed](https://github.com/salemsayed), [@scowalt](https://github.com/scowalt), [@smsunarto](https://github.com/smsunarto), and [@yteruel31](https://github.com/yteruel31) for contributions to this release.

## 0.48.0

A quality and performance release: bb loads faster, sends far less over the wire, uses less CPU and memory on your machines, and fixes a long list of rough edges.

### Reliability

- **The timeline stays at the bottom:** collapsing a tool call, resizing, restoring a thread, or an idle scroll no longer leaves you just above the latest message with the jump-to-bottom button showing.
- **Message queue edge cases:** messages queued after you press Stop are sent instead of held, a queued message can no longer jump ahead of one that's still sending, and messages and child-thread notices that arrive while a thread compacts wait instead of failing.
- **No more stale state:** sidebar spinners stop when a thread stops, pull request status updates in every open view (including draft PRs and reloaded thread pages), collapsed sidebar groups stay collapsed when background threads become unread, and switching threads keeps cached plugin data.
- **bb finds your tools:** tools installed with mise, asdf, Volta or Homebrew are found when bb runs as a service or from the Dock, plugins can run `bb`, and bb's own processes use your shell's proxy settings and the system's certificates.
- **Safer files and updates:** file saves on machines are atomic, so a crash or full disk can't leave a half-written file, and updates and plugin downloads are checksum-verified.
- **Connections recover:** machine tunnels give up on a stalled handshake, such as after the computer sleeps mid-connect, and reconnect. bb connect next shows a bb page instead of frp's error page.
- **Git:** diffs work when the default branch exists only on the remote, and `bb thread spawn --base-branch <name>` starts from `origin/<name>` when your local branch is behind, falling back to the last fetched copy when the fetch fails.
- **Agents:** Pi completes each assistant message on time, Claude Code threads fork when `CLAUDE_CONFIG_DIR` is set as a project variable, ACP agents keep file-write approvals on the tool call's row and accept messages sent while a permission change restarts them, skills are listed once even when several folders provide them, symlinked skill folders work, and large skills no longer stop threads from starting.

### Performance

- **The composer is ready sooner:** threads fetch the composer's data and runtime alongside the page instead of after it, and code only some plugins use no longer delays the composer and sidebar. After a reload, the open panel tab's plugin loads first.
- **Commands without the wait:** slash command and skill lists come from a cache instead of waiting on the machine for each new thread.
- **Much smaller live updates:** a running thread sends only what changed, about 1–2 KB instead of 11–42 KB per update, and opening a thread no longer resends the whole timeline, which was often 400–500 KB. Early adopters also get compressed live updates, about 4x smaller.
- **Less CPU on busy Macs:** bb watches only the threads you're viewing instead of every thread's files, so macOS file watching stays quiet on machines running many agents.
- **Less memory and bandwidth:** editing a skill resends only the files that changed instead of the whole folder, a 34 MiB attachment peaks at under 2 MiB of memory instead of 65 MiB, and updates and plugin downloads stream to disk.
- **Snappier UI:** opening or closing a plugin page no longer restyles the whole app, and the Open menu answers instantly instead of rescanning your apps each time.

### Usability

- **Claude Code's Full Access approves everything again**, as it did before 0.47.0. Turn on the new **Approvals in Full Access** setting to keep being asked about `permissions.ask` rules, hooks that answer "ask", and Claude Code's own safety checks.
- Search the terminal's scrollback with Cmd+F on macOS or Ctrl+Shift+F elsewhere, and Cmd/Ctrl+click file paths such as `src/main.ts:12:3` to open them. Web links in the terminal now also open with Cmd/Ctrl+click instead of a plain click, so a stray click no longer opens them.
- Zoom and pan images in the lightbox, and the right sidebar remembers its width for each thread and plugin page.
- On desktop, right-click a link to **Open in Browser**.
- Mark read and Pin can be bound to keyboard shortcuts.
- **The Commit button is hidden by default.** Turn on **Show Commit button** in the Git plugin's settings, or run `bb plugin config bb--git set showCommitButton true`. The old "Show Git changes and Commit button" setting is now **Show Git changes above the composer** (Git) and **Show pull request above the composer** (GitHub PR Status), and your saved choice carries over to both.
- Side chat and plugin thread chats match the main thread view: interactions, editing and forking messages, context usage, and the cards above the composer.

### New experiments

These are on for early adopters. Turn on **Become an early adopter** in Settings → Experiments to get them, or turn each one on by itself.

- **Select multiple sidebar threads:** Shift-click or Cmd/Ctrl+Shift-click threads to archive, delete, or set notifications for all of them, or drag them together into a section, under a thread, into Pinned, or into the composer as mentions.
- **App links:** links such as `linear://` and `slack://` open in their apps, after asking first.
- **Compressed live updates:** live updates are about 4x smaller.
- **NEW divider before final assistant message:** a thread that finished while you were away opens at its answer instead of its first tool call.

### Other improvements

- Docs shows changes from other windows, agents and `bb docs write` as they happen, and editing a note's heading no longer renames its file.
- Codex receives the skills you pick as skills, ACP agents receive extra writable folders, omp and opencode models show which service runs them, and Codex's Ultrafast tier has its own icon.
- Storage & retention (Experimental) finds and removes worktrees created outside bb, also with `bb storage-retention remove-external-worktrees`, and removes worktrees in the background.

### Bug fixes

- Fix the desktop "Show right panel" button sometimes not responding.
- Fix copying a file-path link, which now gives a plain path, and inline code, which now stays inline code.
- Fix the voice waveform staying still with reduced motion on.
- Fix failed plugin actions showing two error toasts.
- Fix the composer resetting when the window resizes across the compact breakpoint.
- Fix find in page snapping back while a scrolled-up thread is streaming, and the timeline's scroll height being wrong after its hidden pane is shown again.
- On mobile, fix long-pressing a sidebar thread opening more than its menu, double taps starting a rename, closing a header menu moving the timeline, and sidebar and Thread Info icon alignment and safe-area padding.

### Plugins

- **Git and pull requests as plugins:** the Diff tab, the Info tab's git rows, the changed-files and pull request segments above the composer, and the Commit button now come from the bundled Git and GitHub PR Status plugins, so plugins can replace them.
- **New surfaces:** `app.slots.experimental_threadRowMetadata` for sidebar row metadata, thread actions with `placement: "header"`, `@get-bb/plugin-sdk/process` for launching host processes the way bb does, `experimental_useCanOpenFileExternally`, file previews at a git revision, Add to chat on `experimental_Diff` and `experimental_SourceCode` inside threads, and retryable host RPCs.
- **For plugin authors upgrading:** one panel controller (`experimental_useAppPanel()` and `ctx.experimental_panel`) replaces `ctx.openPanel`, `openThreadPanel`, `experimental_openTab` and `openFixedTab`, and header thread actions replace `app.slots.experimental_threadHeaderAction`. The old members keep working, and the plugin build warns with the replacement.
- Shared diff and syntax-highlighting code loads only for plugins that use it.

### Thanks

Thank you to [@JackALaing](https://github.com/JackALaing), [@artwist-polyakov](https://github.com/artwist-polyakov), [@dillonzq](https://github.com/dillonzq), [@dpolishuk](https://github.com/dpolishuk), [@hellno](https://github.com/hellno), [@smsunarto](https://github.com/smsunarto), and [@steveafrost](https://github.com/steveafrost) for contributions to this release.

## 0.47.0

Customizable sidebar navigation, new and improved ACP support, file-by-file diff review, and more of bb you can replace with plugins.

### Highlights

- **Customizable sidebar navigation:** switch between the left rail, a top list, or a navigation plugin in Settings → Appearance → Navigation. Navigation items can show badges.
- **New and improved ACP support:** the rebuilt adapter from 0.46.1 replaces the old one, bringing agent options, live slash commands, agent questions and the ACP registry (`bb acp add`) to every ACP agent.
- **Diff review:** mark files Viewed so they stay collapsed until they change, ignore whitespace, and filter by name, extension, or deleted and viewed files.
- **More customization surfaces:** bb's composer and GitHub pull request status are now bundled plugins you can replace or fork, and plugins can add tabs, Info rows and segments above the composer.

### Agents and threads

- Choose whether a child thread notifies its parent of every outcome, only when stuck, or never.
- Child threads use their parent's provider and model when none is specified, and threads continue automatically after moving to a new directory.
- Edit messages while background work is running.
- Deleting a thread now also deletes the threads nested beneath it in the sidebar, including archived ones.
- Turns that fail on provider server or connection errors retry automatically.
- Claude Code gains an Artifacts setting and live slash commands.
- Codex supports MCP elicitation, fixing Computer Use permissions.

### App

- The timeline's reading position no longer jumps, and unread threads open at the NEW divider.
- On macOS, page and thread headers move into the title bar for 48px more content height, and desktop remembers window size, position and zoom.
- The in-app browser opens URLs in a new tab with Cmd/Alt+Enter, adds Copy Image and microphone access, and releases memory from idle tabs.
- The terminal copies on select and has paste controls.
- 12% less startup JavaScript and fewer git processes.

### Experiments

- **Early adopter:** turn on **Become an early adopter** in Settings → Experiments to get new experiments as soon as they're ready for wider testing. This release adds two: pushed timeline updates, and an offer to compact before resuming a thread whose prompt cache has expired.

### Fixes and improvements

- Approvals show each chained command on its own line.
- New settings control how long idle provider sessions stay open and turn off shell command summaries.
- Automations show why a run failed, and the Info tab lists automations that target the thread.
- `bb pull-request show|ready|draft|merge` inspects and acts on an environment's pull request.
- Claude Code shows foreground commands and subagents as foreground work.
- OpenCode enforces bb's permission modes over ACP, and Fast is hidden for models that can't use it.
- Copying from the timeline keeps Markdown and raw TeX, and single-dollar inline math renders.
- Failed voice recordings stay in the composer so you can retry.
- Up-arrow history works with attachments, and uploads survive composer remounts.
- Previewable files can be downloaded.
- Desktop logs persist, and Local Logs is available on every desktop.
- F11 toggles fullscreen on Windows, and Nightly and Dev have new icons.
- Clicking the browser address bar selects the whole URL, favicons stay sharp, browser tabs support bb Connect sign-in, and automation sessions last up to eight hours.
- On mobile, swipe left to open the right panel.
- Failed environment teardown backs off and stops at "Needs recovery" instead of retrying forever. `bb environment cleanup <id> --recover` retries after an interrupted setup.
- The plugins that draw the page load first, environment status is faster, git and gh processes are capped, service logs are size-limited, and the hourly database vacuum yields to requests.
- Fix dead click areas across highlighted rows and cards.
- Fix quick-action order on parent threads, sidebar modifier-click and Cmd/Ctrl-click navigation, and sidebar rows jumping when the thread list starts to scroll.
- Fix threads stuck active after cancelling a plan, and threads without an environment starting on a machine that lacks the project.
- Fix new branches in project checkouts that lack the base branch locally.
- Fix Claude Code `permissions.ask` rules in full access, and Claude conversations blocked by context reporting.
- Fix provider updates and inline visualizations on Windows, OpenCode Go usage credentials, GitHub Enterprise Managed User logins, and removing stranded machines.
- Notification previews skip directives, tables and raw JSON.

### Plugins

- **Navigation plugins work again:** the sidebar navigation API removed in 0.46.0 is back, so plugins built for it load again. Plugins can now also replace bb's composer, add tabs to threads and navigation pages, and add rows to the Info tab and segments above the composer.
- **For plugin authors upgrading:** `experimental_tab` replaces `threadPanelAction` and `navPanel.fixedTabs`, which keep loading with a deprecation warning.

### Thanks

Thank you to [@Danielalnajjar](https://github.com/Danielalnajjar), [@MateoCerquetella](https://github.com/MateoCerquetella), [@MayankBansal12](https://github.com/MayankBansal12), [@ahmedhesham6](https://github.com/ahmedhesham6), [@alexandre-vl](https://github.com/alexandre-vl), [@dillonzq](https://github.com/dillonzq), [@djbclark](https://github.com/djbclark), [@hemaaanth](https://github.com/hemaaanth), [@idrevnii](https://github.com/idrevnii), [@kuntashov](https://github.com/kuntashov), [@lgladysz](https://github.com/lgladysz), [@nottzaid](https://github.com/nottzaid), [@pascal-de-ladurantaye](https://github.com/pascal-de-ladurantaye), [@patleeman](https://github.com/patleeman), [@phyjswang](https://github.com/phyjswang), [@salemsayed](https://github.com/salemsayed), [@seb-veto](https://github.com/seb-veto), [@smsunarto](https://github.com/smsunarto), [@stefanroex](https://github.com/stefanroex), [@toolittlecakes](https://github.com/toolittlecakes), [@vznh](https://github.com/vznh), and [@zom-2018](https://github.com/zom-2018) for contributions to this release.

## 0.46.1

Connect MCP clients to bb, install the bb CLI from Settings, search Settings, and answer child threads' questions without leaving the parent.

### Highlights

- **MCP server (Experimental):** the new MCP plugin lets MCP clients find and run bb commands over bb Connect, with OAuth sign-in through your bb account. Off by default; enable it in Settings → Plugins and manage access with `bb mcp clients` and `bb mcp revoke`.
- **Install the bb CLI:** Settings → General → Command line can add `bb` to your PATH, and remove it again, so you can use it outside bb. Also available as `bb settings cli-command install`.
- **Search Settings:** find pages, individual settings, and plugin settings from the Settings sidebar. Press **/** to focus the search.
- **Child threads at a glance:** one banner lists waiting and working child threads, and you can answer their questions right there. The Info panel also lists a thread's child threads.
- **New ACP adapter (Experimental):** an opt-in rebuilt adapter adds agent options in the model picker, live slash commands, agent questions, and the official ACP registry (`bb acp add <agent-id>`). Enable "ACP providers (new adapter)" in Settings → Plugins.

### Improvements

- **Agents:** turn Codex Daybreak on or off per thread from the model picker, pick OpenCode project agents from the mode menu, and keep the composer's service tier per provider. Pi finds nested and linked skills, and agents can transcribe audio attachments with `bb voice transcribe`.
- **Desktop:** name and edit saved servers, see each bb Connect server once in the Server menu, and update desktop-hosted servers from Settings → Updates or the CLI. Updates now shows the hosting server's version.
- **Sidebar and menus:** compact banners explain offline machines and plugin warnings, the thread menu is grouped by job, and clicking another thread while a menu is open goes straight to it.
- **Files, terminal, and Browser:** HTML files open in bb's rendered preview by default, Ctrl+Shift+C copies the terminal selection, and Docs keeps raw HTML when saving. Browser pages survive server switches and go quiet on inactive servers.
- **Mobile:** message queues start collapsed, and iOS downloads use the system download sheet.

### Fixes

- Fix scheduled follow-ups to pending threads, @ mentions of threads beyond the first 200, threads marked read too early, the reading position jumping while scrolling up, and toasts hidden beneath drawers.
- Fix Pi on Windows, Pi turns after recovery, ACP agent cleanup and model lists when discovery fails, and Account Pooler sessions switching accounts before Claude's one-hour prompt cache expires.
- Fix macOS update retries, a second server starting from duplicate launchers, path search on huge workspaces disconnecting the machine, and New thread overlapping the macOS window controls.

### Plugins

- The experimental `codeFenceRenderer` slot lets plugins render fenced code blocks by language; Inline Visualizations now uses it. Git marketplaces can keep `marketplace.json` in a subdirectory, plugins named with `[Experimental]` show a badge, and scoped plugin styles recalculate faster.

### Thanks

Thank you to [@ComicBit](https://github.com/ComicBit), [@MayankBansal12](https://github.com/MayankBansal12), [@alanagoyal](https://github.com/alanagoyal), [@ariofrio](https://github.com/ariofrio), [@dyc3](https://github.com/dyc3), and [@yteruel31](https://github.com/yteruel31) for contributions to this release.

## 0.46.0

A new navigation rail, better thread search, reusable prompts, and more control over notifications and storage.

### Highlights

- **Navigation rail:** Home, Plugins, Skills, Settings, and your chosen destinations now share one customizable rail, including inside the mobile sidebar.
- **Find threads faster:** instant title and project matches, matching messages beneath their thread titles, and filter and sort controls in thread search.
- **Prompt Library:** search previous prompts, preview them, star favorites, and insert them into your draft with **Ctrl+R**. Enable it in Settings → Plugins.
- **Per-thread notifications:** choose All activity, Needs input only, or Muted. Quieting a parent thread also limits notifications from its children.
- **Storage & retention (Experimental):** inspect storage across machines, reclaim thread and development files, and opt into automatic archiving or deletion. Disabled by default; automatic cleanup is off until configured.

![The navigation rail beside the new-thread composer](https://getbb.app/changelog/0.46.0/navigation-rail.jpg)

### Improvements

- **Getting started:** a setup guide helps install and sign into agents, find projects, enable plugins, and connect devices. Existing installs can reopen it from Settings.
- **Composer:** large text pastes become file attachments, attachments support undo and redo, and file pills open an in-app preview. Dictate custom question answers and keep partial answers while navigating.
- **Conversations:** copy links to individual messages, paste thread links as mention pills, group sidebar threads by read status, and open links in a split with Cmd/Ctrl-click. Plan and permission approvals open automatically, and queued messages wait while you edit them.
- **Files and panels:** an explicit Save button and clearer conflict recovery in File Editor, a redesigned Info panel with a storage folder tree, and remembered Markdown reading positions.
- **Desktop and mobile:** switch desktop servers and reload the window from the command palette, recover browser tabs after relaunch, and use mobile terminal keyboard controls. Android gains image copy and paste.
- **Performance:** less background database work, quicker page loading, deferred conversation details, and plugin installs and updates that run in the background.

### Fixes

- Fix timeline flicker, history loss, scroll shifts, sidebar drag-and-drop races, mobile picker transitions, and desktop repaint flashes.
- Fix provider permission and model changes on follow-ups and steers, ACP session recovery, exhausted account-pool retries, and pooled Claude prompt caching.
- Improve bb Connect request deadlines and reconnection, voice transcription retries, thread-title generation, and attachment handling so later files cannot overwrite earlier turns' attachments.

### Plugins

- Plugins can add thread-menu actions and customizable row buttons through the same registry as bb. The Plugin Guide is now available on getbb.app, and Agent Annotations has a public marketplace page.
- **For plugin authors upgrading:** the experimental sidebar navigation and header slots and their related hooks and types have been removed, along with the built-in Navigation plugin. Plugins using those APIs need updating for the navigation rail.

### Thanks

Thank you to [@MayankBansal12](https://github.com/MayankBansal12), [@Willhong](https://github.com/Willhong), [@andrewkchan](https://github.com/andrewkchan), [@aotd1](https://github.com/aotd1), [@ariofrio](https://github.com/ariofrio), [@iipanda](https://github.com/iipanda), [@its-rosetta](https://github.com/its-rosetta), [@regutierrez](https://github.com/regutierrez), [@salemsayed](https://github.com/salemsayed), [@stefanroex](https://github.com/stefanroex), [@timurkhakhalev](https://github.com/timurkhakhalev), [@vburojevic](https://github.com/vburojevic), [@vznh](https://github.com/vznh), and [@yteruel31](https://github.com/yteruel31) for contributions to this release.

## 0.45.0

Thread titles and voice transcription without a Codex login, faster conversations, and new platforms in alpha.

### Highlights

- **bb cloud AI:** automatic thread titles, commit messages, and voice transcription now work through your bb account, without needing to sign in to Codex.
- **More provider control:** enable or disable individual providers and choose service tiers, including **Codex Ultrafast mode** on supported models and accounts.
- **Faster conversations:** smoother streaming, quicker thread switching, and less background work.
- **Customize navigation:** choose thread-row actions and footer icons, with independent sidebar layouts per tab.
- **New platforms (Alpha):** Android app and Windows desktop.

### Improvements

- **Agents:** instant thread forks named after their source, native Codex questions when enabled, Claude’s 1M Opus context for pooled sessions, and configurable Claude sandboxing.
- **Composer:** remembered scheduled-send choices, 5/10-minute presets, and one-tap Send during dictation.
- **Mobile and desktop:** scroll to the top from the mobile header, clearer question forms, mobile downloads in Settings, and desktop browser file downloads.
- **Tasks:** keep task drafts when navigating and load task lists faster.
- **BB Connect:** more reliable remote access and reconnection.

### Fixes

- Fix Claude permission handling, Pi model discovery, OpenCode questions, mobile submit taps, timeline history, file links, and plugin popup focus.
- **Custom DNS access:** DNS rebinding protection now requires a matching `BB_APP_URL` for MagicDNS and reverse-proxy hostnames. Direct IP access and bb Connect continue to work.

### CLI and plugins

- Browse saved prompts with `bb prompt-history list`, enable or disable providers, and clean up unused environments with `bb environment cleanup`. These features are also available through the SDK.
- Plugin additions include composer popup slots, a unified composer API, and model-specific service tiers.

### Thanks

Thank you to [@Danielalnajjar](https://github.com/Danielalnajjar), [@MGrin](https://github.com/MGrin), [@MacHatter1](https://github.com/MacHatter1), [@alanagoyal](https://github.com/alanagoyal), [@amitav13](https://github.com/amitav13), [@andrewkchan](https://github.com/andrewkchan), [@ariofrio](https://github.com/ariofrio), [@dandaka](https://github.com/dandaka), [@hemaaanth](https://github.com/hemaaanth), [@jem-computer](https://github.com/jem-computer), [@luketraas](https://github.com/luketraas), [@maheen-ejaz](https://github.com/maheen-ejaz), [@matthiasvongrundherr](https://github.com/matthiasvongrundherr), [@mattwynne](https://github.com/mattwynne), [@ratulsarna](https://github.com/ratulsarna), [@salemsayed](https://github.com/salemsayed), [@stefanroex](https://github.com/stefanroex), [@vznh](https://github.com/vznh), and [@xmm](https://github.com/xmm) for contributions to this release.

## 0.44.0

Filter large diffs, recover archived threads more safely, and troubleshoot plugins with safe mode. These notes also cover 0.43.4, which shipped without notes.

### Highlights

- **Filter the diff panel** with globs like `*.md`, `docs/**`, or `!*.test.ts`.
- **Safer archiving.** Undo within 30 seconds keeps a running turn and its terminals alive, and cleaned-up workspaces can be restored.
- **Plugin safe mode** stops every plugin not included with bb in one step, then restores them when you turn it off.
- **Claude Code fast mode** now works on supported Opus models.

### Improvements

- **Composer:** a send menu to queue, steer, save a draft, or send later; an Install button when a provider CLI is missing; 35 MB attachments; and automatic retries for failed queued messages.
- **Sidebar:** show and unarchive archived threads, rename in place, and hide rows from their … menu. Installed thread-list and navigation plugins take over automatically.
- **Navigation:** keyboard shortcuts for moving between splits and panel tabs, starting threads in existing Git worktrees, and faster long conversations.
- **Desktop:** Cmd+F find, 50–300% zoom, clearer startup recovery, and cookie import from Dia.
- **Machines:** remove a machine while keeping its threads as read-only history, and turn a moved server’s old computer into a regular machine with `bb server install-machine-service`.
- **Plugins:** Docs improvements, a refreshed marketplace, 75% smaller bundled plugins, and forkable built-ins.
- **AI services:** choose which service writes thread titles, commit messages, and voice transcripts in Settings → AI services.
- **In-app updates (opt-in):** start bb with `npx bb-app start --in-app-updates` to update from Settings → Updates or `bb updates app`.

### Fixes

- Fixes for Pi, Claude Code, Codex, and ACP sessions, bb Connect tunnel resets, stuck workspaces and questions, voice input, and the mobile keyboard and sidebar.

### New plugin APIs

- Experimental `aiServices`, `sidebarHeader`, `useSidebarNavigation`, and `sendMenu`, plus `useSdk()`, `bb.onInstall`, and the `experimental_host.deleted` event.

### Thanks

Thank you to the contributors outside the core team: [@andrewkchan](https://github.com/andrewkchan), [@danielbachhuber](https://github.com/danielbachhuber), [@dillonzq](https://github.com/dillonzq), [@fgrehm](https://github.com/fgrehm), [@hemaaanth](https://github.com/hemaaanth), [@jshph](https://github.com/jshph), [@luketraas](https://github.com/luketraas), [@MacHatter1](https://github.com/MacHatter1), [@maheen-ejaz](https://github.com/maheen-ejaz), [@OXI-717](https://github.com/OXI-717), [@salemsayed](https://github.com/salemsayed), [@vyacheslav-startsev](https://github.com/vyacheslav-startsev), [@vznh](https://github.com/vznh), and [@Willhong](https://github.com/Willhong).

## 0.43.3

Save messages as drafts, annotate pages for your agent, and watch browser automation live in chat. This release also redesigns handoffs and improves everyday navigation, configuration across machines, and conversation performance.

### Working with agents

- **Save drafts.** The new Drafts plugin is bundled and enabled by default. Save a message from a new-thread or follow-up composer, then choose Send now when you’re ready.
- **Redesigned handoffs.** Hand off from the follow-up composer while preserving your draft and workspace. Choose another provider or a model from the same provider, with an explicit control to exit handoff.
- **Control finished turns.** Choose whether finished turns collapse for each provider in Settings → Providers. Claude Code now keeps finished turns expanded by default.
- Drag sidebar threads into the composer to mention them. Skill search supports fuzzy matching and explicit `$skill` mentions.
- Script automations support an explicit working directory. Open child threads directly from workflow previews.
- BB Guide now instructs agents to wait for a user request before creating or messaging other bb threads.

### Browser tools

- **Annotate pages for your agent.** Enable the new Agent Annotations plugin to select elements in bb’s desktop browser and add comments. Your agent receives element details and available React component information. Edit or delete numbered annotations before sending.
- **Watch browser automation live.** Headless Browser Automation sessions now show a live preview in chat, with an expandable view for following the agent’s work.
- Import browser cookies from Helium on macOS.

### Workspace and navigation

- **Search and commands.** Updated palette UI with separate modes and grouped active and archived results. Open thread-search results in a split pane. Tasks search accepts terms in any order.
- **Sidebar and panels.** Group worktree threads in any sidebar organization mode, retain collapsed sections, and drag overflow rows into splits. Close other panel tabs or tabs to the right; your chosen diff display mode survives resizing.
- **Plugin browsing.** Improvements include category pages, compact mobile shelves, easier access to Plugin Guide, and preserved detail-tab selection.
- Navigate conversation images in the lightbox and expand long system summaries. Themes can set the integrated terminal’s font family.
- **Mobile.** Better panel-tab navigation, more consistent Recent statuses, larger provider toggle targets, and easier dismissal of image previews.

### Machines and configuration

- **Project environment variables.** Set project-specific variables that override machine-wide defaults for agent turns, terminals, and project setup. Import variables from a `.env` file through settings.
- **Save multiple servers.** Add and switch between saved addresses from the desktop Window → Server menu.
- **Move your server — experimental.** Transfer bb’s server data and plugin state to another enrolled machine. Repositories, workspaces, and provider sessions stay on their existing machines.
- **Multi-machine picker — experimental.** A searchable picker separates machine selection from environment selection for projects with several machines.
- **Accounts and usage.** Provider Usage brings pooled and machine-local accounts into a consistent view, deduplicates known accounts within a location, and retains cached measurements after refresh failures. Custom ACP agents can opt into usage reporting when supported by their dialect. Nested bb instances can use their parent’s Account Pooler for both Claude and Codex.
- A persistent telemetry opt-out is available in settings.

### Fixes and performance

- Fix machine pairing when accessing bb over HTTP.
- Faster streaming conversations, less animation repainting, and more stable working and thinking rows. Older pages stay loaded and Mermaid previews survive updates.
- More reliable provider sessions, stopping, and queues during interruptions. Clearing Pi context starts a fresh session; ACP question cancellation and late answers are handled more reliably. Automatic provider selection can recover from a failed model catalog without overriding explicit choices.
- Failed voice recordings are retained for retry, and the upload limit increases to 20 MB.
- More reliable machine provisioning, downloads, file watching, and storage cleanup. Modal sandboxes avoid incidental wakes and recover tracked allocations more reliably; model catalogs load independently across machines.
- Fixes for mobile startup and reload navigation, suggestion placement, and overlapping sidebar controls. Archived threads opened deliberately remain in split panes, and scheduled time labels handle daylight saving transitions.

### CLI

- CLI errors suggest valid commands and flags and explain missing context. Built-in plugin commands share consistent argument parsing, help, and output. Use `bb diagnostics cli-errors` to summarize local command failures.
- Finished terminal output remains readable for 30 minutes after exit, with improved `terminal read` and `terminal wait` behavior.
- Local image and file attachments upload before CLI thread requests, including when the server is remote.
- Inspect discoverable plugin RPCs with `bb plugin rpc list` and `bb plugin rpc inspect`.

### New plugin APIs

- **Commands and shortcuts.** Register app commands with `app.commands.register` and provide rebindable keyboard shortcuts. Use `defineCli` and `cliCommand` to build CLI commands with shared parsing, validation, help, and errors.
- **Browser extensions — experimental.** Add controls beside the browser address bar, run page scripts, and receive messages from the page. Mention providers can attach images as agent context.
- **Composer controls — experimental.** Set model and other picker selections, remove plugin-owned mentions, react to successful submissions, and attach plugin data when submitting a draft. Initial prompts in embedded composers and compose navigation now resolve thread, project, and section mentions into labeled pills.
- **Forms and timeline entries.** Plugin tools waiting on `bb.ui.requestInput` can outlive the agent’s turn and deliver their result later. Plugins control the form’s timeline labels and what submitted information the transcript retains.
- **Discoverable RPCs — experimental.** Publish method descriptions and schemas for other plugins and agents to inspect with `experimental_discoverRpc`. SDK RPC calls also accept an abort signal.
- **Dispatch context — experimental.** Inspect every queued message in a grouped dispatch, including its author and origin, with consistent sender information across retries.
- **Thread and provider controls.** Create dependent threads that archive or delete with their owner, independently of sidebar nesting. Providers can choose whether completed turns collapse by default.
- **Project configuration.** Read and manage project-specific machine environment variables through the SDK, with individual-variable updates for both project and global settings.
- **Server and machine management — experimental.** Check, start, monitor, and cancel server moves; export server data and clean up an old server copy. Machine plugins can reconcile suspended machines through `hosts.experimental_reconcile`.
- **Shared icons.** Plugin-declared icons now work wherever bb accepts an icon name, including tools, providers, and app controls.

**For plugin authors upgrading:** `app.slots.commandPaletteAction` remains a deprecated runtime alias for `app.commands.register`. Its types are now `PluginCommandRegistration` and `PluginCommandContext`; tool presentation types are now `PluginRowPresentation` and `PluginRowLabels`. Dispatch hooks use `queuedMessages`, `initiator`, and `senderThreadId` in place of the old singular queue and requester fields.

### Thanks

Thank you to the contributors and co-authors outside the core team: [@0xferrous](https://github.com/0xferrous), [@kongenpei](https://github.com/kongenpei), [@lucasnetto](https://github.com/lucasnetto), [@maheen-ejaz](https://github.com/maheen-ejaz), [@manjoot](https://github.com/manjoot), [@OXI-717](https://github.com/OXI-717), [@robennals](https://github.com/robennals), [@samanthar0se](https://github.com/samanthar0se), [@technicalpickles](https://github.com/technicalpickles), [@timurkhakhalev](https://github.com/timurkhakhalev), [@vznh](https://github.com/vznh), and Ratul Sarna.

## 0.43.0

This release gives plugins new ways to create workspaces, manage machines, and control bb's built-in browser. Experimental Modal sandbox and Browser Automation plugins put those APIs to work for cloud development and agent-driven browsing.

### New features

- **Custom environments.** New environment APIs let plugins define how working areas are created for threads. For example, a plugin can use a copy-on-write filesystem to create a workspace instead of a Git worktree.
- **Machine plugins.** New APIs let plugins provision and manage machines for development, including cloud machines that can pause and resume.
- **Browser control.** A new plugin API lets plugins control bb's built-in desktop browser.
- **Drag to nest threads.** Drag a thread onto another thread in the sidebar to make it a child of that thread.

### Built-in plugin updates

- **Modal sandboxes — experimental.** Use the new plugin for cloud development, with configurable images and machine sizes. Sandboxes can pause when idle and restore their files when work resumes. Shared machines stay available until their final owner releases them.
- **Browser Automation — experimental.** Install and enable the new plugin to let agents control the bb desktop app browser or create headless browsers on a selected machine. Automation tabs belong to their thread, with controls to stop the agent or take over.
- **Account Pooler.** Add multiple Claude and Codex accounts in one place. Threads automatically rotate through your accounts as they hit usage limits, without requiring you to sign into each account on every machine. This release adds account email addresses, drag reordering, and usage limits on mobile. Cached usage stays visible while fresh data loads. Fixes improve Codex reply history, generated images, account retries, reset-time reporting, and standalone search through the pool.
- **BB Guide.** Choose whether agents receive bb's introduction and bundled skills, with controls for individual skills. Connect's remote-access instructions can also be turned off independently.
- **Inline previews.** Read Markdown reports directly in chat and preview HTML or Markdown artifacts saved in thread storage.
- **Provider Usage.** See which account a usage report belongs to.

### Other improvements

- **Message editing is out of experiments.** Editing messages is now available to everyone.
- **Synced sidebar organization.** Sections, ordering, navigation preferences, and collapsed rows now sync through the server across devices. Move threads between sections from their menus.
- **Projects settings.** Reorder projects by dragging and open a dedicated settings page for each project.
- Import cookies from supported installed browsers through Settings → Browsers to reuse existing sign-ins in bb.
- Plugins and Skills now have separate workspaces. Installed plugins have row actions and detail tabs, and remain accessible from Settings.
- Preview color palettes by hovering or moving through the choices in Settings → Appearance.
- Reasoning choices use compact, wrapping controls and support Left and Right arrow keys.

### Performance

- Faster file mentions by skipping Git-ignored paths, less GitHub background polling, and smaller startup JavaScript.

### Notable fixes

- Follow-ups preserve their chosen reasoning level.
- Fixes prevent provider session mixups when threads start together, Codex subagent events appearing in the main feed, and stale Codex Fast settings after queued sends.
- Pi extension dialogs become answerable bb interactions. Pi-native skills run through native commands, and dynamic tool results reach Bun-based Pi sessions.
- Large tool outputs are retained, and generated images render in conversation history.
- Thinking rows use a consistent presentation and preserve their content after completion. A setting controls diagnostic event visibility.
- Older timeline details stay expandable, and pagination keeps conversation groups together.
- Streaming Markdown handles incomplete formatting more cleanly. Local images and links resolve relative to their document.
- Browser Automation works in the Linux AppImage. Browser discovery works when connected to a remote server, and controlled pages reveal in the focused thread.
- Retry recoverable desktop startup failures from the app.
- More reliable environment creation, cancellation, recovery, and cleanup after interruptions.
- Fixes for plugin installation failures, Personal workspace file access, stale diff loading, panel navigation, and nested-thread archiving.
- Ctrl+Enter works as the modifier submit shortcut on non-Mac keyboards. The command palette handles IME input correctly.

### Thanks

Thank you to the fourteen contributors and co-authors outside the core team:

- [@andrewkchan](https://github.com/andrewkchan)
- [@ariofrio](https://github.com/ariofrio)
- [@dillonzq](https://github.com/dillonzq)
- [@fgrehm](https://github.com/fgrehm)
- [@hemaaanth](https://github.com/hemaaanth)
- [@IlyaM](https://github.com/IlyaM)
- [@kongenpei](https://github.com/kongenpei)
- [@MacHatter1](https://github.com/MacHatter1)
- [@noih](https://github.com/noih)
- [@nqrwhal](https://github.com/nqrwhal)
- [@salemsayed](https://github.com/salemsayed)
- [@smsunarto](https://github.com/smsunarto)
- [@vburojevic](https://github.com/vburojevic)
- [@vznh](https://github.com/vznh)

Thank you also to everyone who reported an issue addressed in this release: **[@0xferrous](https://github.com/0xferrous)**, **[@albrand](https://github.com/albrand)**, **[@andrewkchan](https://github.com/andrewkchan)**, **[@apsknight](https://github.com/apsknight)**, **[@ariofrio](https://github.com/ariofrio)**, **[@ComicBit](https://github.com/ComicBit)**, **[@dillonzq](https://github.com/dillonzq)**, **[@erwinkn](https://github.com/erwinkn)**, **[@hemaaanth](https://github.com/hemaaanth)**, **[@hxy91819](https://github.com/hxy91819)**, **[@IlyaM](https://github.com/IlyaM)**, **[@jjanousek](https://github.com/jjanousek)**, **[@kongenpei](https://github.com/kongenpei)**, **[@MacKevinroe](https://github.com/MacKevinroe)**, **[@markasoftware-tc](https://github.com/markasoftware-tc)**, **[@nawatt-works](https://github.com/nawatt-works)**, **[@noih](https://github.com/noih)**, **[@nqrwhal](https://github.com/nqrwhal)**, **[@salemsayed](https://github.com/salemsayed)**, **[@skyblue](https://github.com/skyblue)**, **[@smsunarto](https://github.com/smsunarto)**, **[@trieloff](https://github.com/trieloff)**, **[@vixalien](https://github.com/vixalien)**, and **[@xMinor-1](https://github.com/xMinor-1)**.

### Mobile app

[Join the iOS TestFlight](https://testflight.apple.com/join/T9MayTMb).

- Fixes for iOS message sending, touch latency, and follow-up taps accidentally stopping active threads.
- Queued message actions appear inline. The compact composer shows attachment counts and keeps dictation and send controls stable.
- Model reasoning controls remain reachable on small screens. Pickers, notification drawers, and plugin navigation fit compact layouts more reliably.

## 0.42.0

This release adds Account Pooler for Claude and Codex, push notifications across devices, and a new plugin catalog.

### New features

- Use `/clear` in an idle thread to reset agent context while keeping the workspace and history.
- Show, hide, and reorder sidebar destinations. Reorder new-tab Actions too.
- Browse plugins by category, with screenshots, author pages, and a BB Official collection. The marketplace is also on getbb.app.
- Manage installed plugins in Settings. Plugin settings now autosave with inline validation.
- Read missed notifications in the notification center and expand long messages.
- Expand completed **Thought for** entries to read provider-shared thinking.
- Approvals and plan reviews open as a compact, actionable strip.
- Search the project picker and customize worktree branch prefixes.
- Copy images with message text and see attachment upload progress.

### Built-in plugin updates

- **Account Pooler.** Sign into multiple Claude and Codex accounts in one place. A proxy automatically rotates through your accounts as they hit usage limits. Experimental.
- **Push notifications.** Choose mobile, web, and desktop delivery independently. Web needs permission and an open tab; desktop needs an open app window.
- **Provider Usage.** Enable this new plugin to see limits and reset times across machines in the sidebar footer.
- **Theme Preview.** Install this optional plugin to compare themes across bb screens and components.
- **Side chat.** Fixes for pending questions, queued messages, and compact layouts.

### Agent providers

- Enable **Claude in Chrome** for browser tools.
- Opt into releasing idle Claude queries after 30 seconds. The next turn resumes the conversation; background work stays active.
- Cursor shows the correct reasoning choices. OMP supports manual compaction.
- Fixes for Pi file attachments, Claude usage checks on macOS, and Codex rate-limit reporting.

### CLI

- `bb thread clear` resets context in an idle thread.
- `bb thread fork` now reuses the source environment. Replace `--workspace` with `--environment` or `--new-environment worktree|personal`; forks stay on the same host.
- Manage pooled accounts with `bb pool account`, check `bb pool status`, and control routing with `bb pool routing <claude|codex> [--off]`.
- Test notifications with `bb push-notifications test <web|desktop>`.
- Set branch prefixes with `bb settings general managedBranchPrefix <prefix>`.
- `bb plugin new` scaffolds a store overview.
- Use `bb environment branches`; `bb thread show --merge-base-branches` has been removed.

### Performance

- Enrolled machines download a smaller host-only package and skip identical reinstalls.
- Codex resumes avoid loading full history. Plugin overlays rerender less often.
- The optional `sidebarProgressiveDisclosure` experiment shortens long thread lists while keeping threads that need attention visible.

### Notable fixes

- Stopping a thread pauses its queue. Failed messages wait for an explicit retry.
- Queued follow-ups survive offline hosts and reconnects; grouped messages dispatch together.
- User questions survive daemon reconnects.
- Turns containing steers can be edited, and follow-ups arrive reliably during startup.
- Long conversations retain their leading history.
- Codex archive undo stays in sync with bb.
- Desktop browser OAuth popups work. Escape returns to the app.
- Full browser storage no longer crashes the app.
- Plugin settings preserve newer edits during saves, reloads report the correct version, and tool schemas support newer Zod 4 minors.
- Fixes for intermittent Linux AppImage startup failures and host daemon startup and shutdown.

### Plugin API changes

- `threads.clearContext()` resets context within a thread.
- `threads.fork()` takes `environment` and defaults to reusing the source environment.
- `interaction.pending` reports questions and approvals; `bb.server.experimental_appUrl` exposes the app URL.
- Plugin settings support numeric fields and validation through `experimental_schema`.
- `app.slots.experimental_appOverlay` adds persistent app-wide UI.
- `app.experimental_sidebarFooter.register()` adds footer actions and disclosures.
- `bb.providers.experimental_contributeEnv()` supplies provider environment variables.
- `bb.http.experimental_websocket()` registers plugin WebSocket routes.

### Thanks

Thank you to the fourteen contributors and co-authors outside the core team:

- [@alanagoyal](https://github.com/alanagoyal)
- [@andrewkchan](https://github.com/andrewkchan)
- [@bradhallett](https://github.com/bradhallett)
- [@davidondrej](https://github.com/davidondrej)
- [@dillonzq](https://github.com/dillonzq)
- [@IlyaM](https://github.com/IlyaM)
- [@kravtsovd](https://github.com/kravtsovd)
- [@MateoCerquetella](https://github.com/MateoCerquetella)
- [@MayankBansal12](https://github.com/MayankBansal12)
- [@nlorio-notion](https://github.com/nlorio-notion)
- [@salemsayed](https://github.com/salemsayed)
- [@smsunarto](https://github.com/smsunarto)
- [@swairshah](https://github.com/swairshah)
- [@vburojevic](https://github.com/vburojevic)

Thank you also to everyone who reported an issue addressed in this release: **[@aaronphifer](https://github.com/aaronphifer)**, **[@amirghst](https://github.com/amirghst)**, **[@bradhallett](https://github.com/bradhallett)**, **[@dillonzq](https://github.com/dillonzq)**, **[@Guitaraholic](https://github.com/Guitaraholic)**, **[@GusevV1987](https://github.com/GusevV1987)**, **[@iamhenry](https://github.com/iamhenry)**, **[@IlyaM](https://github.com/IlyaM)**, **[@kravtsovd](https://github.com/kravtsovd)**, **[@lzfxxx](https://github.com/lzfxxx)**, **[@markasoftware-tc](https://github.com/markasoftware-tc)**, **[@MayankBansal12](https://github.com/MayankBansal12)**, **[@technicalpickles](https://github.com/technicalpickles)**, **[@Techno911](https://github.com/Techno911)**, **[@vixalien](https://github.com/vixalien)**, and **[@yusuf8834](https://github.com/yusuf8834)**.

### Mobile app

[Join the iOS TestFlight](https://testflight.apple.com/join/T9MayTMb).

- Receive push notifications while the app is closed. Tap to open the thread on its server.
- Use the new dark iOS app icon.
- Toast swipes and sidebar dismissal are more reliable.
- Panels respect device safe areas, pickers fit short screens, and the keyboard no longer flashes white.

## 0.41.0

This release adds a dispatch queue. You can schedule a send for later and limit how much work runs at the same time. The mobile app is now the bb web app in a native shell, and the new Plugin Guide maps every public plugin API.

### New features

- Send a message later. The bundled **Send later** plugin holds the message and dispatches it when it is due.
- Limit how many threads run at the same time. The bundled **Concurrency limit** plugin defaults to the processor count of your machine.
- Choose Queue or Steer for the Enter key in Settings > General. Each option describes what Enter and Command+Enter do. New installs use Steer.
- Search your threads from the quick palette. The palette also opens Settings pages.
- Reopen a closed tab with a keyboard shortcut.
- Snap split panes to an equal grid.
- Copy a link to a thread.
- Search the parent thread picker. bb ranks parent threads that have children first.
- Sort Browse Plugins by install count. This is the new default order.
- Use a transparent or a frameless window on Linux.
- Add a `.bb-env-teardown.sh` script to your repository. bb runs it before it removes a managed worktree.

### Mobile app

The mobile app is now a WebView shell around the bb web app. One implementation serves the phone and the desktop, so new features arrive on both at the same time.

- Compact layouts use persistent shelves. The page stays visible behind the shelf.
- The compact home page and the recents list are new.
- Tool tabs open as full-page surfaces.
- Navigation responds immediately.
- Swipe to dismiss the sidebar again.

### Built-in plugin updates

- **Plugin Guide.** Enable this new plugin from Extensions > Installed Plugins. It maps every public plugin API surface over the real bb UI. Use **Copy for agent** to paste a surface reference into the composer.
- **File Editor.** The Monaco editor uses your bb code theme. You can resize its file tree.
- **Tasks.** Markdown tables render correctly, and a paste keeps the table content.
- **Automations.** A degraded automation recovers instead of failing to load.
- **Workflows.** The panel surface is cleaner, and worker threads archive when retention deletes their run.

### Agent providers

- Claude Code offers Fable 5.1.
- The model picker shows the models that Pi gives you access to.
- bb releases a restorable provider session after 30 idle minutes. This is no longer an experiment.
- bb retires a provider bridge after its final thread ends.
- bb retries a provider overload failure with the same conversation. It no longer sends a synthetic message.

### CLI

- `bb thread spawn --help` describes `--base-branch` correctly. Every named base is an exact Git ref.
- `bb environment branches` keeps local and remote branch choices discoverable with query and limit controls.
- `bb plugin new` creates a scaffold with a test that runs and a correct SDK example.
- Command help and search results honor each command's help metadata.

### Performance

- Conversation outlines load much faster on large threads.
- A cold load makes fewer duplicate network requests.
- bb caches provider discovery and provider logos.
- Plugin builds skip metafiles that nothing reads.

### Notable fixes

- A group of queued follow-ups stays together.
- A steer queues correctly while a turn starts.
- A thread keeps its execution model through the first dispatch.
- Terminal OSC 8 links work, and a wrapped selection copies correctly.
- macOS terminals no longer leak pty file descriptors.
- Codex subagents relink after a session resume.
- Codex spend controls report the correct rate limits.
- Pi accepts a prompt that contains only an image.
- Cursor plugin skills appear in the composer.
- bb keeps a shared port while its host is offline.
- The sidebar shows Offline when host capacity is unknown.
- A large directory tree lists without a stack overflow.
- Archived thread names resolve in sidebar mentions.
- The Linux AppImage mounts and unmounts its runtime correctly.
- Native module ABI failures no longer recur.

### Plugin API changes

- `bb.experimental_hooks.on("message.dispatch", handler)` gives one checkpoint for every send. Your handler can proceed, wait, or reject.
- `bb.experimental_hooks.recheck(hook)` asks bb to pose the same question again.
- New events report the queue: `message.queued`, `message.dispatched`, and `turn.failed`.
- `sendAt` schedules a send, and `threads.retry()` dispatches a turn again.
- `app.slots.experimental_sidebarNavigation` replaces the sidebar navigation with your own.
- A plugin migration cannot reuse a migration index.

### Thanks

Twelve people outside the core team added code to this release. Thank you:

- [@smsunarto](https://github.com/smsunarto)
- [@wy3z](https://github.com/wy3z)
- [@Danielalnajjar](https://github.com/Danielalnajjar)
- [@fdx-peter](https://github.com/fdx-peter)
- [@fgrehm](https://github.com/fgrehm)
- [@hemaaanth](https://github.com/hemaaanth)
- [@jonolee-kr](https://github.com/jonolee-kr)
- [@peterfotinis](https://github.com/peterfotinis)
- [@salemsayed](https://github.com/salemsayed)
- [@sujeito-operator](https://github.com/sujeito-operator)
- [@t1mdurden](https://github.com/t1mdurden)
- [@yazydzhi](https://github.com/yazydzhi)

Thank you also to everyone who reported an issue that this release fixes: **[@ariofrio](https://github.com/ariofrio)**, **[@bradhallett](https://github.com/bradhallett)**, **[@kongenpei](https://github.com/kongenpei)**, **[@markasoftware-tc](https://github.com/markasoftware-tc)**, **[@MGrin](https://github.com/MGrin)**, **[@MisterMunchkin](https://github.com/MisterMunchkin)**, **[@MPIsaac-Per](https://github.com/MPIsaac-Per)**, **[@nick8cyber](https://github.com/nick8cyber)**, **[@omar-quesada](https://github.com/omar-quesada)**, **[@pixexid](https://github.com/pixexid)**, **[@ryanbbrown](https://github.com/ryanbbrown)**, **[@Techno911](https://github.com/Techno911)**, **[@yurilaguardia](https://github.com/yurilaguardia)**, and **[@yusuf8834](https://github.com/yusuf8834)**.

## 0.40.0

This release adds the File Editor and a quick command palette. It also makes bb faster across all devices.

### New features

- Press Mod+Shift+P to open the quick command palette. Plugins can add commands to it.
- Archive a thread from its sidebar row.
- See plugin problems in the sidebar or with `bb status`.
- Check for plugin updates from the Plugins page. bb also checks every six hours.
- Use `bb plugin new` to create a complete example plugin.
- Use find and copy-link controls in the desktop browser.
- Match thread titles with spaces in the `@` mention menu.
- Split the thread panel into several tabs. bb restores the layout later.
- Use dark mode on the bb website.

### Built-in plugin updates

- **File Editor.** Enable it from Extensions > Installed Plugins. Open, edit, and save text files inside bb.
- **File Viewer.** Preview PDF files. Open an HTML preview as a full page in your browser.
- **Tasks.** Delete folders from Manage > Folders. Presets now support `ultra`, and `bb tasks detach` removes a thread from a task.
- **Docs.** Open thread storage files. Preview and save files on the host that you selected.
- **Plugin API Tester.** Enable this new developer plugin to test panel contributions.

### Agent providers

All built-in agent providers now use the provider API. You can use the same API to build your own provider with a first-class bb timeline.

### CLI

- Use `--plan` with `bb thread tell` or `bb thread spawn` to enter Plan mode.
- Use `bb thread log --all` to read the full thread history.
- Move a local plugin with `bb plugin install path:<new directory>`. bb keeps its data and settings.
- Get a clear error when `bb plugin reload` fails.
- Set every general app setting with `bb settings general`.
- Start common CLI commands much faster. `bb --version` now starts in about 27 milliseconds.
- Write automation prompts of any practical length.

### Performance

- A thread now opens with about half as many requests.
- Smaller bundles reduce the initial load time for the app and plugins.
- Long threads use less server work and load timeline pages faster.
- Large command results load only after you expand them.
- Search uses a faster full-text index and returns shorter results.
- Large files, lists, and diffs render only the visible rows.
- Safari can recalculate plugin styles up to 40 times faster.
- Large prompt drafts respond faster to a paste or a key press.
- The app restores recent panel data after a reload. This change removes several blank states.
- The `timelineWindowing` experiment renders only visible timeline rows.

### Experimental iOS app

[Join our Discord](https://discord.gg/kvBU6tJhcJ) to join the TestFlight.

### Notable fixes

- A thread now holds a new message while it waits for your answer. bb delivers the message after your answer.
- Steer messages no longer create duplicate turns or duplicate detail rows.
- Threads keep their scroll position when older messages load.
- Forks show the conversation that they inherit.
- Side chat keeps the selected message as context for its first turn.
- Hosts reconnect more reliably after sleep or a lost server link.
- bb connect renews active sessions and retries rejected tunnel connections.
- The desktop app installs a downloaded macOS update after a relaunch.
- The desktop app no longer stops after a terminal start failure.
- Plugin service failures restart that service instead of the full server.
- Plugin commands, icons, file views, and update checks work correctly again.
- Split panels keep each tab with its panel.

### Plugin API changes

- Plugins can add commands to the quick palette.
- Shared host libraries reduce the size of built-in plugin bundles by 55%.
- `storage.database()` now returns one shared handle for each plugin load.
- `sdk.threads.storageLocation()` now returns the thread storage root.

This release also adds several experimental APIs for code views, links, and pickers. These APIs can change.

See [the API audit list](https://github.com/get-bb/bb/blob/main/docs/api_to_audit.md) for all new experimental members.

### Thanks

Seventeen people outside the core team added code to this release. Thank you:

- [@jshph](https://github.com/jshph)
- [@ebg1223](https://github.com/ebg1223)
- [@lnittman](https://github.com/lnittman)
- [@kongenpei](https://github.com/kongenpei)
- [@hemaaanth](https://github.com/hemaaanth)
- [@georgecollier-nqu](https://github.com/georgecollier-nqu)
- [@patleeman](https://github.com/patleeman)
- [@Roystbeef](https://github.com/Roystbeef)
- [@bradhallett](https://github.com/bradhallett)
- [@davidondrej](https://github.com/davidondrej)
- [@MateoCerquetella](https://github.com/MateoCerquetella)
- [@Juns-g](https://github.com/Juns-g)
- [@jsilets](https://github.com/jsilets)
- [@sujeito-operator](https://github.com/sujeito-operator)
- [@builtui](https://github.com/builtui)
- [@ryanbbrown](https://github.com/ryanbbrown)
- [@Uttar](https://github.com/Uttar)

Thank you also to everyone who reported an issue that this release fixes: **[@9amhealth-gregschwartz](https://github.com/9amhealth-gregschwartz)**, **[@aemrebarut](https://github.com/aemrebarut)**, **[@aiyi404](https://github.com/aiyi404)**, **[@ariofrio](https://github.com/ariofrio)**, **[@iamhenry](https://github.com/iamhenry)**, **[@jjcm](https://github.com/jjcm)**, **[@Joesirven](https://github.com/Joesirven)**, **[@markasoftware-tc](https://github.com/markasoftware-tc)**, **[@mattwyckhouse](https://github.com/mattwyckhouse)**, **[@MGrin](https://github.com/MGrin)**, **[@PennybagsCX](https://github.com/PennybagsCX)**, **[@pixexid](https://github.com/pixexid)**, **[@ruudk](https://github.com/ruudk)**, **[@Samuka007](https://github.com/Samuka007)**, **[@sholub-dev](https://github.com/sholub-dev)**, **[@smsunarto](https://github.com/smsunarto)**, **[@swairshah](https://github.com/swairshah)**, **[@toasterman234](https://github.com/toasterman234)**, **[@uje-m](https://github.com/uje-m)**, and **[@yurilaguardia](https://github.com/yurilaguardia)**.

## 0.39.0

Faster large threads, child threads across projects, and a long list of fixes.

### New features

- A child thread can now live in a different project from its parent. Run `bb thread spawn --project <other> --parent-self`. The sidebar nests the child under its parent and marks the other project.
- bb connect now allows 20 servers and 20 machines for each account.
- Cursor Grok 4.6 is in the primary model picker.
- An ACP file write now shows as a file-change approval, not as a command approval.
- `bb thread list` shows thread titles and project names.
- The Tasks plugin remembers the List or Board choice for each project.
- `bb automation create --script-file` and `update --script-file` read the file on the thread's host or `--host`, and print the stored copy path.
- Keep Awake has its own plugin page under Extensions → Plugins and a `bb keep-awake` command.

### Performance

- Large streaming threads no longer stall for a second on each update. One CSS pattern made the browser restyle the whole page on every DOM insert.
- Each keystroke in the prompt box no longer re-renders the timeline.
- Side chat opens faster.
- Model and reasoning pickers load faster, and the Codex model list recovers after a child failure.
- Timeline parent lookups, background-task queries, and incremental vacuum are much faster on large databases.
- The prompt banner shows at most 200 changed files, and collapsed sections mount their content on the first expand.
- When bb destroys a managed worktree, it stops every process that still runs inside it, then removes the directory.
- The first tap on Submit works on iPhone.

### Fixes and polish

- Automations: a failed run now settles instead of running again at once. A recurring automation retries after 30 s, then 60 s, and pauses after the third failure in a row. Only one execution runs for each automation at a time. A script timeout stops the whole process group. bb settles orphaned runs at startup.
- A steer no longer disappears from a side chat timeline while a long command streams.
- Grok 4.6 threads no longer fail on the workflow tool schema.
- The plugin composer offers **Don't work in a project**.
- The composer history no longer loops, and the sidebar section drag no longer loops into React.
- Copy works on plain-HTTP origins.
- Pi extension-triggered turns complete, and a Pi compaction refusal shows as skipped, not failed.
- Post-turn compaction stays pending while the thread is idle instead of showing as interrupted.
- The provider tabs stay stable while models load. When a provider fails to load, its tab stays visible, the picker shows the error, and bb blocks a submit to that provider.
- The `github` plugin re-probes `gh auth` and no longer latches needs-configuration. GitHub sync no longer races on abort.
- The Add machine dialog explains an unreachable loopback server.
- Attachment names outside Latin-1 upload correctly, and home-relative chat links open the right file.
- Thread mentions resolve in a reused worktree, and background command activity no longer stays orphaned.
- The diff toolbar fits a narrow panel, duration counters use tabular numerals, and the collapsed activity glyph aligns.
- Mobile fixes: file preview switch overflow, the background agent banner, and the user question form in the footer.
- HTML file previews update live and open at the linked line by default.
- App shortcuts stay alive next to a retained closed drawer, and the background-command banner keeps the command name.
- The new-thread panel matches thread panels, and the project trigger stays stable while a submit runs.
- Voice input shows when the running composer expands.
- The Codex usage snapshot no longer lands in an unknown turn.
- Plugin marketplaces refresh every 2 hours.
- `bb plugin install <path>` no longer fails with HTTP 422, and the **New plugin** example no longer causes a render loop.
- The Docs file opener no longer breaks thread tab sync.
- Native add-on install scripts run under npm 12.
- A stable release now republishes the nightly channel.

### Plugin API changes

- Every plugin page now gets the same right panel as a thread: New tab, Browser, and Terminal. Plugin terminal tabs stay local to the page.
- Every plugin SDK `openPanel` returns a boolean.
- Plugin HTTP routes accept a cross-realm `Response`.
- The plugin SDK declaration bundles are deterministic.
- Rate-limit retries now live in the `provider-retry` plugin. `bb thread retry` is replaced by `bb provider-retry retry`.

**Experimental APIs.** These `experimental_` members are new in this release. Their shape will change. Do not build on them yet.

- `navPanel.experimental_fixedTabs` declares ordered, non-closable tabs for a plugin page. The Tasks and Docs plugins use it.
- `bb.agents.experimental_registerProvider`, `@get-bb/plugin-sdk/provider-bridge`, and `app.slots.experimental_providerIcon` are the infrastructure for agent providers as plugins. Codex, Claude Code, Pi, and ACP now run through this path internally.
- `bb.host` entries, `bb.hosts.experimental_client`, `experimental_defineHostEntry`, `experimental_retainWorker`, and `experimental_createHostEntryHarness` let a plugin run code on an enrolled host. Keep Awake is the first plugin on this path.
- `PluginThreadListProps.experimental_Original` and `PluginFileOpenerProps.experimental_Original` give a replacement component bb's own list or preview.

### Thanks

Nine changes came from outside the core team. Thank you:

- **[@lnittman](https://github.com/lnittman)** made automation runs settle, back off, and recover at startup.
- **[@Roystbeef](https://github.com/Roystbeef)** stopped the timeline from re-rendering on each keystroke.
- **[@jshph](https://github.com/jshph)** fixed the lost first tap on the mobile Submit button.
- **[@builtui](https://github.com/builtui)** made Tasks remember the List or Board choice per project.
- **[@ryanbbrown](https://github.com/ryanbbrown)** fixed Pi extension-triggered turn completion.
- **[@Willhong](https://github.com/Willhong)** made copy work on insecure origins.
- **[@ratulsarna](https://github.com/ratulsarna)** added projectless threads to the plugin composer.
- **[@mattwyckhouse](https://github.com/mattwyckhouse)** fixed the workflow tool schema for Grok 4.6.
- **[@Flame119052](https://github.com/Flame119052)** stopped the composer history update loop.

Thank you also to everyone who reported an issue that this release fixes: **[@arunsathiya](https://github.com/arunsathiya)**, **[@bottlecrow](https://github.com/bottlecrow)**, **[@jeyrb](https://github.com/jeyrb)**, **[@Joesirven](https://github.com/Joesirven)**, **[@jyc](https://github.com/jyc)**, **[@mattwyckhouse](https://github.com/mattwyckhouse)**, **[@MGrin](https://github.com/MGrin)**, **[@ryanbbrown](https://github.com/ryanbbrown)**, **[@wy3z](https://github.com/wy3z)**, and **[@yurilaguardia](https://github.com/yurilaguardia)**.

## 0.38.0

This release adds the Extensions Page, community plugins, shareable plugin marketplaces, and a Linux desktop app.

### Extensions Page

The new Extensions Page gives plugins and skills a home in the bb sidebar.

- Browse and install plugins and skills.
- Use the new plugin creation wizard to choose a starting point and ask an agent to build a plugin.

### Plugin marketplaces

The new marketplace format lets anyone publish a collection of plugins from a Git repository.

- Add a shared marketplace from Settings or with `bb marketplace add`.
- A marketplace can list plugins from Git repositories or npm packages.
- One repository can contain many plugins through `.bb/plugins.json`.
- bb shows the exact source before it installs a marketplace plugin.

### Community plugins

bb now includes the [BB Community marketplace](https://github.com/get-bb/marketplace). Plugins from this reviewed marketplace appear in the Extensions Page for all bb users.

- Ask an agent to submit your plugin. The agent checks it and opens a pull request against the marketplace repository.
- We review each submission before we add it to the default marketplace.

### Plugin development

- The plugin SDK types are now on npm in [`@get-bb/plugin-sdk`](https://www.npmjs.com/package/@get-bb/plugin-sdk).
- A plugin theme can include matching code themes for diffs and file previews.

### Linux desktop app (Alpha)

The Linux desktop app is now available as an Alpha x64 AppImage. Stable and nightly releases include Linux builds and update feeds.

### New features

- Sent-message editing is now on by default.
- Double-click a thread name to edit it in place.
- You can now disable split dimming in Appearance settings.
- New shortcuts cycle models, providers, and reasoning levels in both directions.
- A thread can keep model and reasoning changes with Codex, Claude Code, Pi, and ACP providers.
- Generic ACP agents can fork a provider session when the agent supports it.

### Performance

- Database work is faster and causes fewer app stalls.
- Several iOS improvements make drawers, the right panel, and terminal focus faster and more reliable.
- The installed-plugin page stays responsive with a long list.
- File previews scroll to the requested line, and large untracked files cannot stall status or diff work.

### Fixes and polish

- The new-thread composer and the right panel now use one layout across core and plugin pages.
- A child thread cannot exceed its parent's permission mode. Parent threads also show permission requests from their children.
- The terminal handles Fish shell startup and reconnects more reliably.
- Long streamed messages remain complete when a turn finishes.
- Provider exits no longer leave a turn pending before it starts.
- Claude rate-limit retries and provider exits no longer race with turn completion.
- Machine setup gives clearer results, and a machine keeps its display name after a reconnect.
- The in-panel browser recovers after its renderer exits.
- Plugin content scripts cannot move React-owned elements and blank the app.
- Plugin path installs warn when a managed worktree can disappear.
- `bb connect` no longer causes an unnecessary local-network permission prompt.
- Custom ACP agents can start from the user's shell `PATH`.
- A steer now cancels the live ACP prompt before the next prompt starts.
- Pi can turn reasoning off on models that support it. Lowercase Pi tool calls now render correctly.
- Codex keeps command output during a rename race and respects `CODEX_HOME` for usage data.
- The plugin CLI retries its first connection before it reports that bb is unavailable.
- The Tasks plugin can dispatch work outside a Git repository.

### Thanks

Nineteen changes came from outside the core team. Thank you:

- **[@smsunarto](https://github.com/smsunarto)** added ACP session forks and model controls. They also fixed Fish terminal startup, machine names, and smaller UI problems.
- **[@salemsayed](https://github.com/salemsayed)** added the Linux AppImage target.
- **[@sholub-dev](https://github.com/sholub-dev)** stopped child threads from exceeding a parent's permission mode.
- **[@PennybagsCX](https://github.com/PennybagsCX)** added the managed-worktree warning for local plugin installs.
- **[@AndrewSB](https://github.com/AndrewSB)** fixed watcher pipe failures and Codex usage lookup with a custom `CODEX_HOME`.
- **[@DevVig](https://github.com/DevVig)** and **[@jerrison](https://github.com/jerrison)** fixed prompts that stayed pending after a provider exited.
- **[@fgrehm](https://github.com/fgrehm)** let Pi turn reasoning off when a model supports it.
- **[@MGrin](https://github.com/MGrin)** made the plugin CLI retry its connection probe.
- **[@Willhong](https://github.com/Willhong)** found known ACP agents through the user's shell `PATH`.
- **[@MPIsaac-Per](https://github.com/MPIsaac-Per)** fixed the Pi extension lifecycle in the native bridge.
- **[@galligan](https://github.com/galligan)** made a new plugin scaffold install and build correctly.
- **[@charpeni](https://github.com/charpeni)** pinned GitHub Actions to fixed revisions.

## 0.37.0

A much faster app on your phone, message editing, manual context compaction, shared skills, and a long list of fixes.

### Mobile is much faster

Every tap used to make bb measure the whole page before it could respond. On a phone, that froze the app for seconds at a time. This release removes that work.

- Taps answer at once. The sidebar, the right panel, and the timeline all open without a stall.
- The sidebar keeps its scroll position when you close it and open it again.
- A long thread stays smooth while an agent streams into it.
- A remote session over bb connect no longer lags behind your typing.
- The prompt box no longer collapses while you scroll.

### Edit a message you already sent

Turn on **Edit messages** in Settings → Experiments. You can then edit any message you already sent. Nothing changes until you submit the edit. bb then rewinds the conversation to that point and runs the turn again, and your workspace keeps its changes. Codex, Claude Code, and Pi support it. Agents can do the same with `bb thread edit-message`.

### Compact a long thread

Type `/compact` in the composer to compact a thread that has grown too long. Codex, Claude Code, Pi, and OpenCode support it. Cursor and other custom ACP agents do not. Agents can do the same with `bb thread compact`.

### Skills

- bb now looks for skills in the places each agent already reads, so your existing skills appear without a copy.
- Cursor project skills in `.cursor/skills` are found, including a link to a shared folder such as `.agents/skills`.
- You can point every agent at one shared skill folder instead of a copy for each provider.
- A custom ACP agent can declare its own skill folders.

### An archive you can undo

An accidental archive no longer destroys your worktree. bb waits five minutes before it removes the worktree. The archive toast offers **Undo**, and **Unarchive** on the thread brings back the same environment. A thread you delete still cleans up at once.

### Threads and turns

- Threads no longer freeze at "waiting" until you restart the app.
- Background tasks, workflows, and agents survive a settings change or a memory write. They used to stop.
- A very large finished turn opens instead of restarting the server.
- The first turn of a new thread no longer dies in silence.
- Claude Code asks for your approval before it leaves Plan mode.
- Codex reopens an archived session and tries again instead of failing the turn.
- A thread that moves to another folder keeps its history. Side chats and forks still work.
- A thread title retries instead of staying empty.

### Models and providers

- ACP agents such as OpenCode and Kimi now show context window usage.
- An agent with no reasoning levels no longer offers a false one.
- A custom model entry works for any ACP agent, and one bad entry no longer breaks the rest.
- Cursor starts the right CLI even when another `agent` command comes first on your `PATH`.
- bb finds the Claude CLI where you installed it, and it explains the problem when it cannot.
- A required Codex update is now hard to miss, with an **Update Codex** button.
- A Pi thread no longer sticks on "Working…" because an extension printed a message.
- Provider chatter no longer shows up as unknown events in the timeline.
- Voice transcription retries on the transcription model, so a hiccup no longer loses your words.

### Faster elsewhere

- A desktop sidebar with many threads uses much less memory.
- bb no longer stalls on a cold start with a large history.
- A very large thread list loads instead of failing.
- Plugin pages load faster.
- The Keyboard settings page stays responsive while you record a shortcut.

### Plugins and automations

- A plugin turns on as soon as you install it, including a reinstall.
- You can paste a plain repository URL to install a plugin from Git.
- An automation script can call the `bb` CLI.
- The GitHub plugin loads pull requests for a repository with Issues turned off, finds pull requests on a renamed fork branch, and no longer counts a superseded check as a failure.
- The GitHub plugin fits a phone screen.

### Fixes and polish

- The slash command menu puts an exact match first.
- A stale terminal tab closes instead of coming back.
- A new terminal no longer steals focus from a new thread.
- A long message expands in full when you select **Show more**.
- A split thread view no longer goes blank.
- An agent can call the `bb` CLI from a sandboxed shell.
- Add Project reuses the project you already have for that folder.
- File previews refresh in a large workspace with many changes.
- The sidebar badge no longer offers an update for a CLI you never installed.
- The macOS Dock icon, the iOS home-screen icon, and notification badges follow dark mode.
- Sidebar shortcut hints stay visible, and a child thread name no longer shows through the row above it.
- The iPad landscape sidebar clears the safe area, and Enter on a Magic Keyboard sends the prompt.
- The browser panel lines up with the page when you zoom the window.
- Queued message actions and worktree new-thread buttons have tooltips.
- The New project tooltip no longer appears after you dismiss the picker.
- An error message names the real cause instead of a bare `fetch failed`.
- Log timestamps show the correct local time.

### Thanks

Twenty of the changes in this release came from outside the core team. Thank you:

- **[@tymonTe](https://github.com/tymonTe)** found the bug that froze every thread on a host, traced it to a single event, and shipped the fix.
- **[@sholub-dev](https://github.com/sholub-dev)** shipped four changes. Background tasks now survive a settings change. Agents can reach the `bb` CLI from a sandboxed shell. Errors now name their real cause.
- **[@patleeman](https://github.com/patleeman)** kept a thread's history when it moves to another folder, made Codex reopen an archived session, and stopped the false update badge.
- **[@smsunarto](https://github.com/smsunarto)** fixed the browser panel at window zoom, aligned the built-in plugin icons, and documented scoped plugin package names.
- **[@vburojevic](https://github.com/vburojevic)** fixed the error that broke ACP thread timelines. They also made the app icons and notification badges follow dark mode.
- **[@ratulsarna](https://github.com/ratulsarna)** fixed the crash that blanked a split thread view.
- **[@ryanbbrown](https://github.com/ryanbbrown)** added the rename and archive shortcuts.
- **[@wjin17](https://github.com/wjin17)** removed the hidden refresh that made a remote session lag on a phone.
- **[@DevVig](https://github.com/DevVig)** made Cursor start the right CLI.
- **[@raincodes64](https://github.com/raincodes64)** fixed the Pi thread that stuck on "Working…".
- **[@salemsayed](https://github.com/salemsayed)** made Enter on a Magic Keyboard send the prompt in the iPad app.
- **[@charpeni](https://github.com/charpeni)** added the worktree new-thread tooltips.

Thank you also to everyone who reported an issue that this release fixes: **[@amadad](https://github.com/amadad)**, **[@andreasmcdermott](https://github.com/andreasmcdermott)**, **[@arunsathiya](https://github.com/arunsathiya)**, **[@bighitbiker3](https://github.com/bighitbiker3)**, **[@DarrenTsung](https://github.com/DarrenTsung)**, **[@davekilleen](https://github.com/davekilleen)**, **[@fabianlindfors](https://github.com/fabianlindfors)**, **[@fabricioereche](https://github.com/fabricioereche)**, **[@Joesirven](https://github.com/Joesirven)**, **[@jshph](https://github.com/jshph)**, **[@o98k-ok](https://github.com/o98k-ok)**, **[@rohit-simile](https://github.com/rohit-simile)**, **[@sudoHackIn](https://github.com/sudoHackIn)**, **[@tekumara](https://github.com/tekumara)**, and **[@vaayne](https://github.com/vaayne)**.

## 0.36.0

A faster web app, a more reliable terminal, steadier model catalogs, and a long list of fixes.

### The server now default binds to loopback

The server used to listen on every network interface, which exposed its unauthenticated API to any host that could reach the machine. It now binds `127.0.0.1`. Use `--server-bind-host 0.0.0.0` or `BB_SERVER_BIND_HOST` to opt back in, only behind a trusted network boundary.

- **Action needed before you upgrade** if a browser or an enrolled machine reaches bb at a direct address such as `http://<LAN-IP>:38886` or `http://<machine>.<tailnet>.ts.net:38886`. Move the route first, then upgrade. This release also raises the host daemon protocol, so every enrolled daemon must update itself — and a daemon that lost its route cannot.
- Move to bb connect, or put bb behind Tailscale Serve, then remove and re-add each machine in Settings → Machines so its installer records the new route. Setup steps: https://github.com/get-bb/bb/blob/main/docs/multiple-devices.md
- The desktop app, the `bb` CLI, agents, plugins, and the host daemon on the same machine reach the server over loopback. They need no change.

### Machines and threads

- An enrolled host daemon no longer collides with another daemon over its local API port.
- Background tasks survive a daemon reconnect.
- Provider subscription rate limits now retry instead of failing the turn.
- New threads pick up the connected provider defaults. A thread that names no model now resolves one from the provider catalog on the target host, instead of a hard-coded default. The thread fails to start when that host cannot list models.
- Provider usage limits normalize correctly.

### Pi and ACP

- A broken extension no longer empties the Pi model list.
- A bare Pi model name resolves through the sole authenticated provider.
- An aggregator model ID keeps its provider prefix.
- The bundled runtime loads your own Pi configuration.
- ACP plugin tools work in packaged Electron builds.
- An ACP agent may send a null model or config-option string without breaking the session.

### Models

- Codex re-reads its model list after a CLI update, and it finds project skills again.
- Voice transcription moves to GPT Transcribe. Helper inference moves to GPT-5.6 Luna.

### Performance

- The web app boot payload is 60% smaller.
- The built-in terminal is more reliable, replays faster over a remote connection, and the terminal panel loads faster.

### Plugins and extensions

- Official plugins now live with the rest of the plugins in one place.
- Plugin installs report progress, the build toolchain downloads on demand, and git plugin dependencies install before bundling.
- Plugin SDK type declarations stay current, so agents read the declarations instead of the bundles.
- Browse is the default Extensions tab.
- Interactive plugin tools stay alive past the Connect timeout.
- The GitHub plugin syncs pull requests for repositories with Issues disabled, finds pull requests on fork branches, renders GFM tables in descriptions, and refreshes status when a turn completes.

### Fixes and polish

- New keyboard shortcuts cycle the model and the reasoning level.
- A `.worktreeinclude` file controls what a new worktree copies in.
- Sandbox network permission prompts are grantable.
- App shortcuts and Escape work in the chat input, and sidebar search resets after you open a thread.
- Cmd+W no longer crashes the About window.
- Git status is correct for a newly initialized repository, and a workspace path claim is scoped to its project.
- Long filenames fit in the Add Project dialog, tab overflow controls are back, and right panel resize is less sensitive.
- File links work in side chat timelines.
- The mobile PWA shell tracks the iOS keyboard, and mobile voice recording controls work again.
- bb connect relays DELETE request bodies.
- First-run onboarding is behind an experiment while it settles.

### Thanks

Much of this release came from outside the core team. Thank you:

- **[@ben-vargas](https://github.com/ben-vargas)** reported the wildcard bind and shipped the loopback default, the `BB_SERVER_BIND_HOST` setting, and its migration guide.
- **[@Diffuzmetall](https://github.com/Diffuzmetall)** made the built-in terminal more reliable and much faster to replay over a remote connection.
- **[@kschrader](https://github.com/kschrader)** fixed GitHub pull request sync for a repository with Issues disabled.
- **[@toasterman234](https://github.com/toasterman234)** helped cut the web app boot payload by 60%.

## 0.35.0

Plugins ship in this release, enabled by default. Much of bb is already built with them — and an agent inside bb can now write one for you.

### Plugins

- **Plugins leave experiments and are on by default.** Browse and install them in Settings → Plugins, from the store or from a git URL, an npm package, or a local path.
- **bb can extend itself.** A built-in plugin-authoring skill and the `bb plugin` commands let an agent in a thread scaffold, build, install, and reload a plugin without leaving the conversation. Ask bb for something it does not do, and it can write the plugin that does it.
- A plugin can add agent tools and skills, a `bb` CLI subcommand, sidebar pages and panels, homepage and settings sections, thread header controls, message actions, @-mention providers, background services and scheduled jobs, HTTP and RPC endpoints with realtime push, and its own SQLite storage. New this release: a plugin can render bb's full new-thread composer, and it can **replace the sidebar thread list** outright.
- **Much of bb is already a plugin.** Automations, Side chat, bb connect, Custom instructions, Inline visualizations, and Secrets ship built-in and enabled. Workflows and Ask User Question ship built-in and off by default. GitHub, Docs, Memory, and Tasks install from the store.
- Side chat is now entirely the plugin. Existing side chats migrate over and gain their own permission mode and worktree.
- Plugin pages sit in flat sidebar rows you can reorder or hide, and **Automations** is now separate from **Extensions**, which manages Skills and Plugins.

### A permission limit for every machine

- Each machine now carries a **permission limit** — the highest permission mode any thread on it may run with. A sandbox VM can stay at Full Access while a personal laptop stays lower. Every machine ships at Full Access, so nothing changes until an owner lowers one.
- Only an owner can change a limit, from the new per-machine page. Agents can read the limit but can never raise it. The same page collects that machine's projects, provider versions, update status, rename, and remove.

### Performance

Long thread timelines no longer stall while scrolling, streaming stays stable and unclipped inside a long turn, and threads load faster over bb connect.

### Nightly builds

- New automated nightly channel. Install `bb-app@nightly`, or the separate **bb Nightly** desktop app, which sits beside stable bb and updates from its own feed. A nightly build never moves a stable release pointer.

### Fixes and polish

- The iOS standalone PWA fills the screen again, instead of leaving a dead band at the bottom and pushing content under the status bar.
- Browser tab shortcuts are preserved on web: `Mod+number` stays with the browser, and bb uses `Control+number` on macOS and `Ctrl+Shift+number` on Windows and Linux. Desktop is unchanged.
- A host daemon that fails to shut down now force-exits after 15 seconds so the service manager can restart it. This frees machines that stranded on an old protocol version after a self-update.
- The desktop app asks before it attaches to a bb that is already running, and it can stop that copy for you. `npx bb-app stop` gives agents the same ability.
- Settings → Updates is redesigned around a quieter hierarchy, and updates keep running when you navigate off the page.
- The New thread surface sits flush with the window edges.
- The mobile landing page header no longer overflows.
- Sticky launcher headers, the thread detail header separator, and keyboard shortcut pills line up.

## 0.34.0

This release refreshes the model catalogs behind Pi and Claude, gives every provider a way to ask you a multiple-choice question, and lets workflows run without holding up the composer.

### Models

- The Pi provider moves to Pi 0.82. Model resolution, authentication, and catalog refresh now share one runtime, so the picker reflects each model's real reasoning levels — including `max` — and newly published models appear without waiting for a bb release.
- Opus 5 (1M) is available in the curated Claude Code model list.
- bb's curated Claude models are always offered, and the picker preloads so it opens with the list already populated.
- The Claude Code bridge no longer silently drops requests.
- **Node.js 22.19 is now the minimum.** 22.19, 24, and 26 are the tested lines. Node 20 is no longer supported.

### Asking and answering

- New cross-provider Ask User Question plugin (builtin, off by default): agents on Codex, Pi, and Cursor can now ask you a real multiple-choice question with option previews instead of guessing or asking in prose. Claude threads keep using their native tool.
- Threads show the pending-question glyph while their runtime is active, so it is clearer when an agent is waiting on you.

### Workflows and plugins

- Claude workflows run without blocking the composer, and every concurrently running workflow is shown there.
- Hidden workflow completion notifications can be steered.
- New experiment-gated Tools Hub brings Skills, Plugins, and Automations into one place with consistent layouts, detail provenance, and safe registry installs.
- Plugins gained thread panel navigation, lifecycle-managed content scripts, compact plugin-owned icons, and banners that render above queued messages.

### Fixes and polish

- The split workspace layout is scoped to one tab, and split-view maps moved into sidebar status slots.
- The mobile submit tap now lands ahead of keyboard dismissal.
- The served bb-app artifact refreshes after a restart.
- Sidebar rows no longer stay greyed out after a section drag.
- Ordered lists keep their starting number when rendered.
- Skills show as bolt icons in the composer typeahead, and the automations panel regained its page frame.
- Docs YAML frontmatter is only treated as frontmatter when it parses as YAML, so a document opening with a thematic break keeps its first section.
- The project machine picker gates on connected machines rather than every enrollment, so one long-offline machine no longer replaces the native folder picker.
- Thread title generation prompt refined.

## 0.33.0

This release brings updates into one quiet place, simplifies approval settings, and improves reliability across threads and connected machines.

### Clearer updates and approvals

- Permission modes are now clearer approval presets: Accept Edits, Approve for me, and Full Access. Codex and Claude use their native automatic-review behavior while keeping workspace sandboxing in place.
- A quiet Updates badge replaces stacked notifications. Settings → Updates now brings together bb, desktop, connected-machine, Codex, and Claude Code updates, with clearer progress and retry actions.
- Connected machines recover from failed updates faster and can be retried from Settings or with `bb machine retry-update`.

### Experiments

- Try the new Side Chat experiment, rebuilt on bb's plugin system. Side chats are lightweight hidden forks that inherit the source thread's execution settings, can be opened as full threads, and can send useful results back to the main conversation.
- Quiet Workflows workers no longer fail just because they have not produced output; they wait until the overall run timeout, cancellation, or a real failure.

### Fixes and polish

- `bb thread tell` now steers an active turn by default, while `--mode queue` remains available for non-urgent follow-ups.
- Plan and Goal activity are now tracked independently, so either can be stopped without disturbing the other.
- Threads recover cleanly when a previously selected Claude model is no longer available to the signed-in account.
- Active turns are less likely to be interrupted when a connected machine's daemon encounters a lock or update problem.
- Daemons now shut down cleanly after a startup failure instead of leaving a broken process behind.
- Adding a machine now works correctly when bb Connect is not paired.
- Assistant-authored thread mentions render as navigable thread-title pills.
- The model and reasoning picker stays open so both settings can be changed together.
- Removed misleading Codex timeline errors and polished keyboard hints and queued messages.
- Source installs now repair native modules correctly when running on Node.js 26.

## 0.0.31

This release brings split views to everyone and redesigns queued messages in the composer.

### Features

- Split views are now available: arrange up to eight chats side by side, drag threads in from the sidebar, and move between panes with keyboard shortcuts.
- Queued messages in the composer got a redesign: a compact drawer that scales to long queues, with fullscreen editing.

### Improvements

- New compact composer on mobile.
- Sidebar sections are unified and drag-reorderable, with drag-to-pin; archived threads moved into Settings.
- Usage limits now show which account email each provider is signed in with, and Cursor usage limits are now supported.

### Experiments

- New Tasks plugin: Linear-style task tracking with agent dispatch — assign agents to tasks, follow their progress in comments, and attach files and GitHub PRs.
- Official plugins are now bundled with the app and update alongside it.
- New Workflows plugin renders live multi-agent workflow runs in chat, across providers.
- Docs gained table editing, easier file management, and a pull/push-based CLI.

### Fixes and polish

- Fixed Claude model fallbacks not being surfaced immediately.
- Fixed `bb secret request` destinations in multi-machine setups.
- Fixed desktop light/dark switching when following the system theme.
- Fixed scrolling of long agent questions and sidebar safe-area coverage on mobile.
- Fixed a performance issue with animations.
- Improved bb Connect reliability.
- Worktree setup now runs with your resolved shell PATH.

## 0.0.30

This release introduces multi-machine workflows and bb Connect, adds more ways to customize how bb works, and gives you clearer visibility into what agents are doing.

### Work across threads and machines

- Multi-machine support lets you add computers to bb and choose which machine runs each task.
- bb Connect lets you securely access bb from other devices and share previews or local servers from any enrolled machine.

### New features

- Custom instructions now have a dedicated Settings editor and are automatically included in future agent turns.
- Agents can securely request API keys and other credentials without exposing their values in the conversation or transcript.

### Faster navigation and more control

- Customize, disable, or reset keyboard shortcuts from Settings → Keyboard.
- Shortcut hints appear contextually and can be delayed or hidden entirely.
- Sidebar organization and sorting now live in one streamlined display menu, including a new By machine view when multi-machine mode is enabled.
- Thread groups are now called Sections consistently across the app, CLI, and SDK; existing group assignments and sidebar preferences migrate automatically.
- Provider settings can disable native Codex or Claude Code subagents, along with Claude Code's Workflow tool.

### Clearer agent activity

- Codex subagents now appear as nested delegations, and Claude Code child threads remain visibly active while their subagents run.
- Background command activity is shown directly in the sidebar.
- Skills and slash-command autocomplete are more consistent across local and remote sessions.

### Experiments

- Split views let you arrange up to four chats in one workspace. Drag threads from the sidebar, resize and rearrange panes, or use keyboard shortcuts to move between them.
- The new plugin ecosystem includes the BB Official catalog, compatibility-aware updates, richer chat and panel experiences, plugin themes, and consistent icons throughout bb.
- Install Docs for filesystem-backed documents with folders, images, Markdown editing, and HTML previews in an editable side panel.
- Install Memory to carry durable global or project-specific context across Codex and Claude Code.

### Fixes and polish

- Fixed microphone input in signed macOS desktop builds.
- Fixed app and Settings navigation resetting as you move between pages and threads.
- Fixed subagent token usage inflating the parent thread's context report.
- Local images now render in assistant Markdown, queued prompts preserve formatting, and file previews refresh reliably.
- Improved narrow and short thread layouts, including the composer, Docs sidebar, split indicators, and inactive-pane contrast.
- Sped up production startup when running bb from source.
- Refined plugin icons, theme behavior, menu alignment, and sidebar drag interactions throughout the app.

## 0.0.29

This release expands agent and model support, introduces a redesigned Settings experience, and includes workflow improvements and reliability fixes across bb.

### More agents, models, and skills

- Added support for Grok Build and Hermes Agent.
- Codex now supports 5.6-Sol, Terra, and Luna.
- Skills and `/` autocomplete now work across Pi and ACP providers, including OpenCode, omp, Grok, Hermes, Cursor, and custom ACP agents.
- Side chats can now use a different model, reasoning level, or service tier while remaining safely read-only.

### Redesigned Settings

- Settings now uses dedicated pages with sidebar navigation.
- Choose which microphone bb uses for voice input.
- Manually check for updates from Settings → Updates.
- On macOS, enable Caffeinate to keep the machine awake while bb is running.
- Discord and GitHub links now live under Settings → Community.

### Workflow improvements

- Right-click local file links to open them in a specific editor, choose a preview, or copy the file name or path.
- Queued messages now render mention pills correctly.
- `bb thread archive` now also archives child threads and side chats.
- `bb thread wait` now waits up to 20 minutes by default, better matching real agent workloads.
- Agent shells more reliably use the correct workspace-managed `bb` CLI.

### Fixes and polish

- Fixed the app becoming unresponsive after creating, renaming, or removing a section from a sidebar menu.
- Fixed manually marked unread threads remaining unread after reopening.
- Fixed sidebar alignment in macOS fullscreen mode.
- Fixed clipped focus rings in the composer toolbar.
- Simplified thread-row cursors and removed the terminal-count badge from the right-panel toggle.
- Renamed the sidebar feedback action to “Report a bug.”

### Experiments

New experiment to let you connect to bb from other computers.
