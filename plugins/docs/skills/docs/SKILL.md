---
name: docs
description: "Reads, edits, proposes changes to, and links documents in the user's bb Docs vaults. Use when a prompt includes a Docs mention, when the user asks to find, save, or update a plan, spec, or write-up in Docs, or when revising a pending proposal."
---

# Docs

Docs is the user's document library: named vaults of files, on the server or
another machine. Always go through `bb docs`, which finds the right machine.

## Which way to change a document

- **The user asks to update a mentioned document, or to revise a pending
  proposal**: propose the change and leave the saved file alone. See "Propose a
  change".
- **The user asks to create, save, store, or directly edit something**: pull,
  edit, push. See "Edit directly".
- **Otherwise**: read only. A mention is not a request to edit.

## Read

```sh
bb docs vaults --json
bb docs list --vault <vault-id> --json
bb docs read <path> --vault <vault-id>
```

Use paths and vault IDs exactly as returned. Paths are relative to the vault;
don't guess an absolute path or look around the vault with other tools.

A mention reaches you as a `Docs document (<vault>/<path>)` block with the
file's current contents. Use it even when the prompt only says "this" or "the
attached doc", and keep its claims separate from your own conclusions.

## Edit directly

```sh
bb docs pull plans/release-plan.md --vault personal --into ./docs-work
# edit ./docs-work/plans/release-plan.md with normal file tools
bb docs status ./docs-work --diff
bb docs push ./docs-work
```

- Pull a folder with `bb docs pull plans --folder`, or the whole vault with
  `--all`.
- `status` exits 4 when there are changes. That is success, so don't join
  `status` and `push` with `&&`.
- `pull` and `push` exit 3 when both copies changed. Merge the content by hand,
  then run it again.
- `push --dry-run --diff` previews without writing.
- Deleting a local file does nothing in the vault. Use `push --delete` only when
  the user explicitly asked to delete those paths. It keeps the pulled folder
  itself; pull its parent to remove that.
- Never edit `.bb-docs-state.json`. If it is damaged, keep the directory for
  recovery and pull into a new one.
- Local files resolve on the thread's machine. A bb harness thread has none, so
  pass `--workspace-host <machine>` to `pull`, `push`, `status`, and `propose`.
- Don't use `write`, `mkdir`, `move`, or `remove`; they are deprecated.

Write Markdown for documents and plans, and a self-contained `.html` file for a
visual or interactive report. Relative assets can sit beside it.

## Propose a change

Read the current file and proposal, write the complete new version to a local
Markdown file, then propose it:

```sh
bb docs read letter.md --vault personal --json
bb docs proposal letter.md --vault personal --json
bb docs propose letter.md --vault personal --file ./candidate.md --expected-sha256 <hash> --version <n> --json
```

- Take the hash from `read` and the version from `proposal`, even if that
  proposal was accepted or rejected. Use `--version none` only when `proposal`
  returned null. A mention already includes both.
- A conflict means the user changed something while you worked. Read again and
  merge; never retry with just a newer version.
- `bb docs proposal-update <path> --content <markdown> --version <n>` replaces
  the pending candidate.
- The user accepts or rejects it on the card. Run
  `bb docs accept|reject|undo|redo <path> --version <n>` only when they ask you
  to.

## Link a document

Refer to a document with this directive on its own line, not with a file path:

```md
::docs{vault="personal" path="plans/release-plan.md" title="Release plan"}
```

`vault` and `path` are required; `title` is a short readable name. It works for
Markdown and HTML files and shows an editable card, or the proposal with its
buttons.
