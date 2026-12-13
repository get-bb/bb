---
name: sources
description: "List, add, save, pin, reorder and remove the links and files a bb thread has referenced, shown in the Sources section of the thread context card and the Info tab."
---

# Sources

Sources keeps the references a thread makes. It reads messages with the same
Markdown reader chat uses:

- Links: http(s) links in messages sent to the thread and in the agent's
  replies, including bare URLs, Markdown links, images and localhost links.
  Links in code blocks are skipped, as chat skips them.
- Files: file links, images, inline-code paths (`src/app.ts:12`) and `@`
  file mentions in messages and replies, plus attached files. Relative paths
  resolve against the thread's workspace.
- Folders: a folder link chat makes clickable, such as `[docs](docs/)`, is
  kept with a folder icon and is not limited by `autoAddFileExtensions`.
  `@` folder mentions are skipped, as chat does not link them.

Each file is bound to a machine when it is first found: the thread's
environment machine, the machine an attachment came from, or, for a thread
without an environment, the server's primary machine. That machine never
changes: the same path found on another machine is a separate source. Relative
paths in a thread without an environment are skipped. Sources checks that the file
exists once, when it is found, and again only when the thread mentions it
again; an auto-found file that was missing stays out of the list. Files open
in bb's file preview on their machine.

Sources starts tracking a thread when the plugin first sees it. Threads created
before the plugin was installed are indexed from their latest turn on, not from
the start of their history.

Settings decide what is added automatically, and apply to history too. Change
them with `bb plugin config bb--sources set <key> <value>`:

- `autoAddWebLinks` (true): add http(s) links in messages and the agent's
  replies.
- `autoAddFileLinks` (true): add local files linked, mentioned or attached in
  messages and the agent's replies.
- `autoAddWebLinkDomains` (empty): domains, one per line; only links on them
  and their subdomains are added automatically. Empty allows any domain.
- `autoAddFileExtensions` (`md`, `png`, `jpg`, `jpeg`, `gif`, `webp`,
  `svg`): extensions, one per line; only files with them are added
  automatically. Empty allows any file.
- `showSiteIcons` (true): link icons from Google's favicon service. Local,
  private, Tailscale and bb Connect hosts are never sent.

Images follow `autoAddWebLinks` or `autoAddFileLinks`, depending on whether
they point at a URL or a file.

Sources you pin, add by hand, or the agent saves show whatever the settings
say. The list shows pinned sources first, in the user's order, then the
newest. Adding a source, or the agent saving one, counts as new, so it moves to
the top of the unpinned sources even if the thread mentioned it earlier. A new
pin goes above the other pins; drag pinned rows in the app, or use
`bb sources move`, to reorder them. Removing a source hides it for good in
that thread; adding it again brings it back.

Agents can call the `save_sources` tool with `{ sources: [{ target, title? }] }`
(up to 20; a target is a URL or a file path, relative paths resolve against the
workspace) to save sources worth coming back to. It does not bring back a
source the user removed.

In the app, the + button in the Sources section adds a link or file by hand.
The menu on a link or file path in a message (right-click, or long-press on
touch screens) and the ⋯ File actions menu of a previewed file have Add to
Sources and Pin in Sources; the link's text becomes the title.

Inside a thread, commands act on that thread; elsewhere pass a thread id.

- `bb sources list [thread-id] [--json | --markdown]`: `--json` includes each
  file's `hostId`, `folder`, `fileTarget` and `exists`.
- `bb sources add <url-or-path> [--title <title>] [--pin] [--host <host-id>] [--thread <thread-id>]`:
  record a source you used, such as a page read with a tool Sources cannot see.
  `--host` puts the file on another machine. Relative file paths resolve
  against the thread's workspace, here and in `remove`, `pin`, `unpin` and
  `move`; a trailing `/` adds a folder.
- `bb sources remove <url-or-path> [--host <host-id>] [--thread <thread-id>]`
- `bb sources pin <url-or-path> [--host <host-id>] [--thread <thread-id>]` and
  `bb sources unpin <url-or-path> [--host <host-id>]`
- `bb sources move <url-or-path> (--before <other> | --after <other> | --first | --last) [--host <host-id>] [--thread <thread-id>]`:
  reorder a pinned source among the pinned ones.

`--host` names the machine of a file that the thread has on more than one
machine; without it, commands use the machine the thread opens its file links
on.

Other plugins can call the discoverable RPC methods `list`, `add`, `remove`,
`setPinned` and `movePinned` of plugin `bb--sources` through
`bb.sdk.plugins.callRpc`. All but `list` take `target`, a URL or a path, and
`hostId`, the file's machine (null for links, or for the machine the thread
opens its file links on). `add` also takes `title` and `pinned`;
`movePinned` takes `before`, the `{ target, hostId }` of the pinned source to
move above, or null for the end of the pinned sources. Each file in `list` has
`hostId`, `folder`, `fileTarget` and `exists`.
