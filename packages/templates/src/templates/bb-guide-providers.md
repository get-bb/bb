---
kind: instruction
title: bb Guide — Providers
summary: Command reference for discovering providers and models.
intent: Provide complete provider command documentation for agents.
editingNotes: Keep flags accurate against the CLI implementation.
---
Provider commands

Providers are agent backends (e.g., codex, claude-code). Each supports different models.

  bb provider list [--machine <id-or-name> | --environment <id>]
                                          List available providers
  bb provider models [providerId] [--machine <id-or-name> | --environment <id>]
                     [--project <id>]
    [--selected-model <model-id>]
                                          List models for a provider

Use these before spawning threads if you are unsure which provider or model to use.
`--host` is an alias for `--machine`. Machine and environment selectors are
mutually exclusive because an environment already selects its machine. When no
selector is supplied, both commands intentionally inspect the server machine,
except that `bb provider models --project` inspects the machine new threads in
that project default to.
`bb guide threads` describes how `bb thread spawn` picks a default provider and
model.

Some providers read their models and options from the directory they run in
(Pi, and opencode's project-level agents, for example). `--environment` lists
what the provider reports in that environment's directory. `--project` lists
what it reports in the project's checkout on the chosen machine (without
`--machine`, the machine new threads in the project default to: the server
machine when it has a checkout, otherwise a persistent machine that does),
which is what a new thread in that project is offered; it cannot be combined
with
`--environment`. Other providers answer the same for every directory.

