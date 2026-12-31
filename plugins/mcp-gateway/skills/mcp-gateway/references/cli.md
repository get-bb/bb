# Managing connections with the CLI

`<connection>` is the short name or the ID from `list`.

## Contents

- Commands
- From inside a thread
- Local commands
- Secrets and names
- Import from another agent

## Commands

```sh
bb mcp-gateway list [--project <id> | --thread <id>] [--json]
bb mcp-gateway add <url> [--name <name>] [--slug <short name>] [--header "Name: value"]... [--bearer <token>] [--era auto|modern|legacy] [--home <project id>] [--off] [--json]
bb mcp-gateway update <connection> [--name] [--url] [--header]... [--bearer] [--clear-headers] [--era] [--home <project id>|global]
bb mcp-gateway enable|disable|remove <connection>
bb mcp-gateway access <connection> [--project <id> | --thread <id>] [--set on|off|default]
bb mcp-gateway tool <connection> <tool> on|off
bb mcp-gateway test <connection>
```

- `list --project` or `--thread` shows what is on there, and whether that was
  switched there or inherited.
- `enable` and `disable` set the default for every project. `access` switches
  one project or thread. A thread's switch wins over its project's, which wins
  over the default.
- `tool` takes the server's own tool name, without the `<connection>__` prefix,
  and applies to every agent.
- `--home <project id>` makes a connection exist in one project only, and
  `--home global` in every project. `add --off` keeps it off until a project or
  thread turns it on.
- `test` connects once and reports the server's name, protocol version, and tool
  count. It exits 1 when the server can't be reached, needs a sign-in, or runs a
  command nobody approved, and says which.
- `call` exits 1 when the tool reports an error.

## From inside a thread

When your shell has `BB_THREAD_ID`, `add`, `update`, `enable`, `remove`,
`access --set`, and `tool` show the user the same card as the tools do, and wait
for the answer. They exit 0 once applied and 1 when the user declined. If your
shell stops waiting, the card stays; check later with `list`.

- `access --set off`, `tool … off`, and `disable` need no card.
- `add --home project` or `--this-thread-only` starts the card narrower. The
  user still picks.
- `--header` and `--bearer` are refused. Use `--ask-header <name>` or
  `--ask-header "Authorization=Linear API key"`, and the user types the value
  into a masked card.

In a terminal without a thread, commands apply at once.

## Local commands

```sh
bb mcp-gateway add-command <program> [--arg <argument>]... [--machine <name>] [--cwd <dir>] [--env <NAME>]... [--name <name>]
bb mcp-gateway approve <connection> [--digest <digest>]
bb mcp-gateway update <connection> --arg … | --clear-args | --cwd <dir> | --home-dir | --env <NAME> | --clear-env | --program <p> | --machine <m>
bb mcp-gateway revoke <connection>
bb mcp-gateway logs <connection>
bb mcp-gateway set-env <connection> <NAME> --value-stdin
```

- In a terminal, `add-command` runs nothing and prints a digest. `approve` shows
  what will run and, with the digest, approves exactly that. In a thread both
  show the card.
- Any change to what runs needs a new approval.
- `revoke` stops the command and takes the approval back. `logs` hides values.
- `set-env` is for the user in their own terminal and is refused from a thread.
- bb runs at most 16 processes of local commands at once on each machine, and
  stops the one idle longest to start another. When all are busy, a start is
  refused. The user can change the limit (1-256):
  `bb plugin config bb--mcp-gateway set maxProcesses 32`.

## Secrets and names

- Header values can't be read back; `list` shows names only. `--header` and
  `--bearer` on `update` replace every stored header, so set them all again.
- `printf '%s' "$TOKEN" | bb mcp-gateway add <url> --bearer-stdin` is for the
  user in their own terminal.
- The short name is part of every tool name and can't change later. Choose it
  with `--slug`, or bb makes one from the name.
- Leave `--era` at `auto` unless a server misreports what it speaks.

## Import from another agent

1. List what there is. The scan reads Claude Code, Codex, OpenCode, and Gemini
   CLI settings, and doesn't edit them or run servers:

   ```sh
   bb mcp-gateway import [--machine <name-or-id>] [--project-path <absolute-path>] [--json]
   ```

   The machine defaults to the one running bb, or the first online one. The
   project path is on that machine.

2. Go over the names, addresses, and headers to re-enter with the user. Then run
   the same command with `--apply <key> [<key> ...]`, or `--all` if they want
   everything. Import reads the files again, and skips definitions that changed
   and addresses already connected. In a thread the user approves a card listing
   exactly those entries. In a terminal they are on for every project unless you
   pass `--home <project-id>` or `--off`.
3. Header values aren't copied. In a thread, bb asks for them in a masked card.
   In a terminal, tell the user which are missing
   (`bb mcp-gateway import --needs-values <connection> [--json]`); they enter
   them with **Enter values** in Settings → MCP connections. Never read an
   agent's file to recover a key.
4. Check with `bb mcp-gateway test <connection>`.

The originals stay as they are. Remote addresses are now reached **from the bb
server**. Local commands run only after the user approves them on first use. bb
can't import a command that uses substitutions or has a key in its arguments, or
an explicit legacy SSE endpoint. If an address contains credentials, ask for a
clean one.

Settings → MCP connections → Import does the same.
