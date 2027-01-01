# Dots for bb

An experimental, built-in TypeScript provider for talking to OpenAI Dots.
Not an OpenAI product. No enrolled computer, Codex process, Rust, or bb Harness
installation is required. Use a personal ChatGPT
account with Dots. Workspace accounts aren't supported. This experiment
uses undocumented ChatGPT messaging, voice and connector endpoints. They can change
or stop working independently of bb. Access with Codex sign-in does not
establish third-party support or permission from OpenAI.

## Try it

1. Enable **Settings → Experiments → Dots**. It's on by default for early
   adopters. It doesn't require either the Bots or bb harness experiment.
2. In **Settings → Plugins → Dots**, choose **Sign in with ChatGPT**. Only
   enter a code you requested here, on OpenAI's sign-in page. This uses the
   same pi-ai Codex OAuth library as bb harness, not its credentials. Device
   sign-in must be permitted. A successful login doesn't guarantee Dots access.
3. Select **Add to threads** next to a Dot. This can open a private DM for a
   shared Dot. bb creates a personal thread and imports the conversation.
   Opening a thread doesn't post anything. There's no Dot in the new-thread
   picker. Use **Open** here or open the thread from the sidebar.
4. Archive a thread to pause sync, and choose **Restore** to resume it.
   Turning off the experiment pauses all sync without deleting threads or
   credentials. To remove the login, disconnect before turning it off.
   Deleting the bb thread unlinks the conversation without deleting it in ChatGPT.

## Share a Dot thread

Dots run on the bb server. Their threads start in Personal. Use **Share** on
an individual thread to give viewers the imported history and ongoing sync.
Editors can also send messages using the owner's ChatGPT account. Share only
with people you trust to ask the Dot to use its connected tools: the Dot's
ChatGPT grants do not narrow to the editor's bb permissions.

The owner's agents can link and restore Dots, use voice and presence, and
manage sign-in and bb setup. Sharing a thread doesn't grant management of
the ChatGPT account, other Dots or the bb connector.

## Give a Dot access to bb

In a thread with your own active Dot, open **Info → bb access → Connect to bb**.
Opening Info alone checks status. The button turns on bb connect and the inbound
MCP server, waits for the tunnel and uses your Dots sign-in to register this
bb as a custom ChatGPT plugin. It doesn't post a message or run your Dot.
Sign in to your bb account first if the server isn't paired.

Approve only on your bb account page. Approval gives ChatGPT full control
of bb, including terminals on all its machines. If the browser blocked the
page, use **Open approval page**. ChatGPT handles the OAuth callback. The
private approval URL is not part of the connection status or conversation.

