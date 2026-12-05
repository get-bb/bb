# Protocol 1: the manifest and the API catalog

An app is a folder with an `app.json`. Everything the platform knows about an app comes from that
file and from the catalog it points to. Both are plain JSON, so an app can be written in any
language. `app-kit` writes the catalog for apps in TypeScript.

## `app.json`

```json
{
  "id": "hello",
  "name": "Hello",
  "backend": { "start": "node src/main.ts" },
  "frontend": { "dir": "dist" },
  "api": "api.json",
  "uses": ["app.bb.hello"],
  "build": ["npm ci", "npm run build"]
}
```

| Field                 | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                  | Unique in a workspace. Lowercase letters, digits and `-`. Not `box`, nor one starting `box-`: its own variables would be the platform's (page 2).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `name`                | Shown in the shell.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `backend.start`       | Optional. A command, run by the shell in the app's folder, with the platform's own Node first on `PATH`, so `node` is the Node the platform runs on. The process must listen on `PORT` (see page 2).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `backend.env`         | Optional. The names of the variables of the platform's environment this backend is given, beside the few every program needs and its own `BB_<APP>_...` (page 2): a name (`ANTHROPIC_API_KEY`), or a prefix ending in `*` (`AGENTS_*`). Not one the platform sets itself, nor one that could match the platform's own settings (`BB_BOX_...`: so not `BB_B*`, `BB_BO*` or `BB_*` either).                                                                                                                                                                                                                                                                                                                                                                                                         |
| `backend.open`        | Optional. The backend's open routes: served at `/open/<app-id>/<prefix>/...` to callers that are not a member, with no check (page 3, "Open routes"). Each is a path prefix (like a raw route's, page 1's `raw`), or `{ "prefix": "/uploads", "maxBodyBytes": 26214400 }` for a route that takes a request body larger than the 1 MB every other takes, up to 64 MB (67108864). `"crossOrigin": true` in that form makes the route readable by a page of any origin, an app's own page in its sandboxed frame among them; it must then answer nothing without proof in the request itself (page 3, "A route a page may read").                                                                                                                                                                    |
| `backend.stopSeconds` | Optional. How long the backend is given to finish when it is stopped, between `SIGTERM` and `SIGKILL`: a whole number of seconds from 1 to 60, 3 if not given. The signal goes to the backend's whole process group, which the platform kills itself should the backend's supervisor stop answering or die. From the start of the platform's stop until every backend has ended, each request, a backend's own included (calls, publishing, the members), is answered `503 Unavailable`, "The platform is stopping." (app-kit's `PlatformStopping`, not worth a line in the log), and only then does the platform close: what a backend finishes in that time, it finishes on its own. While the platform waits it says for whom, and a second Ctrl-C (or `SIGTERM`) stops every backend at once. |
| `frontend.dir`        | Optional. A folder of static files with an `index.html`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `api`                 | Optional, needs a backend. The path of the catalog of the one API this backend serves.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `uses`                | The names of the APIs this app's frontend and backend may call, and the tokens it asks for (page 2). An app that serves an API may always call it; it is listed here for clarity. Each is a dependency: the app is installed only once every API it names is served, and is removed with the app that serves one. `"*"` among them is **every public API in the workspace**, now and later, the platform's own `app.bb.box` included: the public operations, topics and raw routes of each, as the person the call is for, never a private one but its own. It is never a dependency (an app with it installs whatever is there, and goes with no other's removal), and the list of apps says which apps have it (`usesEveryApi`), so that the owner sees them.                                   |
| `icon`                | Optional. The path of an SVG file inside the app's folder: the app's entry in the shell's rail.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `build`               | Optional. Command lines the box runs in turn in the version's own folder before it checks and starts it, each as `backend.start` is run (below, "Building on the box"). Each is a non-empty line; at most 20.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

An app needs a backend, a frontend, or both.

### Building on the box: `build`

A version whose `app.json` has `build` is built on the server before anything else of it is
looked at: its files as sent (a push's commit, an upload's archive) are put in the version's own
folder (`<data>/versions/<id>/<n>/`, never the repository), and each command line runs there in
turn, by the shell, until one exits with another code than 0. What the build makes counts as
sent: the frontend's folder, the icon, the catalog's file and `node_modules` are looked for only
after it. Before it, the rest of `app.json` is checked as always.

```json
"build": ["npm ci", "npm run build"]
```

- **Its environment** is made for it, not the platform's: `PATH` with the Node the platform runs
  on and the `npm` beside it first (so `node`, `npm` and `npx` are those), `HOME` and npm's
  cache (`npm_config_cache`) in the data folder (`<data>/builds/home`, `<data>/builds/cache`),
  the locale, the time zone, the machine's proxies and certificates, and nothing else: none of
  the platform's variables or secrets, no token, no `NODE_ENV` (so `npm ci` installs
  devDependencies, which a bundler is). A registry other than npm's is set in
  `<data>/builds/home/.npmrc`. Another package manager is used only if the machine has it on
  `PATH`, and nothing is promised of it.
- **It is not a sandbox.** It runs as the platform's user and can read what the app's backend
  could.
- **Its time** is ten minutes in all (`BB_BOX_BUILD_SECONDS`), after which it is stopped, with
  every process it started; the same when the platform stops. Then it is refused.
- **What it prints** goes, line by line as it comes, to whoever is waiting (a push's `remote:`
  lines; the Apps page's upload), and its last 64 KB are kept with the version (`build` in the
  list of apps). A build that fails is refused `BuildFailed` (page 2) with the end of what it
  printed.
- **Going back** to a version runs what was built then: nothing is built again. Installing again
  from the repository builds anew.
- **An app that comes with bb box** is run in place and never built: its folder is built when the
  package is.

Without `build`, what is sent is what runs: a backend whose `package.json` names `dependencies`
with no `node_modules` beside it is refused, with a sentence that says to add `"build":
["npm install"]` (`["npm ci"]` with a lockfile).

### The rail: `icon`

The shell's rail, at the left of a wide screen and in a row at the foot of a phone's, has an entry
for each app with a frontend, and one for bb box's own Settings. An app's icon is its `icon`,
drawn at 16 pixels; with none, the first letter of the app's name on a neutral tile. The entry's
name, shown as its tooltip, is the app's `name`. An app puts nothing else in the rail: it reaches
its own places from inside its frame.

The icon is the app's file, never the platform's: the platform serves it at `/icons/<app-id>`,
with the headers every file of the app gets (page 4), and the shell draws it as an image
(`<img>`), never placed in its own page. So it cannot take the colour of the text around it: draw
it in a colour that reads on both light and dark, or style it for each with `@media
(prefers-color-scheme: dark)` inside the SVG, as `platform/test/fixtures/apps/drawn` does.

### Home: `itemQuery`

An app with a frontend may set `"itemQuery": "items.list"` in its manifest, naming a
**public query in its own catalog**. It takes `{}` and answers `{ items: [...] }`. Each row
has a plain-text `label`, optional plain-text `detail`, a `path` within this app (the same
rule as a frame's navigate on page 4), and `updatedAt` in milliseconds since 1970.
A row may also have a `status`: one of the BB `ThreadIndicator` names
(`none`, `unread-error`, `waiting-for-input`, `working-draft`, `plan-mode`, `runtime`,
`workflow`, `queued-failed`, `unread-success`, `background-agent`, `background-command`,
`queued-waiting`, `draft`). Home draws the corresponding status glyph; rows without a
status get a navigation arrow. The answer may include a plain-text, single-line
`summary` beside `items`, e.g. `"2 of 3 online"`. Without one the app card has no footer.

List only items visible to the caller, and derive the summary only from what they may see. Home filters these rows for search and orders the
same rows by newest change for Recent. An app without the query remains findable by name.

Only the shell's origin can POST to `/shell/items/<app-id>` with the session cookie. It
calls only the declared operation, as this member (page 2), with its ordinary permission
check. The shell receives no token. The app's own public query also remains callable
by other callers with the usual permissions.

## The catalog

```json
{
  "name": "app.bb.hello",
  "permissions": {
    "read": { "title": "Read greetings", "grantedTo": "member" },
    "admin": { "title": "Change the greeting", "grantedTo": "owner" }
  },
  "operations": {
    "whoami": {
      "kind": "query",
      "visibility": "public",
      "permission": "read",
      "input": { "type": "object", "properties": {} },
      "output": {
        "type": "object",
        "properties": { "name": { "type": "string" } },
        "required": ["name"]
      },
      "errors": []
    },
    "greet": {
      "kind": "mutation",
      "visibility": "public",
      "permission": "admin",
      "input": {
        "type": "object",
        "properties": { "greeting": { "type": "string", "maxLength": 80 } },
        "required": ["greeting"]
      },
      "output": { "type": "object", "properties": {} },
      "errors": ["TooRude"]
    }
  },
  "topics": {
    "counter": {
      "visibility": "public",
      "permission": "read",
      "keyed": false,
      "event": {
        "oneOf": [
          {
            "type": "object",
            "properties": {
              "type": { "const": "tick" },
              "count": { "type": "integer" }
            },
            "required": ["type", "count"]
          }
        ]
      }
    }
  },
  "raw": [{ "prefix": "/echo", "visibility": "private", "permission": "read" }]
}
```

- **`name`** is the API's own name, written owner first (`app.bb.hello`): at least three parts,
  lowercase letters and digits, separated by dots. Frontends depend on an
  API by this name, not on the app that serves it. In a workspace, one app serves a given API.
  `app.bb.box` is the platform's own (page 2, "The platform's own API"): an app that names it is
  refused.
- **`permissions`** are the named bundles a grant refers to. `grantedTo` says who has the bundle
  without being given it: `member` (everyone in the workspace) or `owner`. `"apps": true`
  (optional, `false` unless said) gives it also to a backend that calls, or follows a topic, as
  itself with no member (page 2, "One backend calling another"); a backend calling for a member
  has that member's bundles, whatever `apps` says. In this slice that is the whole permission
  model.
- **`operations`** are keyed by name: parts of letters and digits, each starting with a letter,
  separated by `.` (`threads.list`). No empty part, and never `.` or `..`.
  - `kind`: `query` (reads, no side effects) or `mutation` (writes).
  - `visibility`: `public` (any app that lists this API in `uses`) or `private` (only the app that
    serves it).
  - `permission`: one of the bundles above.
  - `input`: a schema for the request body. `output`: a schema for the answer.
  - `errors`: the names of the errors this operation can answer with, beside the platform's own.
  - `maxInputBytes`: optional, the largest body this operation takes, in bytes, in place of the
    256 KB every call has (page 2, check 6): from 1 to 2 MB (2,097,152). For long text, such as
    a message; files and pictures go by a raw route, not in an input.
- **`topics`** are what the backend publishes and others subscribe to (page 3), keyed by name.
  `visibility` and `permission` mean what they mean for an operation. `keyed` says whether the
  topic takes a key (`thread` with the key `th_123`). A keyed topic's `keys` says which keys a
  member may subscribe to (page 3, "Who may subscribe"): `any` (the default), `own` (only their
  own member id) or `ask` (the backend is asked each time); left out, it is `any`, and it is given
  only on a keyed topic (`null` is not a value). `event` is a `oneOf` of objects that each
  have a required constant `type`. Topic names follow the rule for operation names.
- **`raw`** routes are path prefixes passed straight through, untyped (page 3). A prefix is one
  or more `/<part>`, each part of letters, digits and `._~-`, never `.` or `..`, with no trailing
  `/` (`/echo`).
- **`description`**, optional, a string, on the API itself, on a permission bundle, an operation,
  a topic and a raw route (and in a schema, below): what it is for, in words, for whoever reads
  the catalog. An agent finding what it can call reads them (page 2, "What a caller may use"),
  so say what the thing does and what its input means, not how it is built. Kept as written and
  served with the catalog; nothing is checked against it.

A name from a catalog is only ever looked up among the catalog's own entries: `constructor` or
`toString` is not a permission bundle or a `$defs` entry because some language's objects have
one.

## The schema language

A fixed subset of JSON Schema 2020-12: `type` (`object`, `array`, `string`, `number`, `integer`,
`boolean`, `null`, or a list of those), `properties`, `required`, `items`, `enum`, `const`,
`oneOf`, `minimum`, `maximum`, `minLength`, `maxLength`, and `$ref` to `#/$defs/...` with `$defs`
at the catalog's top level; and `description`, a string of words for the reader, never checked
against a value. Anything else in a schema is refused when the app is loaded.

Unknown properties are always allowed and ignored: the platform does not reject an input for
carrying a field the schema does not name, and a reader skips fields and event types it does not
know.

Limits, so neither a schema nor an input can make the platform work without end:

- A schema nests at most 32 deep, and a `$ref` may not lead back to itself without passing
  through `properties` or `items` (a recursive tree is fine; `a` is `oneOf [b]`, `b` is `a` is
  not). A catalog over either limit is refused when the app is loaded.
- An input is checked at most 64 deep; deeper is `InvalidInput`. Every number in it must be
  finite (`1e999` is `InvalidInput`), an `integer` must be a safe integer (at most 2^53 - 1 in
  size), and `minLength` and `maxLength` count characters (code points). `const` and `enum`
  compare values by structure, whatever the order of an object's keys.
- Checking one input takes at most 500,000 steps (one value against one schema), counted across
  every branch of every `oneOf` together; past that is `InvalidInput`. A `$ref` reached many ways
  costs each time it is reached. An ordinary input of the largest size a call takes (page 2) is
  far inside this.

## An API only grows

New operations, new topics, new optional input fields, new output fields, new event types and
new errors may be added. Removing or renaming an operation or a field, changing a type, or making an optional
field required, or removing a topic, is a different API and needs a new name. There are no version numbers; a caller
learns what a workspace has from the list of APIs and operations the shell gives it (page 4).

## What the platform does with it

It reads an app's folder each time a version of the app is installed or made live, and at start
for every live version and every app that comes with bb box
([installing-apps.md](../installing-apps.md)). A manifest or catalog that does not follow this
page is refused with the reason, naming the file (`app.json: "name" must be a name to show.`),
and nothing changes. The catalog of each live app is served at
`GET /api/w/<workspace>/catalog/<api-name>`; the set of apps, and so the catalogs, can change
while the platform runs.
