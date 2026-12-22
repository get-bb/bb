# CLI, input, agents, and AI services

### bb.cli — an agent-facing `bb` subcommand

One top-level command per plugin; a second `register` in one factory
execution is rejected.
Users and agents run `bb <name> …` like any core command; the bb CLI
proxies it to the server, where `run` executes. Core collisions log an
activation warning and appear in `bb plugin list` as `bb plugin run <id>`.

```ts
bb.cli.register({
  name: "weather", // lowercase [a-z0-9-]+; core collisions use bb plugin run <id>
  summary: "Weather lookups",
  commands: [
    // help/skill metadata only; parsing argv is yours
    {
      name: "today",
      summary: "Today's weather",
      usage: "bb weather today <city>",
    },
  ],
  async run(argv, ctx) {
    // argv EXCLUDES the command name: `bb weather today sf` → argv = ["today", "sf"]
    // ctx: { cwd?, threadId?, projectId?, signal }
    return { exitCode: 0, stdout: "sunny" }; // { exitCode, stdout?, stderr? }
  },
});
```

Prefer declaring the command instead of parsing `argv` by hand.
`defineCli` builds the same registration from a spec and gives
every command the behavior agents rely on: `--help` at every level with exit
0, `unknown option '--x' (Did you mean --y?)`, every missing required option
in one error, typed value errors, and with `--json` a
`{"ok": false, "error": {"code", "message", "hint"}}` envelope on stdout while
stderr keeps the readable text.

```ts
import { PluginCliError, cliCommand, defineCli } from "@get-bb/plugin-sdk";

bb.cli.register(
  defineCli({
    name: "weather",
    summary: "Weather lookups",
    commands: {
      today: cliCommand({
        summary: "Today's weather",
        positionals: [
          { name: "city", description: "City name", required: true },
        ],
        options: {
          units: {
            type: "enum",
            values: ["metric", "imperial"],
            default: "metric",
            aliases: ["unit"],
            description: "Units for temperatures",
          },
          timeout: {
            type: "duration",
            defaultUnit: "s",
            description: "How long to wait for the forecast service",
          },
          json: { type: "boolean", description: "Emit machine-readable JSON" },
        },
        async run(input, ctx) {
          const forecast = await lookup(
            input.positionals.city,
            input.options.units,
          );
          if (forecast === null) {
            throw new PluginCliError(
              `no forecast for ${input.positionals.city}`,
              {
                code: "forecast_not_found",
                hint: "Run `bb weather cities` to list supported cities.",
              },
            );
          }
          return { exitCode: 0, stdout: forecast };
        },
      }),
    },
  }),
);
```

Command keys are invocation paths, so `"account add"` declares
`bb weather account add`. Put every spelling an agent might guess in an
option's hidden `aliases`, state limits in each `description` because they
show in `--help`, and express "exactly one of" and "X requires Y" with
`constraints`. Set `stdin: true` on a secret-bearing string option so
callers can pipe it: the `bb` CLI reads exactly one non-empty line (at most
16 KiB) from piped stdin for `--<name>-stdin` and passes it to the plugin as
`--<name> <value>`, keeping the value out of process arguments. Keep a
required ID strict, but when `ctx.projectId` or
`ctx.threadId` holds the value, throw an `PluginCliError` whose `hint`
prints the exact flag to add. Any other error a command throws exits 1 with
`bb <name> failed: <message>` on stderr and, under `--json`, the core
`{ "ok": false, "error": { "code": "command_failed", "message" } }`
envelope on stdout; its stack goes to `bb plugin logs <id>`. Do not wrap
commands to convert errors yourself. A registration built this way sets
`rendersHelp`, so `bb weather today --help` reaches the plugin and
prints its full option help; a hand-written `run` leaves that unset and the
`bb` CLI answers `--help` from the `commands[].usage` line without calling
the plugin.