The connector API is undocumented. If automatic setup is unavailable, use
**Copy URL & open ChatGPT**. Check [Plugins](https://chatgpt.com/plugins)
for an existing bb plugin with this address before adding one. If it's missing,
choose **+ → Add custom MCP server**, name it **bb**, paste the URL and
select OAuth. Don't paste credentials into the chat.

The section disappears when Connect and MCP are online, this bb has an active
ChatGPT grant and the current ChatGPT login has an active bb OAuth link with
the bb tools. These are separate checks, not proof that a particular Dot used
a tool. To revoke access, use `bb mcp clients` and `bb mcp revoke <grant-id>`.
Disconnecting Dots doesn't revoke MCP access or turn off bb connect.

## Voice calls

In a thread with your own unpaused Dot, choose **Call** on the
right side of the header (in the thread menu in narrow panes). Allow
microphone access in a secure browser (HTTPS). A floating call card stays
open while you chat, change threads or navigate in bb. Drag the grip to
move it, or click the Dot's name to return to its thread. Changing tabs
or threads doesn't mute the microphone. Use the mic button to mute or
unmute and the red phone to hang up. Closing or reloading bb ends the call.

When ChatGPT posts the call, the thread shows its outcome and duration
(if available). The summary updates in the same bubble when it arrives.
The underlying bb events still reflect what was available at import time.

The browser exchanges audio directly with OpenAI over WebRTC. The plugin
uses your Dots login to negotiate the call and doesn't record audio or save
the connection descriptions in messages. ChatGPT may retain call data and
anything it adds to the room is subject to normal sync. No screen sharing
or bb tool access. Calls require ChatGPT voice eligibility, network access
to WebRTC, and a sign-in accepted by the Dot voice service. Text access
alone doesn't guarantee calling works.

## Dot portraits

The directory and linked threads use the Dot's ChatGPT appearance. Move the
pointer over the thread header portrait to direct its gaze, or click it for a
wave. Sidebar and Settings portraits are stills. Reduced motion disables
animation. Refresh the directory after changing a Dot's appearance.

The browser caches up to 24 validated 128×128 stills locally. Once bb has
the profile, it can show a matching still while the engine loads and skip
the engine entirely for static icons. The shimmer covers first use and
cache misses. Each key uses a digest of the appearance and the renderer
version and size, not a name or chat ID. Disconnecting in Settings clears
this browser's still cache. If persistent storage is blocked, bb can still
reuse frames in memory until you reload.

The first portrait loads about 8.5 MB of version-pinned public Orbit assets.
The bb server fetches only those files, without credentials, checks their sizes
and SHA-256 hashes, and serves them as private, cacheable binary data. The
browser runs the engine in a sandbox without same-origin or network access.
Only character appearance data and local interaction coordinates go into it,
not chat messages or sign-in data. Missing assets, unsupported profiles and
browsers without WebGL 2 use a neutral orbit icon. No renderer assets are bundled.

## Data and limitations

- Separate OAuth credentials are held in the plugin's server data directory
  (**not encrypted**, 0600 on POSIX; on Windows, protect the data directory with account permissions). Disconnect cancels the local
  sign-in, stops requests, and removes this file. It does not revoke a grant at
  OpenAI, clear backups, or erase messages already saved in bb threads.
- Text sync: bb forwards visible text from the linked thread to ChatGPT
  under the owner's account. Agents can use `bb thread tell <thread> 'message'`
  as usual. The Dot sees the `[bb message from thread:…]` label and replies
  in the Dot thread, not in the sending agent's thread. Input acceptance means
  the service acknowledged delivery. Stopping a request cannot recall a
  delivered message or cancel a Dot's remote work.
- On first link, bb pages back through all available room messages and
  imports both participants' text chronologically. Native timestamps reflect
  import time. Info shows the latest 20 messages with their original times.
  Linked threads poll for new messages from either side (about once a minute,
  faster after sending). Message IDs and request tokens prevent local echoes.
  Received images (PNG, JPEG, GIF, WebP and AVIF) appear inline. Click an
  image to open it at full size. Other files have download links. Files up
  to 20 MiB are fetched on demand through bb for viewers of the active
  linked thread. Only file metadata is saved, not file bytes or signed URLs.
  Dots carousels, lists and article previews use resolved card data and
  thumbnails from images.openai.com. Click an article to open it in the thread’s
  side panel. It shows Markdown, illustrations, simple bar charts and supported
  local controls (checklists and quantity × price calculators). For other widgets,
  use **Open in ChatGPT**. bb never runs code from a post. Other unsupported
  attachments still show a marker.
- Pick a reply option in the timeline to send it to the Dot (editors only).
  Completed pickers show the selected answer. Recent messages is read-only.
  Activity reads up to 100 automation entries where permitted; it doesn't edit them.
- ChatGPT-side owner messages appear as your own user bubbles. Reaction badges
  show the two room participants' emoji on messages from either side. The first
  import includes reactions and calls. Subsequent syncs check newly imported
  pages and the latest 20 messages for changes.
- While the thread is open, bb subscribes to ChatGPT messaging notifications
  for typing progress and refreshes. This announces foreground presence; bb
  does not mark messages read or send typing events. Only events matching
  watched rooms are used. The Dot's character and “Thinking” replace native working and tool
  rows, including failed calls, during delivery and while waiting for a reply.
  Failed turns and requests for input remain visible. After a send, bb can
  show this for up to 90 seconds without a heartbeat. ChatGPT typing
  signals take over from there. After a stop signal, it stays up until the reply arrives
  or eight seconds pass.
- No token streaming, attachment uploads, sending reactions, edits, threaded
  reply views, or guaranteed catch-up after remote deletions, a crash or API changes.
  Do not use bb's context reset to start a new ChatGPT conversation: the remote
  Dot room persists.
- API reference: [Codex TUI Dot transport](https://github.com/openai/codex/blob/cfbdbdcc4a6308425c91e70d30fca332f1bdd530/codex-rs/tui/src/dot/transport.rs).
  The client targets ChatGPT directly. It never follows HTTP redirects or
  reads Codex, browser or Harness session files. The settings panel offers
  interactive sign-in; no raw credentials are exposed to the UI.
- Chat bubbles, files, reply options, reactions and “Thinking” come from the
  built-in [Agent Chat](../agent-chat/README.md) plugin, which Dots needs.
  See [the skill](skills/dots/SKILL.md) for commands and service members.

## Verify locally

`pnpm exec turbo run typecheck test prepare:bundled --filter=bb-plugin-bb--dots`

`pnpm exec turbo run test --filter=@bb/server -- test/providers/dots.test.ts`

Tests run offline with simulated ChatGPT responses, not real account access.
