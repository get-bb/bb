---
name: prompt-library
description: "Searches prompts the user sent before and manages their starred, reusable prompts. Use when the user wants to find, reuse, save, name, or remove a prompt, or asks how the Prompts picker works."
---

# Prompt library

Off by default. Turn it on in Settings → Installed plugins or with
`bb plugin enable bb--prompt-library`.

```sh
bb prompts search [query...] [--project ID | --thread ID] [--composer new-thread|follow-up] [--partial] [--json]
bb prompts list [--json]
bb prompts star <text...> [--title "Title"] [--json]
bb prompts title <id> <title...> [--json]
bb prompts title <id> --clear [--json]
bb prompts unstar <id> [--json]
```

- `search` covers starred prompts and history, up to 20 starred and 30 recent.
  It waits for the whole history; `--partial` returns what is loaded now.
  `--composer` defaults to `follow-up` and only affects ranking.
- `list` and `title` cover starred prompts. Get an ID from `list --json`.
- Starring the same text again changes nothing and keeps its title. Rename it
  with `title`. Titles go up to 120 characters and are never part of the
  inserted text.
- History holds what the user sent, not agent messages. It stays searchable
  until the server restarts, even after a thread is deleted.
- Starred prompts keep text and mentions, not attachments.

## Read when needed

- [references/picker.md](references/picker.md): explain the picker, its
  shortcuts, or why results are ranked as they are.
- [references/rpc.md](references/rpc.md): use prompts or history from a plugin.
