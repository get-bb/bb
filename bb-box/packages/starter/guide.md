<!--
The guide an agent reads before it writes an app for a bb box (packages/starter/README.md).
When the platform serves it, it fills in {{BOX_URL}} (the box's address, no trailing slash)
and {{WORKSPACE}} (the workspace's id). Each TODO in double braces stands for something being
built now: each must be replaced with what was built before the guide is served
(test/guide.test.ts lists them). This comment is taken out too.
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
curl -sS -o starter.tgz "{{TODO: the address of starter.tgz}}"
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
  "{{TODO: the address that takes the packed app}}"
```

{{TODO: the variables a command in Do Code is given (BB_BOX_URL, BB_BOX_WORKSPACE, BB_BOX_TOKEN), and which threads have them}}

{{TODO: the answers an install gives, what each means and what to do about it}}

An archive holds only files and folders, at most {{TODO: the largest archive the box takes}}.
Links, absolute paths and `..` are refused.

Each install of an app is a new version, numbered from 1. The box starts the new backend and
switches to it only once it answers its health check; if it does not, the old version keeps
serving. The owner can go back to an older version. Removing an app keeps its data, so
installing it again finds it; removing an app also removes the apps that use its API.

{{TODO: check the paragraph above against the installer as built, and say how the owner goes back}}

## Trying it

Open `{{BOX_URL}}/a/<id>`: the app is in the rail for everyone in the workspace.

Call an operation as the person the token is for:

```sh
curl -sS -X POST -H "Authorization: Bearer $BB_BOX_TOKEN" -H "Content-Type: application/json" \
  -d '{}' "{{BOX_URL}}/api/w/{{WORKSPACE}}/app.local.notes/list"
```

{{TODO: whether a command's token may call a newly installed app's API}}

## Not available yet

- Building on the box: deploy what runs as it is (no `npm install`, no build command).
- Previews of a version beside the live one.
- A starter with React and the shell's components.
- Following a topic's live events from an agent's command.