When a provider's models declare options (a mode, an on/off switch), `bb provider
models` lists them under the table with their ids, values and defaults; `--json`
carries them per model as `sessionOptions`. Choose values at creation with
`bb thread spawn --option <id>=<value>` and on an existing thread with
`bb thread options --set <id>=<value>`. A model may accept only some values
(`fixed: true` on an on/off option, or a shorter `values` list): a spawn
without `--model` starts on a model that fits the chosen options, and a spawn
whose `--model` cannot run with them is refused with the name of one that can.

Service tiers are provider-defined ids. `bb provider list --json` reports each
provider's `serviceTiers` ({id, label, description?}); `default` always means
the provider's standard tier. A model may narrow that list: `bb provider
models` shows a Service tiers column, and `--json` reports
`supportedServiceTiers` per model (absent when the provider does not report
tiers per model, in which case the model accepts every tier the provider
lists). Pass a tier id to `--service-tier`; a tier the provider does not list
is rejected.

Model lists answer from the machine's last stored list. A request for a list
more than a minute old starts a background refresh, and open model pickers
update when it changes the list. The first request after a quiet period can
therefore return a list that is hours old. A provider whose refresh keeps
failing or timing out keeps answering from its last stored list.

When no list can be served, bb provider models prints the failing provider,
the failure code, and the underlying host message on stderr, then reports the
empty catalog on stdout. The model pickers show the same underlying message
beneath their summary line.

Enabling and disabling providers

Manage agents in Settings → Providers. Install provider plugins in Settings →
Plugins.

  bb provider disable <id>
  bb provider enable <id>
  bb provider list --all

Disable hides one provider from pickers and the ordinary list and rejects new
sessions and turns. It preserves its CLI, plugin, siblings and thread history;
in-flight turns can finish. Enable also enables its supplying plugin if needed,
while preserving other providers' individual opt-outs. list --all shows the global
catalog including disabled plugins, without machine/environment selectors.
SDK: providers.catalog() and providers.setEnabled({ providerId, enabled }).
Enable restores automatic discovery, so installed-only agents again appear only
where their CLI is installed. Disabling the default clears its selection; new
threads use the next enabled provider in saved order, including in projects whose
last-used provider is disabled. Explicit or existing-thread choices never
silently switch.

Provider-native memory can be controlled on the Settings → Plugins → Codex
provider and Settings → Plugins → Claude Code provider pages, or with
`bb plugin config provider-codex set memoryEnabled false` and
`bb plugin config provider-claude-code set memoryEnabled false`. Codex memory
controls both recall (`memories.use_memories`) and future generation
(`memories.generate_memories`). Claude Code memory controls native auto-memory
reads and writes (`autoMemoryEnabled`). Both preferences default on and apply
when a provider thread is started, resumed, or forked; they do not interrupt
an active turn. These settings are separate from bb's optional Memory plugin,
an official plugin bundled with the app.

Provider-native subagents can also be disabled on those provider pages: Codex
loses its native multi-agent feature and Claude Code its native Task tool. The preferences default off and apply
when a provider thread is started, resumed, or forked; they do not modify the
provider's global configuration.

Claude Code's native Workflow tool can be disabled separately on its provider
page. This preference also defaults off and applies to newly started, resumed,
or forked provider sessions. Claude Code plugin settings (`disable1MContext`,
`chromeEnabled`, `artifactsEnabled`, `sandboxEnabled`,
`fullAccessApprovalsEnabled`, `commandDescriptionsEnabled`) are set with
`bb plugin config provider-claude-code set <key> <value>` and documented in the
claude-code-provider skill.

Automatic retries after provider overloads, server or connection errors, and
subscription-window limits come from the bundled Provider retry plugin
(`bb provider-retry status`); see `bb guide plugins`. For a manual retry of a
failed turn, use `bb thread retry`.

Grok Build (provider acp-grok, the grok CLI) is always listed. Other known ACP
agents appear automatically when their CLI is installed on the host. For
example, opencode, omp, Hermes' hermes CLI, the Antigravity CLI's agy, or fx on
PATH appears as provider acp-opencode, acp-omp, acp-hermes-agent,
acp-antigravity, or acp-fx. The acp-provider skill covers OpenCode launch settings,
OpenCode Go and Antigravity usage, and per-agent compaction support.

bb indexes the native user and project skill roots for Codex, Claude Code, Pi,
OpenCode, omp, Grok Build, and Hermes Agent. This includes compatibility
roots such as .agents/skills and .claude/skills when the provider supports them.
It also includes project ancestor roots for providers that search to the Git
repository root. Configured Pi, omp, Grok, and Hermes directories are included.
Enabled provider plugins also contribute skills to the selected provider's `/`
command menu. `bb skill list` shows the native skills of every enabled,
installed provider that declares skill roots. Each skill's providers field names
every such provider that reads its file or a byte-identical copy of it. A file
that more than one reads (for example under ~/.agents/skills), or the same skill
copied into several providers' folders, is listed once, as shared. A shared
skill that its providers load from separate copies is read-only in bb (EDITABLE
no); change each copy in its provider's skills folder.

ACP agents (acp-*), including custom agents set in the ACP providers plugin's
customAgents setting, are documented in the acp-provider skill.

Top-level customModels in the app data-dir config.json adds extra picker
entries. Each entry has a providerId (a built-in provider id or any acp-*
provider id), a model id, and an optional displayName. bb skips an invalid
entry with a warning. The entry then appears in bb provider models output and
in the model picker, but the provider must still accept the id: claude-code
and codex accept unlisted ids, while an ACP agent can reject an id it does
not know at session start. OpenCode rejects unlisted ids, so add an OpenCode
model to the OpenCode config instead. Edit the JSON and run bb-app config
refresh; there is no set/unset CLI surface. The streamerMode
General setting hides every entry from these lists; see the customization
chapter.

Use top-level sharedSkillRoots for one provider-neutral skill collection. The
user and project paths use the same relative-path rules. bb indexes these roots
as read-only sources. It then injects the selected skills into all providers.
The bb user and project roots keep higher precedence than matching shared roots.

`bb provider models` lists both primary and selected-only models reported by
the provider. Use --selected-model to discover an unprobed model's reasoning
choices; ACP probes only that model and caches the result.
Each model reports reasoningDiscovery: unknown means its choices have not been
discovered yet, and known with an empty supportedReasoningEfforts list means it
has no selectable reasoning levels. Sending never waits for discovery. When the
cached catalog lists a model without the thread's reasoning level, BB leaves
reasoning out of the provider request and the agent keeps its own setting.
