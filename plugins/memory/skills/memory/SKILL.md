---
name: memory
description: "Searches, reads, and saves durable memories shared by future bb threads. Use when an entry in the injected memory index looks relevant, when you learn something costly to rediscover, when the user states a lasting preference or says to remember or forget something, or when a stored memory proves wrong."
---

# bb memory

bb gives each thread an index of global and current-project memories. The index
holds summaries only, so read the record before relying on one.

## Look something up

```sh
bb memory search "<query>" --scope all --json
bb memory get <id> --scope all --json
```

Read only the relevant records. A memory can be out of date: check facts that
may have changed when checking is cheap or a mistake would be costly. The user's
request and repository instructions outrank any memory.

`bb memory catalog` lists everything in scope and `bb memory history <id>` shows
a record's changes. Project scope means the CLI's current bb project.

## Decide what to save

Save without being asked when something will help a future thread and is costly
or error-prone to rediscover: conventions, architecture decisions, environments,
verified quirks and workarounds, and the user's preferences.

Never save:

- secrets, credentials, or sensitive raw data;
- guesses, or conclusions drawn only from another memory;
- task status, passing errors, logs, or large code dumps;
- anything easy to rediscover, or already in `AGENTS.md` or checked-in docs.

Use `--scope project` unless the fact clearly applies across repositories, such
as who the user is or how they like to work. When unsure, use project.

## Save

Search for the topic first. Update an existing record rather than adding one
that contradicts it.

```sh
bb memory add --scope project \
  --name <stable-kebab-name> \
  --summary "<one line that says when this matters>" \
  --details "<exact commands, evidence, scope, and caveats>" \
  --kind fact|preference|decision|procedure|episode|reference \
  --tag <tag> \
  --importance <0-100> \
  --reason "<why this helps a future thread>" \
  --json

bb memory update <id> --expected-version <version> \
  --summary "<new summary>" --details "<new details>" --reason "<what changed>" --json

bb memory forget <id> --expected-version <version> --reason "<why it no longer applies>" --json
```

Limits: summary 400 characters, details 16,000, reason 500, and 20 tags (repeat
`--tag` or separate with commas).

Say something was saved only when the command succeeded. The CLI needs loopback
access to the bb server. Claude's macOS folder sandbox allows it; Linux and
other sandboxes may ask for approval.

## Duplicate or conflicting memories

The provider's own memory may also be on. Recommend turning it off, in Settings
→ Installed plugins or with:

```sh
bb plugin config provider-claude-code set memoryEnabled false
bb plugin config provider-codex set memoryEnabled false
```

The user can edit or delete any memory in Settings → Memory.