Agents discover plugin commands through the server-generated
`plugin-commands` skill, which lists each command's `summary` and the
`commands` usage lines — fill both in. Combined stdout and stderr must fit
`PLUGIN_CLI_OUTPUT_MAX_BYTES` from `@get-bb/plugin-sdk` (33,554,432 UTF-8 bytes, 32 MiB).
The host rejects a larger result atomically as `plugin_cli_output_too_large`;
it never clips it. Page growing collections, cap verbose fields, and use
file/streaming commands for large content. Caveat: under the folder
sandbox (Accept Edits / Approve for me), Claude's macOS sandbox permits
loopback, so `bb` CLI calls (including plugin commands) work sandboxed;
Linux and other provider sandboxes may still block loopback, in which case
those calls need escalation approval.

**Multi-machine rule: `run` executes on the server, so a path argument names
a file on the INVOKING machine, not on `run`'s filesystem.** Never open a
`ctx.cwd`-relative or user-supplied path with `node:fs` — on an enrolled
remote machine that silently reads or writes the wrong host's disk. Instead
resolve the invoking host (`ctx.threadId` → `bb.sdk.threads.get` →
`environmentId` → `bb.sdk.environments.get(...).hostId`, with an explicit
`--machine`-style flag as the no-thread escape hatch) and do all such file I/O
through `bb.sdk.files` with that `hostId`. An omitted SDK `hostId` targets the
server machine (`primaryHostId`), which can be an enrolled remote machine. Reference
implementations: the docs plugin's pull/push sync and the
tasks plugin's attachment commands. `node:fs` remains correct for genuinely
server-local data such as files under the plugin's own data directory.

### bb.ui.requestInput — show a form in the thread composer

