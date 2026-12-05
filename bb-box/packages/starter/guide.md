<!--
The guide an agent reads before it writes an app for a bb box (packages/starter/README.md).
When the platform serves it (platform/src/box/box.ts), it fills in {{BOX_URL}} (the box's
address, no trailing slash) and {{WORKSPACE}} (the workspace's id), and takes this comment out.
A TODO in double braces, alone on its line, stands for something being built elsewhere: the
platform leaves such a line out of the guide it serves, and test/guide.test.ts lists them.
-->

# Writing an app for {{BOX_URL}}

An app on a bb box is a folder: a manifest, an API, a backend that serves the API, and a page
the shell shows in a frame. Everyone in the workspace can open it from the rail; the box signs
them in and checks every call before it reaches your code. Start from the starter, change it,
and push it to the box with git. Only the workspace's owner can install an app.

## The shape of an app

```
app.json        the manifest: id, name, how the backend starts, where the page is
icon.svg        the app's icon in the workspace rail, Home and search
api.json        the API the backend serves: operations, their schemas, permissions, errors
server.js       the backend, run by the box with Node 24
public/         the page: static files with an index.html
```

`app.json`:

```json
{
  "id": "notes",
  "name": "Notes",
  "icon": "icon.svg",
  "backend": { "start": "node server.js" },
  "frontend": { "dir": "public" },
  "api": "api.json",
  "uses": []
}
```

- `id`: unique in the workspace, lowercase letters, digits and `-`; not `box`, nor one starting
  `box-`. The app's page is at `{{BOX_URL}}/a/<id>`.
- `backend.start`: run in the app's folder, with the box's own Node first on `PATH`.
- `frontend.dir`: a folder with an `index.html`. An app may have only a backend or only a page.
- `uses`: the APIs of other apps this app calls (below). Its own API needs no entry.
- Optional: `icon` (an SVG file in the folder, for the rail), and `build` (below).

## Dependencies and builds

The box can build an app when it installs it: `build` in `app.json` is a list of command lines,
run in turn in the new version's folder, before the box checks it and starts it. With a backend
that has dependencies (a `package-lock.json` makes it `npm ci`):

```json
"build": ["npm install"]
```

With a page made by a bundler, as well (`npm ci` installs `devDependencies`; `dist/` is what
`frontend.dir` names, and is made here, not pushed):

```json
"build": ["npm ci", "npm run build"]
```

The commands run by the shell, with the box's Node and the npm beside it first on `PATH`, and an
environment of their own: none of the box's variables, no token. They have ten minutes in all.
What they print is shown as they print it (on a push, as `remote:` lines), and kept with the
version. If one fails, the version is refused with the end of what it printed, and the version
before stays live. Going back to an older version runs what was built then. Native modules
build only if the box's machine has what they need; plain JavaScript is safest. Without `build`,
what is sent is what runs: nothing is installed.

## Start from the starter

```sh
curl -sS -o starter.tgz -H "Authorization: Bearer $BB_BOX_TOKEN" \
  "{{BOX_URL}}/api/w/{{WORKSPACE}}/raw/box/starter.tgz"
mkdir my-app && tar -xzf starter.tgz -C my-app
```

It is a small Notes, finished, with no build step and nothing to install: everyone writes notes,
edits and deletes their own (the owner deletes any, after being asked), sees who wrote each and
when, and sees others' changes arrive as they happen. Its data is in SQLite. Copy its shape, its
look and its ways of doing things; its `AGENTS.md` says what each file is and how to extend it.
Rename it first: `id` and `name` in `app.json`, the API's `name` in `api.json`
(`app.local.<id>`), and that API name in `public/app.js`.

app-kit, bb box's library for apps, is inside it as single files: `vendor/app-kit.js` for the
backend and `public/vendor/app-kit-frontend.js` for the page; beside it the kit for a page's
look, `public/vendor/bb-box.css` and `public/vendor/bb-box.js` (below, "The page's look"), with
Inter, the shell's face. Do not edit them.

## The API

`api.json` is the API's catalog; the box checks every call against it.

- `name`: at least three parts of lowercase letters and digits, owner first: `app.local.notes`.
  Pages and other apps call the API by this name.
- `permissions`: named bundles, each held by every member (`"grantedTo": "member"`) or only by
  the owner (`"grantedTo": "owner"`), with a `title` the box shows when it refuses.
- `operations`, by name (`list`, `notes.add`): `kind` (`query` reads, `mutation` writes),
  `visibility` (`public`, or `private` for the app's own page and backend only), `permission`,
  `input` and `output` schemas, and `errors`, the names of the errors it may answer with.
- `topics`: what the backend publishes as it happens, for open pages to follow (below, "Live
  changes"). The starter's `changes` says each note added, edited or deleted.
- `raw` (plain HTTP routes, for files and sockets) is there too; the starter has none.

Schemas are a fixed subset of JSON Schema: `type`, `properties`, `required`, `items`, `enum`,
`const`, `oneOf`, `minimum`, `maximum`, `minLength`, `maxLength`, `$ref` to `#/$defs/...` with
`$defs` at the top of the catalog, and `description`. Anything else refuses the app.

Say what things are with `description`, a string, on the API, each permission, operation, topic
and raw route, and in schemas: people and agents read them to find what they can call, and
nothing checks a value against them.
An input may carry fields its schema does not name; they are passed on. A call's input is at
most 256 KB unless the operation says `maxInputBytes` (at most 2 MB).

An API only grows. New operations, new optional input fields, new output fields and new errors
are fine. Removing or renaming an operation or a field, changing a type, or making a field
required is a different API, with a new name: pages and apps that use the old one break.

## The backend

The box starts it with these variables, and nothing else of its own environment:

| Variable                         | What it is                                                                |
| -------------------------------- | ------------------------------------------------------------------------- |
| `PORT`                           | Listen here, on 127.0.0.1                                                 |
| `BB_DATA_DIR`                    | The app's own folder, kept across restarts and new versions               |
| `BB_APP`, `BB_WORKSPACE`         | The app's id, and the workspace                                           |
| `BB_PLATFORM_URL`, `BB_JWKS_URL` | Where it reaches the box, and the keys a call's token is checked by       |
| `BB_PUBLIC_URL`                  | The box's address as people reach it, for links                           |
| `BB_APP_TOKEN`, `BB_APP_SECRET`  | The app's own token and secret; app-kit takes them out of the environment |

app-kit does the protocol: `serve(api, handlers)` listens on `PORT`, answers the box's health
check, and checks each call's token before a handler runs. `apiOf(json)` reads `api.json` into
the shape `serve` takes. A handler gets the input, already checked against its schema, and the
caller (`id`, `name`, `email`, `role`), and returns the output. `throw new AppError(name,
message)` answers with a declared error. The box restarts a backend that exits.

Keep data in `BB_DATA_DIR`, never in the app's folder: a new version replaces the folder. Use
Node's own SQLite (`import { DatabaseSync } from "node:sqlite"`), as the starter does: one file,
changed a row at a time, with nothing to install. Its `changes` list is how the tables change
from one version to the next: each change runs once, in order, and the file counts how many it
has had; add a change at the end, never edit one that has shipped. A version older than the
data stops at start, and the box keeps the newer one live. A dependency is installed by the box's
build (above, `"build": ["npm install"]`), or sent inside the folder.

Who may do what beyond the permission (only whoever wrote a note edits it) is the backend's to
check: answer with an error the operation declares (`throw new AppError("NotYours", "Only whoever
wrote a note can edit it.")`), and the page shows its sentence.

Check that it starts before you deploy:

```sh
mkdir -p /tmp/try-data
PORT=4999 BB_APP=notes BB_JWKS_URL=http://127.0.0.1:9 BB_DATA_DIR=/tmp/try-data node server.js &
sleep 1; curl -sS http://127.0.0.1:4999/bb/health; kill $!
```

`{"ok":true}` means it is ready. A call without the box's token is answered `401`.

## The page

The shell shows the page in a sandboxed frame at `/apps/<id>/`, with an origin of its own that
can reach nothing of the box's. So:

- `const bb = await connect()` (from `vendor/app-kit-frontend.js`) gets who is signed in
  (`bb.me`) and a token from the shell; `bb.api("app.local.notes").call("list", {})` calls an
  operation. A refusal rejects with an error whose `name` and `message` say why.
- Nothing is kept in the browser: no cookies, `localStorage`, IndexedDB or service worker.
- Files load by relative paths. Keep the route in memory and tell the shell with
  `bb.navigate("/path")`; follow `bb.onNavigate` for back and forward. Never
  `history.pushState`.
- Draw light or dark as the shell does: `bb.onTheme`. `bb-box.css` follows `data-theme` on
  `<html>`, as the starter sets it: first in a script in `index.html`'s `<head>`, from the
  `bb-theme` the shell puts on the frame's address, so the first paint is already right; keep it.
- `bb.open("other-app", "/path")` shows another app; `bb.members()` lists the workspace.

### Live changes

A shared app shows what others do without being loaded again. The backend publishes each change
on a topic its `api.json` declares, as it makes it:

```js
await publish(api, "changes", undefined, { type: "added", note });
```

The page subscribes first and reads second, so that nothing done in between is missed; events
that arrive before the list has are applied after it, in order. When events were missed (the
platform started again), `onGone` reads the whole list again:

```js
await notes.subscribe("changes", undefined, (event) => apply(event), {
  onGone: read,
});
await read();
```

An event says the whole new state of one thing (the note as it is now, or the id of the one
deleted), so applying it twice does no harm.

### The page's look

`bb-box.css` draws the page as the shell draws its own (Settings), in light, in dark and on a
phone. Use its classes, and write no CSS of your own for what they cover: no `<style>`, no
`style=`, no colours.

| For          | Classes                                                                                                                                                   |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The page     | `bb-sheet` on `<main>`, `bb-page` inside it; `bb-head` round the `<h1>` and the line under it; `bb-section` round an `<h2>` head and its groups           |
| A list       | `bb-group` (a `<ul>`) of `bb-row`s: `bb-row-text` on the left (`bb-row-title`, then lines), `bb-row-end` with the row's buttons on the right              |
| Words        | `bb-muted`; `bb-small` for who and when, and hints; `bb-text` for what a person wrote, its line breaks kept                                               |
| Fields       | `bb-field` round a `<label>`, a `bb-small` hint, the control and its `bb-refusal`; `<input>`, `<select>`, `<textarea>` (it grows as it fills); `bb-check` |
| Buttons      | `<button>` is a quiet tint; `bb-primary` the main thing to do; `bb-quiet` a row's actions and Cancel; `bb-danger` what cannot be undone                   |
| A form's end | `bb-actions`: its buttons on the right, what was refused on the left                                                                                      |
| States       | `bb-empty` in place of rows, `bb-loading` on it while they come; `bb-refusal` (`role="alert"`) and `bb-notice` (`role="status"`), hidden while empty      |
| Figures      | `bb-table` inside a `bb-group`, `bb-number` on a cell of figures                                                                                          |

`bb-box.js` has the helpers a page wants: `el("li", { class: "bb-row" }, ...children)` makes an
element (text is never read as HTML); `when(at)` is a `<time>` that says "2 hours ago" and keeps
saying it as time passes (`inWords(at)` the words alone); `ask({ title, text, action, run })`
asks in a dialog before doing what cannot be undone, and does it; `busy(form, work)` keeps a
form's buttons waiting while it is sent; `isSend(event)` is Ctrl+Enter (on a Mac, Cmd+Enter).

Every page has these states; draw each so that it looks meant:

- **Loading:** the group says so (`bb-empty bb-loading`), only if it takes a moment.
- **Empty:** `bb-empty` says there is nothing yet ("No notes yet.").
- **Refused:** the error's `message`, in a `bb-refusal` where it happened: under the form's
  field, in the row being edited, in the dialog. The person's words stay.
- **Could not read:** in place of the list, the refusal and Try again.
- **Lost connection:** `bb.onState` says `reconnecting`, or the API's `onBackend` says
  `stopped`: a `bb-notice` says so until it is back.

And these rules: light or dark as the shell (`bb.onTheme`); ask with `ask`, never `confirm()` or
`alert()`; every action a `<button>`, Escape to cancel, Ctrl+Enter to send several lines; plain
words, and a comma, never "·", between things on one line; times in words; nothing blue.

A list with a detail: rows that are buttons, and the detail as a route of its own.

```html
<ul class="bb-group" aria-label="Rooms">
  <li>
    <button class="bb-row" data-id="r1">
      <span class="bb-row-text"
        ><span class="bb-row-title">Kitchen</span
        ><span class="bb-small">3 people</span></span
      >
    </button>
  </li>
</ul>
```

`bb.navigate("/rooms/r1")` on a click; draw the detail from `bb.onNavigate` (and `bb.path` at
first), with a `bb-quiet` button back to the list.

A form with a few kinds of field:

```html
<form class="bb-stack">
  <div class="bb-field">
    <label for="title">Title</label><input id="title" name="title" />
  </div>
  <div class="bb-field">
    <label for="room">Room</label>
    <span class="bb-small">Where it happens.</span>
    <select id="room" name="room">
      <option>Kitchen</option>
    </select>
  </div>
  <label class="bb-check"
    ><input type="checkbox" name="private" /> Only me</label
  >
  <div class="bb-actions">
    <p class="bb-refusal" role="alert"></p>
    <button class="bb-primary">Save</button>
  </div>
</form>
```

A table of figures:

```html
<div class="bb-group">
  <table class="bb-table">
    <tr>
      <th>Month</th>
      <th class="bb-number">Spent</th>
    </tr>
    <tr>
      <td>November</td>
      <td class="bb-number">1,240.00</td>
    </tr>
  </table>
</div>
```

### The page's code

`public/app.js` reads top to bottom: connect and name the API; who may do what; one function that
makes a thing's row, and one per thing done to it (edit, delete); the list (put a thing in, take
one out, show them all, say when there are none); the form; live changes (subscribe, then read);
the connection's state. The backend decides; the page leaves out what would be refused and says
what was.

### Looking at it

From a thread you cannot see the page: it runs only in the shell's frame, and a thread has no
browser there. What you can check: `node --check` on each script, that the backend starts ("Check
that it starts"), each operation called with your token once it is deployed, and the page's
files served at `{{BOX_URL}}/apps/<id>/`. So keep to the kit and the starter's patterns, which
are drawn and tested, and ask the person to open the app and say how it looks.

## Calling other apps

List the other app's API in `uses`, or the box refuses the call. A page calls it as its own:
`bb.api("app.bb.other").call("list", {})`. A backend calls it with app-kit's `call`, for the
member it serves (`call({ name: "app.bb.other" }, "list", {}, { member: caller.id })`) or, with
no `member`, as the app itself; the box checks it as it checks a page's call, against that
member's permissions.

## Deploying

Push the folder to the app's git repository on the box, on the branch `main`. The address is the
app's `id`; the first push makes the repository:

```sh
cd my-app
git init -q && git add -A && git commit -q -m "Notes"
git push "{{BOX_URL}}/git/notes.git" HEAD:main
```

Where `$BB_BOX_TOKEN` comes from: in an Agents thread on this box, every command the agent runs
is given `BB_BOX_URL` (this box's address) and `BB_BOX_WORKSPACE` (`{{WORKSPACE}}`), and, on a
computer of the thread's person's own (the server's computer is the owner's), `BB_BOX_TOKEN`: a
token that acts as that person, with at least half an hour left on it. git there sends it to
`$BB_BOX_URL/git/` by itself. On a computer someone else shared with them there is no token:
install from a computer of their own.

Anywhere else (your own laptop, a script), make a token of your own in Settings, Tokens
(`{{BOX_URL}}/settings`): it acts as you, it is shown once, and you end it there. Put it in
`BB_BOX_TOKEN` and give git the token with the one flag (or type it as the password when git
asks, with any user name):

```sh
git -c http.extraHeader="Authorization: Bearer $BB_BOX_TOKEN" push "{{BOX_URL}}/git/notes.git" HEAD:main
```

The box installs the pushed commit, and accepts the push only once that version is live. The
answer is in the push's output, on the lines that begin `remote:`:

- `remote: Notes version 2 is live.`, and the push is accepted: `main` on the box is that commit.
  Open it and call it (below). With the same files as the live version, it says it is already
  live, and nothing changed.
- Anything else, with `! [remote rejected] HEAD -> main (pre-receive hook declined)`: nothing
  changed, and the lines before say why in a sentence. One that names a file is the manifest, the
  catalog, or a check against the workspace (an API another app serves, an API in `uses` that no
  installed app serves, a public operation another app uses that this version drops). One that
  says the version "did not go live" means the backend did not answer its health check in time,
  or exited: what it printed follows "It printed:", and the version before is live again. Run it
  yourself as in "Check that it starts", fix it, commit, and push again.
- `main moved since you fetched it`: someone else pushed meanwhile. `git pull --rebase`, then push.
- `Only the owner has "Install and remove apps"`: only the workspace's owner deploys. Ask the owner.

`id` in `app.json` must be the name in the address. Only `main` is installed: another branch or a
tag is kept on the box, and nothing is installed from it. A forced push to `main` is a push like
another. Do not push `node_modules` or what a build makes: an app with `build` is built on the
box from the commit (above, "Dependencies and builds"), and its lines come before the sentence. A
backend whose `package.json` names `dependencies`, with no `build` and no `node_modules`, is
refused.

To change an app someone else wrote, on any computer: clone it, change it, commit, push.

```sh
git -c http.extraHeader="Authorization: Bearer $BB_BOX_TOKEN" clone "{{BOX_URL}}/git/notes.git"
cd notes
git -c http.extraHeader="Authorization: Bearer $BB_BOX_TOKEN" push origin HEAD:main
```

An app that was sent as a `.tgz`, or came with bb box, has no repository: a clone says so, and a
push to its address installs what it pushes in its place.

Each push or install of an app is a new version, numbered from 1, and never reused. The box stops the
old backend, starts the new one in its place with the same data folder, and keeps it only once
it answers its health check; if it does not in 30 seconds, it is stopped and the old version is
started again. A call made in between is refused `502 BackendUnavailable`; try it again. The page is
loaded again for whoever has it open. The live version and the four newest others are kept.

The owner goes back to a version that is kept in Settings, on the Apps page, or with the box's
own API, `app.bb.box`: `apps.list` gives every app and its versions, and `apps.makeLive` with
`{ "app": "notes", "version": 1 }` makes one live again (an older version that cannot read what a
newer one wrote refuses to start, and the newer one stays live). Removing an app (`apps.remove`)
also removes the apps that use its API, which the call must name; it keeps every app's data and
repository, so installing it again, or pushing to it, finds them. Going back does not move `main`.

### Without git

On a computer without git, pack the folder's contents, with `app.json` at the top of the archive,
and send it to the box:

```sh
tar -czf my-app.tgz -C my-app .
curl -sS -X POST --data-binary @my-app.tgz \
  -H "Authorization: Bearer $BB_BOX_TOKEN" -H "Content-Type: application/gzip" \
  "{{BOX_URL}}/api/w/{{WORKSPACE}}/raw/box/install"
```

The answer is JSON: `200` `{ "app": "notes", "version": 2, "message": "Notes version 2 is live." }`,
or a refusal `{ "error": { "name": ..., "message": ... } }` with the same sentences as a push:
`400` `InvalidInput` (the archive, a file, or a check against the workspace), `422` `NotLive`
(the backend did not start; "It printed:"), `408` `TimedOut` (nothing more of the archive arrived
for 30 seconds; send it again), `403` `Forbidden` (only the owner installs).

There is no limit of size, on a push or an archive: the box reads either as it arrives, and cuts
it off only once nothing more has arrived for 30 seconds. An app holds only files and folders:
links, absolute paths and `..` are refused.

## Trying it

Open `{{BOX_URL}}/a/<id>`: the app is in the rail for everyone in the workspace.

Call an operation as the person the token is for:

```sh
curl -sS -X POST -H "Authorization: Bearer $BB_BOX_TOKEN" -H "Content-Type: application/json" \
  -d '{}' "{{BOX_URL}}/api/w/{{WORKSPACE}}/app.local.notes/list"
```

What the token reaches, with each operation's description, whether this person may call it and
the path to call it at (the input and output schemas are at each API's `catalog`):

```sh
curl -sS -H "Authorization: Bearer $BB_BOX_TOKEN" "{{BOX_URL}}/api/w/{{WORKSPACE}}/apis"
```

A token reaches the public operations, topics and raw routes of the APIs the app that gave it
uses, never a private one. An app that uses every API (`"uses": ["*"]`, as Agents does) gives
tokens that reach every app's public API, one installed a moment ago included: call it as soon
as the install has answered. A token made in Settings reaches every app's public API too.

## Over MCP

The box is also an MCP server, at `{{BOX_URL}}/mcp` (Streamable HTTP), taking the same token as
`Authorization: Bearer $BB_BOX_TOKEN` and reaching the same. It has three tools, whatever apps are
installed: `list_apis` says what the token reaches (as `apis` above), `describe_api` gives one
API, or one operation of it, with its input and output schemas, and `call_operation` calls an
operation with its input. A refusal comes back as a tool error that names it and says why. An app
needs no tools of its own: its API is there as soon as its install has answered.

In an Agents thread on this box the three are already there, as `box_list_apis`,
`box_describe_api` and `box_call_operation`, acting as the thread's person, on any computer or
none: use them to find an app's operations and call them. The commands' variables are for what
the tools do not carry: a file's bytes, a raw route, `git push` and the install route.

## Not available yet

- Previews of a version beside the live one.
- A starter with React and the shell's components.
- Following a topic's live events from an agent's command.
