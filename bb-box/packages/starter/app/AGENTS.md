# Notes, an app for a bb box workspace

This folder is an app for a bb box workspace, made from the box's starter: Notes, where everyone
in the workspace writes short notes, edits and deletes their own (the owner deletes any), and
sees others' changes as they happen. It is meant to be copied: keep what you build in the same
shape, with the same look and the same ways of doing things. The box's guide covers the rest:
the rules the platform checks, calling other apps, and deploying.

## Layout

```
app.json                    the manifest: the app's id and name, how its backend starts, where its page is
icon.svg                    the app's icon in the workspace rail, Home and search
api.json                    the API: its name, permissions, operations (input, output, errors), topics
server.js                   the backend: the data (SQLite in BB_DATA_DIR), the rules, one handler per operation
public/index.html           the page, shown in a sandboxed frame inside the shell
public/app.js               the page's code: connects to the shell, draws the notes, calls the operations
public/vendor/              bb box's files for a page: app-kit, bb-box.css and bb-box.js (the look), Inter
vendor/app-kit.js           app-kit for a backend (bb box's file)
package.json                says the .js files are modules; there is nothing to install
```

There is no build step and nothing to install. The platform runs `node server.js` in this folder
with its own Node 24, and serves `public/` as it is. To add one, `build` in `app.json` (the
box's guide, "Dependencies and builds"): `"build": ["npm install"]` installs `dependencies` on
the box when it installs the app. Anything in a `vendor/` folder is bb box's: do not edit it;
replace it with a newer copy.

## First, rename it

Each app on a box has its own id and its own API name. Change these together:

- `app.json`: `id` (lowercase letters, digits and `-`; not `box`) and `name`.
- `api.json`: `name`, as `app.local.<id>`.
- `public/app.js`: the API name in `bb.api("app.local.notes")`.
- `public/index.html`: the title, the heading and the line under it.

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
   What is left is the app's own rules: to refuse, `throw new AppError("Name", "A sentence for
   the person.")` with a name the operation declares (`NotYours`, `Gone`).
3. If it changes something others see, publish it on the topic (`tell` in `server.js`), and say
   in `api.json` what the event holds.
4. Call it from the page: `await notes.call("name", input)`. A refusal rejects with an error
   whose `name` is the declared error (or the platform's, such as `Forbidden`) and whose
   `message` is the sentence to show where it happened.

An API only grows: add operations, optional input fields, output fields and event types freely.
Removing or renaming an operation or a field, or changing a type, makes it a different API, with
a new name.

A permission bundle is held by every member (`"grantedTo": "member"`) or only by the owner
(`"grantedTo": "owner"`). Give an operation only the owner may call its own bundle. A rule that
depends on the thing (whose note it is) is the backend's, as `edit` and `delete` show.

## Data

Keep everything in `BB_DATA_DIR`, a folder of the app's own that survives restarts and new
versions; never in this folder, which a new version replaces. The starter keeps its notes in
Node's own SQLite (`node:sqlite`): one file, changed a row at a time, nothing to install.

To change the tables, add a statement at the end of `changes` in `server.js`
(`ALTER TABLE notes ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0`). The file counts the changes
it has had, so each runs once, on the version that brings it; never edit one that has shipped. An
older version made live again stops at start, rather than misread a newer version's tables.

## The page

- It runs in a sandboxed frame with an opaque origin: no cookies, `localStorage`, IndexedDB or
  service worker. What is worth keeping goes to the backend.
- `connect()` gives `bb`: `bb.me` (who is signed in: `id`, `name`, `role`),
  `bb.api(name).call(op, input)` and `.subscribe(topic, key, onEvent, { onGone })`,
  `bb.onTheme` (light or dark, as the shell), `bb.onState` (the connection), `bb.navigate(path)`
  and `bb.onNavigate` for routes, `bb.open(appId, path)` for another app, `bb.members()` for
  everyone in the workspace.
- Keep the route in memory and tell the shell with `bb.navigate`; never `history.pushState`.
- Use relative paths for files. The small script at the top of `index.html` makes them load
  from the app's folder at any route.

`public/app.js` reads top to bottom: connect and name the API; who may do what; a note's row,
and editing and deleting one; the list (`put`, `drop`, `showAll`, the empty and failed states);
the form; live changes (subscribe, then read, so nothing in between is missed); the connection.
Write a new thing's page in the same order.

### Its look

`vendor/bb-box.css` draws it as the shell draws its own pages, light, dark and on a phone; use
its classes and write no CSS of your own for what they cover (no `<style>`, no `style=`):

- The page: `bb-sheet` on `<main>`, `bb-page` inside; `bb-head` round the `<h1>` and its line;
  `bb-section` round an `<h2>` head and its groups.
- A list: `bb-group` (a `<ul>`) of `bb-row`s, with `bb-row-text` (`bb-row-title`, lines) on the
  left and `bb-row-end` (its buttons) on the right; `bb-empty`, and `bb-loading` on it while the
  rows come.
- Words: `bb-muted`; `bb-small` for who and when; `bb-text` for what a person wrote.
- Fields: `bb-field` round a `<label>`, a `bb-small` hint, the control and its `bb-refusal`;
  `<textarea>` grows as it fills; `bb-check` round a checkbox and its words.
- Buttons: `<button>` a quiet tint, `bb-primary` the main thing to do, `bb-quiet` a row's
  actions and Cancel, `bb-danger` what cannot be undone; `bb-actions` at a form's end.
- What happened: `bb-refusal` (`role="alert"`) where a refusal happened; `bb-notice`
  (`role="status"`) for the page as a whole. Both take no room while empty.
- Figures: `bb-table` in a `bb-group`, `bb-number` on a cell of figures.

`vendor/bb-box.js`: `el` makes elements, `when` a time in words that keeps current, `ask` the
dialog before what cannot be undone (never `confirm()`), `busy` a form that waits, `isSend`
Ctrl+Enter.

Handle every state, as the starter does: loading, empty, refused (in place, the person's words
kept), could not read (Try again), and a lost connection. Light or dark as the shell; plain
words, a comma between things on one line, never "·"; times in words; nothing blue.

## Before deploying

`node --check server.js && node --check public/app.js`, and that the JSON files parse. From a
thread you cannot see the page: ask the person to look once it is live. The guide says how to
push the folder to the box with git, and what each answer means.