Use `bb.ui.requestInput({ threadId, rendererId, title, payload, timeoutMs? },
{ signal? })` for sensitive or structured user input. Pair `rendererId` with a
frontend `pendingInteraction` slot. The promise resolves to
`{ outcome: "submitted", value }` or `{ outcome: "cancelled", reason }`.
Payloads and responses are JSON values capped at 64 KiB. `timeoutMs` defaults
to ten minutes and is capped at seven days.
The form's `cancel` prop does what Cancel on bb's own question form does: it
cancels the request (a provider's request stops the turn instead), in the
thread's composer and in a parent's Active child threads card alike.

Two optional fields control the form's timeline row:

- `presentation: PluginRowPresentation` sets labels, icon, and styling.
  Defaults are "Waiting for <title>" / "Submitted <title>" and the plugin's
  branding glyph.
- `describeSubmission(value)` returns a `PluginInteractionDescription` with
  optional `title`, Markdown `detail`, and `payload`. The payload goes to the
  plugin's `experimental_timelineRenderer` for `"<pluginId>/<rendererId>"`.
  Only this description is saved as submission history; omit secrets.
  The callback runs once per submission, never on cancellation. If it throws
  or exceeds two seconds, the row keeps its completed label.

Inside a tool's `execute`, opening a form returns a waiting notice to the
agent while the plugin continues awaiting the answer. BB delivers the tool's
eventual result separately: success resumes an active or idle agent; errors
only reach an active agent. If the plugin is reloaded, updated or disabled
first, or bb shuts down, BB ignores the tool's result and tells the agent,
active or idle, that the call failed and can be made again. After a shutdown,
that notice reaches the agent when bb starts again.

Pass `ctx.signal` to cancel the form with its caller. For CLI commands,
disconnection cancels it. For tools, request cancellation aborts the signal
until a form opens; afterward, only thread stop/delete or plugin disposal
aborts it. For tools that never open a form, request cancellation still aborts
`ctx.signal`.

### bb.agents — native tools and conditional session configuration

To give agents standing knowledge (conventions, workflows), ship a
`skills/` directory. For schema'd capabilities, register a native tool.
For a short instruction block that must reflect live plugin state (e.g. "the
user is viewing bb remotely — share tunnel URLs"), use
`contributeInstructions`:

```ts
import { z } from "zod"; // runtime import — declare zod as a plugin dependency
bb.agents.registerTool({
  name: "docs_search", // [a-zA-Z0-9_-]+, unique ACROSS plugins
  description: "Search the bundled docs.",
  instructions: "Prefer docs_search over guessing conventions.", // optional, appended to thread instructions
  presentation: {
    label: {
      pending: "Searching bundled docs",
      completed: "Searched bundled docs",
    },
  },
  parameters: z.object({ query: z.string().min(1) }),
  async execute({ query }, { threadId, projectId, callId, signal }) {
    // callId: the id of this call's timeline row (see experimental_timelineRenderer)
    return excerpts.join("\n"); // or { content: [{ type: "text", text }], isError? }
  },
});

// All tools and manifest skills are static registrations. configure() only
// selects this plugin's own ids when BB resolves a thread/session config.
bb.agents.configure((context) => ({
  tools: context.provider.id === "codex" ? ["docs_search"] : [],
  skills: context.project.kind === "standard" ? ["repo-conventions"] : [],
  instructions: `Docs selection resolved for ${context.project.name}.`,
}));

// Return null to contribute nothing for that resolution.
bb.agents.contributeInstructions(({ threadId, projectId }) => {
  if (!shouldAdviseRemoteUrls()) return null;
  return "The user is viewing bb remotely — share tunnel URLs, not localhost.";
});
```

`parameters` is a zod schema (zod 4; validated per call — bad model args
become a tool error, not a plugin crash) or a plain JSON-schema object
(execute then receives raw `unknown`). Name collisions: within one factory
execution duplicate registrations are rejected; across plugins the earlier
plugin wins and yours is dropped with the reason in your status detail.

`presentation` is optional: `label` supplies static, concise titles for the
pending and completed states (each limited to 80 characters; a longer label
rejects the registration), `icon` a host glyph name or one of this plugin's
declared icons as `{ glyph: "<pluginId>/<name>" }` (see
`bb.branding.experimental_icons` in quickstart.md; another plugin's id or an
undeclared name rejects the registration), `suppress` collapses low-value rows
by default, and `tint` accents the row per theme. BB stamps it on every call's
timeline row, whichever provider runs the thread; it needs no frontend bundle.
Without it, and in any state with no label — error, interrupted, or awaiting
approval — rows use BB's standard `Running tool …` / `Ran tool …` wording and
the plugin's branding glyph.

`experimental_alwaysListed: true` keeps a tool in the agent's tool list on
agents that keep only part of a long list (Antigravity). There bb lists marked
tools directly, while they fit a 16 KB budget, and serves every other tool
through `bb_search_tools` and `bb_call_tool`, so unmarked tools still work but
need a search first. Mark only tools the agent must reach without searching,
such as a question tool. Other agents list every tool either way.

`configure` and `contributeInstructions` are synchronous, may each be
registered once per factory execution, and run whenever BB resolves a
thread's configuration (`thread.start` and `turn.submit`), so keep them fast.
Prefer `skills/` for standing knowledge. Resolved tools and instructions take
effect only when the provider session is next constructed; BB never
hot-mutates a running session. A busy environment keeps its current staged
skill catalog until a safe relaunch. Side chats also run both callbacks.

`configure`'s context has required, plain-data `thread`, `project`,
`environment`, `host`, and `provider` objects. The `provider` object includes
`id`, `model`, and declared capabilities. The `origin` object has `kind` and
`pluginId`; genuinely absent values are `null`, not omitted. A side chat has
`origin: { kind: "fork", pluginId: "side-chat" }`; `contributeInstructions`
gets only `threadId` and `projectId`, so use `configure` when a contribution
must recognize side chats. `context.pluginMetadata` is described in
backend-sdk.md. `tools` names and `skills` frontmatter names may select only
this plugin's static registrations. A `tools` entry may instead be
`{ name, parameters }` to override the parameter schema advertised to the
provider for that resolution only — `parameters` must be a JSON-serializable
JSON-schema object with root `type: "object"`, at most 128 KiB serialized, and
should only narrow what the registered schema accepts, since execution-side
validation still runs the registered parameters. Unknown or duplicate ids,
malformed output, an invalid override, more than 256 ids in either array, or a
throwing callback fail closed for that plugin only.

Instruction ordering is standard BB instructions, selected tools' static
snippets, `contributeInstructions` output, `configure` dynamic instructions,
data-dir user instructions, then folder instructions. Tool snippets above
4096 characters reject the registration; each `contributeInstructions` and
`configure` result is truncated to 32768 characters, and a throwing
`contributeInstructions` is logged and contributes nothing.

#### Workspace sources (experimental, SDK 0.6.330+)

Register `bb.agents.experimental_contributeWorkspaceSources` once to add
instructions and read-only project skill directories. The Next entry uses
`ctx.on("agent/workspaceSources", handler)` with the same callback.

```ts
bb.agents.experimental_contributeWorkspaceSources(
  ({ additionalWorkspaceFolders, session }) => {
    if (!additionalWorkspaceFolders.length) return null;
    const skillRoots = additionalWorkspaceFolders.map((folderPath) => ({
      folderPath,
      relativePath: ".agents/skills",
    }));
    return session
      ? { skillRoots, instructions: "Test each changed project." }
      : { skillRoots };
  },
);
```

The callback can be async. Use `hostId` with `bb.sdk.files.read` to read
instructions from a trusted folder. Use the supplied `workspacePath` or one
of the additional paths as `folderPath`. They reflect the selected worktrees.
The command picker and Skills queries use `session: null` and fall back to
the project checkout before the environment is ready. Avoid querying those
catalogs inside the callback. On thread start and turn submission, `session`
has the thread and provider IDs. bb waits for each plugin and reports
invalid results, exceptions and timeouts (10 seconds). Limit instructions
to 32,768 characters. Return null to opt out.

#### MCP servers for agent sessions (experimental)

A plugin that serves MCP over HTTP, or knows of a server that does, can add it
to agent sessions with `bb.agents.experimental_contributeMcpServers`. The
agent's own MCP client then connects to it, so tools, resources, prompts and
the agent's own approval flow work as they do for a server the user configured
by hand:

```ts
bb.http.route("POST", "/mcp", serveMcp, { auth: "local" });

bb.agents.experimental_contributeMcpServers((context) => {
  if (context.provider.id === "pi") return null; // nothing for this session
  return [
    {
      name: "docs", // [a-zA-Z0-9_-]{1,64}; Claude Code names tools mcp__docs__<tool>
      route: "/mcp", // one of this plugin's own bb.http.route paths
      headers: { "x-docs-token": tokenFor(context.thread.id) },
    },
    // or a server elsewhere: { name: "search", url: "https://mcp.example.com/mcp" }
  ];
});
```

Each server has exactly one of `route` and `url`. With `route`, bb builds the
address the agent's machine uses to reach this plugin's route (a query string
is kept, so `"/mcp?view=one"` works); the path must already be registered
with `bb.http.route` when the callback runs. On a remote machine the request
arrives through that machine's authenticated connection to the server, so it
passes `auth: "local"`; bb sets `Authorization` and `Host` on the way, and a
`route` server may not set them. On bb's own machine (a host daemon that
shares the server's data directory) the agent gets
`Authorization: Bearer ${BB_LOCAL_ACCESS_TOKEN}` and the server's local access
key in its environment as `BB_LOCAL_ACCESS_TOKEN`, never in its MCP config.
Claude Code expands the reference, and Codex reads the variable with
`bearer_token_env_var` and keeps it out of its tool shells. The request then
arrives as the owner and passes `auth: "local"` also when Require sign-in is on.
An agent that sends the reference as written reaches the route unsigned, which
passes only while sign-in is optional. A `url` is an absolute `http` or
`https` address without credentials, used as written, and may carry any header.

The callback gets the context `configure` gets, is synchronous, may be
registered once per factory execution, and runs where `configure` runs. The
result takes effect when the provider session is next constructed, and a
running session keeps the servers and headers it started with: a credential
in a header must outlive the session, and bb does not store it. Return the
same value for the same thread while nothing changed, because Claude Code
restarts a session whose servers differ when the thread is next resumed.

Who gets them: Claude Code, Codex, and ACP agents that declare HTTP MCP
support. Pi and bb harness take no MCP servers, and neither does an ACP agent
without that support; a provider whose agent runs inside the bb server is
never asked. Give those agents a native tool or a CLI command instead, and use
`context.provider.id` to leave out a provider you serve another way.

Limits: at most 16 servers; unknown fields are refused; at most 32 headers of
at most 8192 characters each. A throw or a malformed result contributes
nothing for that resolution and is logged against the plugin. A name another
plugin (earlier by plugin id) already contributed is dropped and logged, and
so is the name bb uses for its own tool server (`bb-bridge`). In an ACP agent
a contributed server wins over a server of the same name in the folder's
`.mcp.json`. Test with
`harness.behavior.experimental_resolveMcpServers(context)` from
`@get-bb/plugin-sdk/testing`, which returns what the server would send to a
machine.

### bb.experimental_aiServices — titles, commit messages, and voice

bb's helper tasks are served by plugins: thread titles (branch names follow the
title), commit messages, and voice transcripts. Register plain functions in
`server.ts`. The user picks a service per task in Settings → AI services or
with `bb settings ai-services set <task> <service-id>`:

```ts
bb.experimental_aiServices.register({
  id: "acme",
  displayName: "Acme AI",
  complete: async (prompt, { signal }) => {
    const response = await fetch("https://api.acme.test/v1/chat/completions", {
      method: "POST",
      signal,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: prompt }] }),
    });
    const body = await response.json();
    return body.choices[0].message.content;
  },
  transcribe: async (audio, { signal, hint }) =>
    transcribeWithAcme(audio, hint, signal),
  status: async () =>
    apiKey ? { ready: true } : { ready: false, message: "Add an API key" },
});
```

- `complete(prompt, { signal })` returns the model's text. bb writes the
  prompt and cleans the reply (think blocks, quotes, labels, extra lines), so
  return the text as-is. Declared services appear for titles and commits.
- `transcribe(audio: File, { signal, hint })` returns a transcript. `hint` is
  vocabulary text or `null`. Declared services appear for voice input.
- `status()` is optional. Its message shows beside the service in the picker.
  A service that is not ready is skipped by Automatic and hides the
  microphone. bb caches the result for about 10 seconds.
- The plugin owns everything behind the function: model, API, retries. Failure
  is a rejected promise. bb aborts `signal` after 5 seconds for text and 10
  seconds for voice.
- The functions run in the server process. To use host-local state (a login
  file, a local model), call your own `bb.host` entry through
  `bb.hosts.experimental_client`, as the Codex plugin does.
- Automatic tries bb cloud first, then other compatible registered services
  by plugin id and service id in lexicographic order. Third-party services
  participate automatically; explicit selection uses only that service.
- bb identifies a service by plugin id and service id, so ids only need to be
  unique within your plugin; registering one id twice fails your plugin's
  load. `automatic` and `off` are reserved.

### bb.experimental_experiment — gate a plugin on a bb experiment

`bb.experimental_experiment(key)` returns whether the bb experiment `key` is on
(Settings → Experiments, or `bb settings experiment <key>`). A key this bb does
not know is `false`. Read it in the factory and register nothing while it is
off:

```ts
export default function plugin(bb: BbPluginApi) {
  if (!bb.experimental_experiment("myFeature")) return;
  bb.cli.register({ name: "my-feature", summary: "...", run: async () => "" });
}
```

bb remembers each key a plugin's factory read and reloads the plugin when that
value changes, so the plugin needs no listener and the change takes effect
without a restart. Experimental: see `docs/api_to_audit.md`.
