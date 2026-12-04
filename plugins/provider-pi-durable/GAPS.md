# Server agent: what is not built yet

The server agent is the provider this plugin registers: an agent that runs inside the bb server,
needs no project or machine to start, and reaches machines only through tool calls. This file is
the inventory of what it still lacks, measured against Do Code's agent, which it is modelled on.

Last updated 2026-12-04. Keep it current: move an item when its state changes, and delete it
when it ships.

## Required before this merges

| Item | State |
| --- | --- |
| A message sent while the agent is working: steer the running turn, or queue for after it | in progress |
| Pictures and files attached to a message | in progress |
| A generated thread title, from bb's own title generation | in progress |
| Sub-threads: the agent is told how to start a child thread, and is woken when it finishes | in progress |
| Tools other plugins register with `bb.agents.registerTool`, ask-user-question included | in progress |
| A first run against a real model provider (sign-in, a request, token renewal) | not done; every proof so far used a stand-in |

## Follow-ups

Agreed as later work, in rough order of value.

- **Background commands.** `bash` blocks until the command ends or times out. Do Code's agent
  can start a command, carry on, and be told when it ends. The machine side already keeps a
  command running without the server (`src/command-runner.ts`, `src/command-store.ts`), so this
  is mostly a tool and a wake.
- **Compaction at rest.** Only the threshold is ported (400,000 tokens on a window of 1M or
  more, `src/compact-at.ts`). Do Code also summarises a large thread about ten minutes after it
  goes quiet, while the provider's cache is still warm. Compaction on request is missing too.
- **Web search.** No tool for it.
- **A tool for plugins' CLI commands** (`bb <name> ...`). The `bb` tool reaches SDK methods
  only, and a plugin's CLI runs through `POST /plugins/:id/cli`, which is not one. Memory and
  MCP connectors exist in bb only as plugin CLIs, so they wait on this. Read from the 27 bundled
  plugins that register a CLI: 22 never read the working directory, 5 use it only to resolve a
  relative file path, and 9 read the calling thread or project. A tool that takes an argv and
  sends the thread and project itself would cover most of them. The file-taking commands read
  on the calling thread's host, which a server thread does not have.
- **Secrets.** `bb secret request` needs the calling thread to have a host and a working
  directory. No design yet for a thread with neither.
- **Attaching an environment to a thread.** A server thread has no diff, terminal or files
  view, and no commit, push or pull request tied to it. The environment calls are reachable
  through the `bb` tool, but nothing binds an environment to the thread.
- **Machines beyond listing.** Starting a sandbox, asking for a machine, previewing a port.
  A large piece of work of its own.
- **Timers and schedules.** None, and a timer waking a thread after a restart is unproven.
- **A to-do list** the person can see.
- **Approvals.** Full access only. `bash`, `write` and `edit` are refused on a machine capped
  below full access; the plugin enforces that cap itself, where core should.
- **Fork** of a thread.
- **Pages drawn in the conversation.** bb's inline-vis plugin is expected to be enough; nobody
  has tried it with this agent.
- **Search tools.** Only `bash` and `read`; no `find`, `grep`, `glob` or `ls` of their own.
- **Remaining restart cases.** A thread in `starting`, and a pending question, when the server
  goes down.
- **Mobile and desktop apps, macOS and Windows.** Only the web app on Linux has been looked at.
- **Deleting a conversation.** pi-durable cannot, so a deleted thread's rows stay in the
  harness file.

## Decided against

- **A watchdog for a stuck run.** Not needed for now.
- **Sign-ins per person.** One set per server is right: bb has no real multi-user mode.

## Open decisions

- Whether a script's SDK calls, and the threads an agent starts, are attributed to the thread
  and not to the plugin (a generic caller-thread header, about 30 core lines).
- The default tool mode: scripts only, as built, or scripts and direct calls.
- Whether deletes, access changes and plugin installs made from a script should ask first.
- Where the key that seals the sign-ins lives: a file beside them, as built, or the keychain.
- Whether API keys are checked when saved, and whether sign-out revokes at the provider.
- Which project skill folders are read: `.bb/skills` only, as built, or also `.claude/skills`
  and `.agents/skills`.
- The machine shown as a prefix on a command row (`bee$ command`), and missing from a file
  change row.
