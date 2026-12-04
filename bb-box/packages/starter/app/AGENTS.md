# Notes, an app for a bb box workspace

This folder is an app for a bb box workspace, made from the box's starter: a list of notes that
everyone in the workspace can read and add to. Keep what you build in the same shape. The box's
guide covers the rest: the rules the platform checks, calling other apps, and deploying.

## Layout

```
app.json                    the manifest: the app's id and name, how its backend starts, where its page is
api.json                    the API: its name, permissions, operations (input, output, errors)
server.js                   the backend: one handler per operation; data in BB_DATA_DIR
public/index.html           the page, shown in a sandboxed frame inside the shell
public/app.js               the page's code: connects to the shell, calls the operations
public/vendor/              app-kit for a page, and bb-box.css (bb box's files)
vendor/app-kit.js           app-kit for a backend (bb box's file)
package.json                says the .js files are modules; there is nothing to install
```

There is no build step and nothing to install. The platform runs `node server.js` in this folder
with its own Node 24, and serves `public/` as it is. To add one, `build` in `app.json` (the
box's guide, "Dependencies and builds"): `"build": ["npm install"]` installs `dependencies` on
the box when it installs the app. Anything in a `vendor/` folder is bb box's:
do not edit it; replace it with a newer copy.

## First, rename it

Each app on a box has its own id and its own API name. Change these together:

- `app.json`: `id` (lowercase letters, digits and `-`; not `box`) and `name`.
- `api.json`: `name`, as `app.local.<id>`.
- `public/app.js`: the API name in `bb.api("app.local.notes")`.
- `public/index.html`: the title and the heading.

## Adding an operation

1. Declare it in `api.json` under `operations`: `kind` (`query` reads, `mutation` writes),
   `visibility` (`public`), `permission` (a bundle under `permissions`), `input` and `output`
   schemas, and `errors` (the names of the errors it may answer with). Schemas are a subset of
   JSON Schema: `type`, `properties`, `required`, `items`, `enum`, `const`, `oneOf`, `minimum`,
   `maximum`, `minLength`, `maxLength`, `$ref` to `#/$defs/...`, and `description`. Nothing
   else: the platform refuses the app. Give the operation a `description` too, a sentence on
   what it does: agents read it to find what they can call.
2. Handle it in `server.js`, in the object given to `serve`: `name: (input, caller) => output`.
   The platform has already checked who is calling, that they hold the permission, and that the
   input fits its schema. `caller` has `id`, `name`, `email` and `role` (`owner` or `member`).
   To answer with a declared error, `throw new AppError("Name", "A sentence for the person.")`.
3. Call it from the page: `await notes.call("name", input)`. A refusal rejects with an error
   whose `name` is the declared error (or the platform's, such as `Forbidden`) and whose
   `message` is the sentence.

An API only grows: add operations, optional input fields and output fields freely. Removing or
renaming an operation or a field, or changing a type, makes it a different API, with a new name.

A permission bundle is held by every member (`"grantedTo": "member"`) or only by the owner
(`"grantedTo": "owner"`). Give an operation only the owner may call its own bundle.

## Data

Keep everything in `BB_DATA_DIR`, a folder of the app's own that survives restarts and new
versions; never in this folder, which a new version replaces. The starter keeps one JSON file.
For more, Node's own SQLite: `import { DatabaseSync } from "node:sqlite"`. A dependency is
installed by the box when `app.json` has `"build": ["npm install"]`; plain JavaScript is
safest.

## The page

- It runs in a sandboxed frame with an opaque origin: no cookies, `localStorage`, IndexedDB or
  service worker. What is worth keeping goes to the backend.
- `connect()` gives `bb`: `bb.me` (who is signed in), `bb.api(name).call(op, input)`,
  `bb.onTheme` (light or dark, as the shell), `bb.navigate(path)` and `bb.onNavigate` for routes,
  `bb.open(appId, path)` for another app, `bb.members()` for everyone in the workspace.
- Keep the route in memory and tell the shell with `bb.navigate`; never `history.pushState`.
- Use relative paths for files. The small script at the top of `index.html` makes them load
  from the app's folder at any route.
- `vendor/bb-box.css` gives the shell's look: `bb-sheet` and `bb-page` round the page, `bb-stack`,
  `bb-group` with `bb-row` and `bb-row-text` (and `bb-empty`), `bb-line` for a field and its
  button, `bb-muted`, `bb-refusal`, and `button.bb-quiet`. Buttons are ink, never blue.

## Before deploying

`node --check server.js && node --check public/app.js`, and that the JSON files parse. The guide
says how to push the folder to the box with git, and what each answer means.
