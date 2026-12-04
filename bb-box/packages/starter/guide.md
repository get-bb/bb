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
pack it, and hand it to the box. Only the workspace's owner can install an app.

## The shape of an app

```
app.json        the manifest: id, name, how the backend starts, where the page is
api.json        the API the backend serves: operations, their schemas, permissions, errors
server.js       the backend, run by the box with Node 24
public/         the page: static files with an index.html
```

`app.json`:

```json
{
  "id": "notes",
  "name": "Notes",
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
- Optional: `icon` (an SVG file in the folder, for the rail).

## Start from the starter

```sh
curl -sS -o starter.tgz -H "Authorization: Bearer $BB_BOX_TOKEN" \
  "{{BOX_URL}}/api/w/{{WORKSPACE}}/raw/box/starter.tgz"
mkdir my-app && tar -xzf starter.tgz -C my-app
```

It is a small working app, a list of notes, with no build step and nothing to install. Its
`AGENTS.md` says what each file is and how to extend it. Rename it first: `id` and `name` in
`app.json`, the API's `name` in `api.json` (`app.local.<id>`), and that API name in
`public/app.js`.

app-kit, bb box's library for apps, is inside it as single files: `vendor/app-kit.js` for the
backend and `public/vendor/app-kit-frontend.js` for the page, with `public/vendor/bb-box.css`
for the shell's look. Do not edit them.

## The API

`api.json` is the API's catalog; the box checks every call against it.

- `name`: at least three parts of lowercase letters and digits, owner first: `app.local.notes`.
  Pages and other apps call the API by this name.
- `permissions`: named bundles, each held by every member (`"grantedTo": "member"`) or only by
  the owner (`"grantedTo": "owner"`), with a `title` the box shows when it refuses.
- `operations`, by name (`list`, `notes.add`): `kind` (`query` reads, `mutation` writes),
  `visibility` (`public`, or `private` for the app's own page and backend only), `permission`,
  `input` and `output` schemas, and `errors`, the names of the errors it may answer with.
- `topics` (live events) and `raw` (plain HTTP routes) are there too; the starter has none.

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

Keep data in `BB_DATA_DIR`, never in the app's folder: a new version replaces the folder. Node's
own SQLite (`node:sqlite`) is there for more than a file. Nothing is installed on the box: a
dependency must be plain JavaScript inside the folder, and native modules are not allowed.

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
  `<html>`, as the starter sets it.
- `bb.open("other-app", "/path")` shows another app; `bb.members()` lists the workspace.

## Calling other apps

List the other app's API in `uses`, or the box refuses the call. A page calls it as its own:
`bb.api("app.bb.other").call("list", {})`. A backend calls it with app-kit's `call`, for the
member it serves (`call({ name: "app.bb.other" }, "list", {}, { member: caller.id })`) or, with
no `member`, as the app itself; the box checks it as it checks a page's call, against that
member's permissions.

## Deploying

Pack the folder's contents, with `app.json` at the top of the archive, and send it to the box:

```sh
tar -czf my-app.tgz -C my-app .
curl -sS -X POST --data-binary @my-app.tgz \
  -H "Authorization: Bearer $BB_BOX_TOKEN" -H "Content-Type: application/gzip" \
  "{{BOX_URL}}/api/w/{{WORKSPACE}}/raw/box/install"
```

{{TODO: the variables a command in Do Code is given (BB_BOX_URL, BB_BOX_WORKSPACE, BB_BOX_TOKEN), and which threads have them}}

The answer is JSON:

- `200` `{ "app": "notes", "version": 2, "message": "Notes version 2 is live." }`: installed and
  live. Open it and call it (below). With the same files as the live version, the message says
  it is already live, and nothing changed.
- `400` `InvalidInput`: the archive, `app.json`, `api.json`, or a check against the workspace
  refused it, in one sentence naming the file (an API another app serves, an API in `uses` that
  no installed app serves, a public operation another app uses that this version drops). Fix
  that and send it again. Nothing changed.
- `422` `NotLive`: the backend did not answer its health check in time, or exited. The version
  before is live again (if there was one), and what the backend printed follows "It printed:".
  Run it yourself as in "Check that it starts", fix it, and send it again.
- `408` `TimedOut`: nothing more of the archive arrived for 30 seconds. Nothing was installed;
  send it again.
- `403` `Forbidden`: only the workspace's owner installs apps. Ask the owner.

Each refusal is `{ "error": { "name": ..., "message": ... } }`, the message a sentence to show.

There is no limit of size: the box unpacks the archive as it arrives, and cuts it off only once
nothing more has arrived for 30 seconds. It holds only files and folders: links, absolute paths
and `..` are refused.

Each install of an app is a new version, numbered from 1, and never reused. The box stops the
old backend, starts the new one in its place with the same data folder, and keeps it only once
it answers its health check; if it does not in 30 seconds, it is stopped and the old version is
started again. A call made in between is refused `502 BackendUnavailable`; try it again. The page is
loaded again for whoever has it open. The live version and the four newest others are kept.

The owner goes back to a version that is kept in Settings, on the Apps page, or with the box's
own API, `app.bb.box`: `apps.list` gives every app and its versions, and `apps.makeLive` with
`{ "app": "notes", "version": 1 }` makes one live again (an older version that cannot read what a
newer one wrote refuses to start, and the newer one stays live). Removing an app (`apps.remove`)
also removes the apps that use its API, which the call must name; it keeps every app's data, so
installing it again finds it.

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
uses, never a private one. An app that uses every API (`"uses": ["*"]`, as Do Code does) gives
tokens that reach every app's public API, one installed a moment ago included: call it as soon
as the install has answered.

## Over MCP

The box is also an MCP server, at `{{BOX_URL}}/mcp` (Streamable HTTP), taking the same token as
`Authorization: Bearer $BB_BOX_TOKEN` and reaching the same. It has three tools, whatever apps are
installed: `list_apis` says what the token reaches (as `apis` above), `describe_api` gives one
API, or one operation of it, with its input and output schemas, and `call_operation` calls an
operation with its input. A refusal comes back as a tool error that names it and says why. An app
needs no tools of its own: its API is there as soon as its install has answered.

## Not available yet

- Building on the box: deploy what runs as it is (no `npm install`, no build command).
- Previews of a version beside the live one.
- A starter with React and the shell's components.
- Following a topic's live events from an agent's command.
