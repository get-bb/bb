# Try services with a local package

Use this branch's bb CLI **and** runtime. This is a private preview;
neither the package name nor its publication has been approved. The
normal `bb plugin new` and the existing `--next` todo starter still target
`@get-bb/plugin-sdk`. Nothing here switches those defaults.

## Author and install

Obtain a trusted local `@get-bb/plugin@0.0.0-next.0` tarball. A maintainer
can produce one from this checkout without contacting a registry:

```sh
pnpm exec turbo run build --filter=@get-bb/plugin
npm pack --offline --ignore-scripts ./packages/plugin
```

From a directory **outside** the checkout, using Node 22 or 24:

```sh
bb plugin new hello --services
cd bb-plugin-hello
npm install --include=dev /path/to/get-bb-plugin-0.0.0-next.0.tgz
npm test
npm run build
bb plugin install ./.bb-preview/package
bb plugin graph
bb plugin call example/hello current
bb plugin call example/hello save --input '"A new message"'
```

The starter doesn't download or install dependencies for you. Install the
other dependencies from a trusted registry or local tarballs. The [offline
test](../../tests/integration/fake/service-starter.test.ts) uses tarballs
only, including TypeScript and React. Use a short lowercase name; each
hyphenated part must start with a letter so the contract ID is valid.

Open the plugin's settings. Compare the displayed message with the last
CLI write, save another message, then read it back through the SDK:

```ts
await sdk.plugins.experimental_callService({
  contractId: "example/hello",
  providerId: "hello",
  member: "current",
});
```

The provider check refuses a different owner. Inside another plugin
inject the exported Message contract, not this user API. The contract
version is independent of both npm versions. See the
[author API](../../packages/plugin/README.md) for grants, typed clients,
state keys, cancellation and user calls.

## What runs

- `npm test` compiles the starter and uses the [test helper](../../packages/plugin/README.md#test-a-server-implementation)
  to exercise `provider.ts` with in-memory KV, a simulated owner and a
  refresh log. It does not contact bb. Keep the installed checks above:
  a unit test does not verify grants or delivery.
- `services.ts` declares the message, server grant to plugin KV and app
  grants to the message and settings section. The server writes before
  refreshing `current`. The app uses `useObserve` rather than replaying
  commands on reconnect. Only `user: true` members are callable by the
  owner via Plugins, the SDK or the CLI.
- Review the author scripts first. `npm run declarations` compiles the
  sources and runs `declarations.mjs` to serialize those declarations.
  `bb plugin build --services` reads the resulting **data**, never
  imports the entries to infer grants, and uses normal bundle builders.
  `services.json` must contain a server manifest plus one manifest per
  declared app or host. No V1 owner override. A malformed file is a build
  error. The loader also compares each definition with its artifact; a
  stale declaration is not an alternative source of authority.
- Install the compiled package, never the source directory. The build
  replaces `.bb-preview/package` after all entries build. Do not keep
  hand edits there. Use the matching CLI, not `bb plugin types` or
  `bb plugin dev`, to rebuild. For mixed V1 packages see the
  [compatibility matrix](compatibility.md), not this starter.

## Recover

Save a copy of the last good package before rebuilding. After a successful
rebuild run `bb plugin reload hello`. Check the plugin page and
`bb plugin graph --json` for missing services or an unexpected selection.
In the SDK inspect `(await sdk.plugins.list()).plugins` and the entry's
`context`. Read `waitingReason` for an inactive service entry and check
`offers[].selected` for its active bindings. An empty `missing` list does
not imply readiness: a provider can be on standby or need configuration.
`restartSettings` lists keys whose effective changes restart the plugin
and its required dependents. Check those fields in plugin settings or
`bb plugin config` before editing. Older servers can omit both diagnostics.
Restore a compatible dependency or select the intended provider
with `bb plugin use <contractId> <pluginId>`. This does not transfer data.
If needed restore the saved package at the same path and reload. Do not
uninstall to repair an upgrade. Data changes are not rolled back with
code. Read state before retrying any failed write.

## Inspect a V1 or Context preview project

From a trusted local bb installation, point the planner at the plugin's
**source** directory. The default command without these flags remains
the existing vendored-layout migration and can write files.

```sh
bb plugin migrate ./bb-plugin-hello --services --dry-run
bb plugin migrate ./bb-plugin-hello --services --dry-run --json
```

This is a review plan, not a codemod or a declaration of compatibility.
It reads package.json and scans relative runtime imports of the server,
app and host entries independently. It does not load the plugin, install
packages, contact the server or write files. Both flags are required;
`--yes` is rejected. The JSON result has `dryRun: true`, `changed: false`
and one entry per runtime, with visited files, suggestions and reviews.
Missing files, unsupported syntax, computed aliases and indirect grants
need human inspection. No findings does not mean safe to migrate.

For the `--next` todo starter, check the proposed server and app imports
separately. In the shared file, `hello:todos` suggests `hello/todos`
and the explicit `todos_set_done` wire name belongs to `method setDone`.
These are starting points. Confirm identity, provider selection, handler
signatures and the range. Do **not** drop old wire aliases or route a
failure to another provider. For a V1 RPC contract the planner lists
wire names without guessing which operations are reads.

Before changing code, compare each grant. A service grant includes the
whole public service. It does not confer owner-only operations. Choose a
domain registry for discovery; decide whether a notification belongs to
state refresh or a scoped event. Check required and restart-only settings,
cancellation, app and worker cleanup. Run old and new providers against
the same users' scenarios, including failed calls and disconnects. Preserve
a working old build and verify rollback, not just compilation.

## Check a changed contract

There are **no published services releases to compare yet**. CI checks
the actual built exports of both private packages against a review
[catalog](../../packages/plugin-runtime/service-contracts.json). It then
reads the prior catalog from the PR base, not from the proposed change.
Refreshing the file cannot excuse an incompatible edit. When bootstrapping
against a commit without a catalog, the check verifies only the current
inventory and reports that limitation. Before publication, record the
approved catalog at the release tag and run the same check with that tag
as the base.

```sh
pnpm exec turbo run build --filter=@get-bb/plugin --filter=@get-bb/tasks-api
node --import tsx packages/plugin-runtime/scripts/check-contracts.mjs --base origin/plugin-next
```

For a deliberate edit, run the last command with `--write` **instead**
of `--base ...`. Review the diff and rerun the comparison with your
actual base. Never publish or retire a binding as a side effect of a
catalog update.

- Each binding records the package subpath and exported name, independent
  contract ID, runtime, version, required range and named members.
  A member records its kind, user exposure and, when present, SHA-256 of
  the canonical schema JSON. Sorting object keys is not a schema change.
  ID, input, output and slot option changes are compared conservatively.
- A changed or removed member or a different runtime requires a **contract**
  major. A package major does not suffice. An added member requires at
  least a contract minor. Keep existing exports and IDs; retirement is a
  separate decision. Do not infer that an authorized caller can switch
  majors without testing both versions.
- Erased local signatures and slot props, refresh semantics, cancellation,
  ordering, identity and side effects are **not** certified by this file.
  Run type fixtures, installed comparisons and a caller-level behavior
  suite for each proposed replacement. The [CI tests](../../.github/workflows/ci.yml)
  require the [negative fixtures](../../packages/plugin-runtime/test/contract-catalog.test.ts),
  [loader selection tests](../../apps/server/test/services/plugins/service-contracts.test.ts)
  and [AI provider comparison](../../apps/server/test/ai/ai-routing.test.ts),
  including failed replacement, cancellation, call counts and rollback.
  AI is the only core replacement claimed in the [pilot matrix](pilot-matrix.md).
