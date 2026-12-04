# Do Code

Do Code's backend (`../../do-code/`) as a bb box app. The platform starts it, signs people in,
and calls it with a caller token; Do Code decides the rest as it always has.

- `app.json`: the backend's start command, the settings it is given (`DOCODE_*`, the model keys),
  ten seconds to drain when it is stopped, and three open routes:
  `/pages` and `/uploads`, both read across origins, `/uploads` taking a message's file of up to
  25 MB (see "Links"), and `/connectors`, where a service sends a person back after they sign in
  to it for a connector (see "Connectors"). It uses every public API in the workspace (`"*"`,
  beside the two it names, which stay dependencies), so that a thread's token reaches an app
  deployed a moment ago (see "The bb box from a thread").
- `api.json`: the catalog (`app.bb.docode`), made from Do Code's contracts by `pnpm build`
  (`scripts/catalog.ts`, `src/catalog.ts`). Every operation is private: they are shaped for Do
  Code's own page, which this app serves. `src/api.ts` lists which of Do Code's operations are
  served so far; the page refuses the others itself, saying "This is not available here yet."
  What only the owner may change (the server's settings, usage limits) is in the `admin`
  permission, "Owner only: change what everyone shares", which the platform refuses to a member
  with `403` and those words.
- `src/main.ts`: one handler for every operation. The member the platform vouched for becomes Do
  Code's caller; a thread's events go out on the `thread` topic, keyed by its id, and what one
  member's open pages are told about the threads on the `member` topic, keyed by their id. Who
  may follow a thread is asked of Do Code each time (`keys: "ask"`). It publishes at once: the
  platform holds what is published before it routes calls to the backend. It follows who is
  removed from a cursor kept in its data folder (`removals-cursor`), and stops their work and
  their sessions at once. Sign-ins are sealed, and links
  signed, under a key derived from the app's own secret (`appSecret()`), which the platform keeps
  apart from the data folder.
- `dist/`: the page, Do Code's web app (`../../do-code/apps/web`), built by `pnpm build` for
  `/apps/do-code/` and copied here without its source maps (`scripts/frontend.ts`). Not kept in
  git.

It runs Do Code's TypeScript as it is, with `node --experimental-transform-types`.

## The page's way in

A page subscribes, then reads: it subscribes to `thread/<id>`, then calls `threads.state`. A
frame's handler is not told an event's platform `position`, so every item on a thread's topic
carries where it stands, `at: { generation, seq }`, numbered by the backend, and `threads.state`
says the mark it is as of. The page places each item with `placeThreadItem` (in
`@do-code/protocol`): one the state holds is skipped, the next is applied, and a gap, a new
generation or a `{ "type": "reread" }` (an event too large to publish, or one that could not be)
reads `threads.state` again (`do-code/packages/client/src/page/topics.ts`). A read answered
`Unavailable` (the thread's publisher is starting) is made again in a moment. The member's topic
says `reread` when events for a person were dropped: the page lists the threads again.

A frame has no storage of its own, so what the page kept in `localStorage` (drafts, the prompt
stash, its own settings and layout) it keeps here: `users.kept` reads every key of the person's
(or those named), and `users.keep` writes one string, or forgets it with `null`. The last write
wins, as in `localStorage`. Each write is numbered (`revision`, rising for each person) and told
to that person's own pages on their `member` topic as `{ "type": "live", "name": "users.kept",
"value": { "key", "revision" } }`, so another page of theirs reads the key again; the page that
wrote it knows its number. At most 256 KB a value, 4 MB and 500 keys a person; a member the
platform removed loses theirs.

Whether the backend is there is the platform's to say: it tells the page when the backend stopped
and when it is running again. A backend that starts again publishes `reread` on each thread's
topic, and the page reads the thread whole.

**Upgrading from before round 3's platform:** Do Code no longer makes or reads
`<data>/apps/do-code/auth-secret`. Delete it; model sign-ins sealed under it cannot be opened
under the new key, so the server's owner and each member sign in to their model provider again.

## Links

What a page shows by a link (a picture of a message, a thread's file, an upload, a visual or a
panel an agent made) and the place a file's bytes are posted to are Do Code's own signed links,
served on the app's open routes with no session: `<BB_OPEN_URL>/pages/<kind>/<thread>/<id>?u=&e=&s=`
from `pages.link` and `pages.panels`, `<BB_OPEN_URL>/uploads/<id>?u=&n=&e=&s=` from
`uploads.place`. Each is signed for one person and one thing with the backend's key (from the
app's secret). A link to read lasts 15 minutes and what it names is read as that
person again each time, so it stops when they may no longer read it (taken out of the thread, or
of the workspace); a place to upload to lasts 10 minutes, for at most the size that was asked.
Without a good signature, for anything that is not there or not theirs, and for any other method,
the answer is the same: 404, "There is nothing here."

Both routes say `crossOrigin`, so the page's frame, whose origin is opaque, reads their answers
and posts to them as Do Code's page always did: by XHR, with the file's type and its progress,
after the platform answers the preflight itself. `/uploads` takes a body of up to 25 MB, a
message's file's limit; `uploads.place` refuses a larger file in words ("That file is larger than
25 MB, the most a message's file may be."). The place keeps the type it was asked with, whatever
the post says. The message names the upload (`files`); pictures still travel inside
`threads.send` (`images`), read back with `uploads.read`.

What is served runs in no origin of the platform's: the platform puts a sandbox
`Content-Security-Policy` and `nosniff` on every answer of an open route, and Do Code's own policy
on a file is `default-src 'none'; sandbox`. Only pictures, video and sound are shown inline; any
other file, SVG and HTML included, is a download.

## Connectors

A connector is a remote MCP server whose tools every thread's agent has (the carried plugin,
`do-code/plugins/connectors/`). They are the server's (`stores/server.sqlite`): every member
sees them in Settings, Skills and connectors, and every thread uses them, as whoever signed in
or with the token that was given; only the owner adds, connects again, turns off and removes
one, by hand or by her agent (a member's agent says so and changes nothing). A token, or the
grant a sign-in gives, is kept in the server's store and never shown to anyone or to the agent.
An address on a private network (loopback, a LAN, a tailnet) is refused unless the server is
started with `DOCODE_ALLOW_PRIVATE_HOSTS=1`.

A service that signs people in is given the address `<BB_OPEN_URL>/connectors/callback` to send
them back to. That open route checks nobody and finishes nothing: with the service's `code` and
`state` it answers `303` to `/a/do-code/settings/skills?connector_code=&connector_state=`, and
the page, now as the person signed in to bb box, finishes the sign-in with
`connectors.authorize`. The store takes it only from the person who started that sign-in, only
with the state it is waiting for, and only once. A service that answers with an error is sent on
with its name (`connector_error`); anything else is `400`.

## The bb box from a thread

`src/box.ts`, one more plugin beside the carried ones. Every command a thread's agent runs on a
computer is given, through the credentials plugin's `credentials.source` (which the machines
plugin puts in each command's environment, and whose values it masks in what comes back):

| Variable                                                         | What                                                                                                          | Where                           |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| `BB_BOX_URL`                                                     | The box's public address (`BB_PUBLIC_URL`)                                                                    | Every computer                  |
| `BB_BOX_WORKSPACE`                                               | The workspace's id                                                                                            | Every computer                  |
| `BB_BOX_TOKEN`                                                   | A token that acts as the thread's person (`POST /bb/token`, label `thread <id>`)                              | A computer of that person's own |
| `GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_<n>`, `GIT_CONFIG_VALUE_<n>` | `http.<BB_BOX_URL>/git/.extraHeader` = `Authorization: Bearer <token>`, added after the command's own entries | Where the token is              |

The thread's person is its creator, the one it acts as (a sub-thread and a schedule's run are
their parent's creator's). A computer is theirs when Machines says they own it; the server's
computer is the owner's. On one someone else shared with them, other people's programs could
read a command's environment, so the token and git's entries are not given there.

A token is asked for at a thread's first command on such a computer and given again while more
than half its hour is left; then a new one is asked for, and the old one stays masked until it
ends. They are kept in memory: after a restart a thread asks anew. When a thread is deleted or
archived, every token with its label is revoked (`POST /bb/token/revoke`); a thread brought back
asks anew. The model sees `‹BB_BOX_TOKEN›` wherever one would be printed, in a command's output
and in any tool's result. A command that prints it in another shape (base64) gets past the mask.

The plugin also ships the skill `bb-box` (`skills.source`), offered in every thread on a computer
that runs real programs: the three variables, what may be called (`apis`), how to call an
operation, and the guide the box serves, which says how to write and deploy an app and is to be
read first. It says what to tell the person when there is no token, and never asks for one.

### The box's own tools

The same plugin connects every thread to the box's MCP server (`src/box-tools.ts`), so the
agent has the box's three tools from its first turn, as `box_list_apis`, `box_describe_api` and
`box_call_operation`, with the server's own descriptions and its instructions as the prompt
section `bb-box` (the tools' names in them changed to these). It is not a connector: nobody adds,
signs in to or removes it, and Settings' connectors do not list it.

Do Code's backend reaches it on the platform's loopback address (`BB_PLATFORM_URL + "/mcp"`),
not through the connectors' guarded fetch, with `Authorization: Bearer` and the thread's token
above, asked for at each request: a renewed token is the one the next request sends, and a
request refused `401` (an ended token) forgets it and is sent once more with a new one. The
token never leaves this process, so every thread has the tools, on any computer or none, a
member's on a computer shared with her included. The server's instructions and tools are asked
for once per process (by the first thread that has a message, with its token); each thread
opens its own client at its first call; each call is one `tools/call`. A refusal is the tool's
result marked as an error, with the platform's text as it is (`Forbidden: Only the owner has
...`). The work log names a call by the app and the operation (`Call Jot: add`), from the app's name
the listing gave (the call's `details.app`).

The tools answer to the workspace's tool rules as a connector's tools do: allowed unless a rule
says otherwise, and a rule set on one by name (`tool:box_call_operation`, say) holds for it alone,
so calling can ask first while listing and describing do not.

## Tests

`pnpm test` here starts a real platform (the platform's own test helpers) with this app in it:
two members and one thread, an event too large to publish, the backend killed in the middle of a
reply; threads single player (`single-player.test.ts`): every operation that changes a thread or
makes it act refused to a reader in words that name its creator, every operation on a private
thread answered to anyone else as if it were not there, a reader's own marks, and a reader who
loses a thread when it is made private, however slow the platform is to end her subscription;
the three refusals, model sign-ins (in a member's own thread her own, never another's), a
thread renamed, titled again, pinned, archived, restored, deleted, made private and shared
again, each member's own row, older messages, the queue (held, nothing in it is sent now), a
thread that settles by itself, what a page keeps across a reload, uploads (a place takes one
file, of the type signed) and links on the open routes, and what an agent makes (a visual, a
panel), a picture and a file of a message read by their links, until the reader loses the
thread or the workspace, or the link runs out; a person's own memory and skills and the
server's, the agent asking for a skill only the owner may make everyone's, usage (a member's own
threads, the owner's all of it) and the limits only the owner sets, sub-threads listed and
stopped, the search of what was said, stored credentials and GitHub, connectors (one with a
token, one that signs in through the open route, a member refused, a restart, a removal, against
a stand-in MCP server), schedules and one that
comes due while the backend is down, the answers to the agent's questions and requests for
secrets, and what keep-going has spent. A thread deploys the starter, renamed, with nothing but
the variables its commands are given, a member's thread is refused, and its token ends with it
(`deploy.test.ts`); git sends the token to the box's repositories only (`box-env.test.ts`); every
thread has the box's own tools, on any computer or none, as its person (`connect.test.ts`). Do Code's own tests are `pnpm check:do-code` at the top; the page on this backend, in
three browsers, is `do-code/apps/web/test/frame/join.test.ts`, run by `pnpm check:do-code-web`.
