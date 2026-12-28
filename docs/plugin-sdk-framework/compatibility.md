# Plugin compatibility

V1 (`@get-bb/plugin-sdk`) is the API for new plugins until `@get-bb/plugin` 1.0
is stable. Both, and the `/next` preview, run from the same loader. The support
windows below are a proposal for review; no removal date follows from this
document.

| Plugin written with  | New work                               | What has to keep working                                                       |
| -------------------- | -------------------------------------- | ------------------------------------------------------------------------------ |
| `@get-bb/plugin` 1.x | Preview, `bb plugin new --preview-api` | From 1.0: source and bundles written for any release of the same major version |
| `@get-bb/plugin-sdk` | Default for `bb plugin new`            | Source and bundles, unrebuilt; `bb plugin migrate --api` lists what to change  |
| `/next` preview      | None                                   | Bundles that already exist, unrebuilt                                          |

A plugin that uses `@get-bb/plugin` needs `engines.bbPluginSdk` of `>=0.6.330`,
the first bb that can load it. The rest of this page covers plugins built with
`@get-bb/plugin-sdk`.

## What is supported today

There are four independent questions. A positive answer to one is not
evidence for the others.

1. **Can the source be built?** V1 entries and `/next` entries both build. Old preview source may require the
   [migration steps](authoring.md#migrating-an-earlier-preview-entry).
   Do not require an already compiled consumer to use the current spelling.
2. **Can this host supply the required SDK?** Set `engines.bbPluginSdk`
   to at least the newest feature used by **any** entry. The
   [server](../../apps/server/src/services/plugins/sdk-compat.ts) checks
   semver first. It also accepts a valid range whose minimum is on the
   running major and no higher than the running version, even when an
   older exact pin or upper bound would normally exclude it. Invalid
   ranges fail. A passing range is not proof of artifact compatibility.
3. **What contract did each entry compile against?** See the table.
   Do not infer that contract from the package version, another entry,
   or the presence of a service endpoint.
4. **Can the host load these files?** Check the build metadata, file
   layout and runtime separately. A supported entry can have unsupported
   packaging. Do not edit metadata to force a match.

| Entry   | Stable                       | Opt-in Context                           | What has to keep working                                                                 |
| ------- | ---------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------- |
| Server  | Factory receiving the V1 API | `context-preview.1` definition           | Activation, granted services, caller identity, disposal, install and rollback            |
| App     | V1 app builder               | `context-preview.1` collected definition | Slot ownership, injected bindings, projected methods and subscription cleanup            |
| Machine | V1 host entry                | `definePlugin` with `runtime: "host"`    | Both use host ABI 1. Preserve validated calls, per-call cancellation and worker lifetime |

The unified builder starts at 0.6.313. Examples of higher floors:
service discovery at .321, decision listeners at .322, agent and provider
contributions at .323, direct resource IDs at .324, HTTP and server
information at .325, provisioning at .326, the expanded slot set at
.327, installed service ownership and snapshot aliases at .328 and input-scoped legacy groups at .329. These are feature floors, not a claim that all earlier previews
used the same API. The machine ABI and daemon protocol are not SDK versions.

## Installed files

The [metadata reader](../../apps/server/src/services/plugins/app-bundle.ts)
checks the declared SDK major against the SDK version. Legacy metadata
can omit the format and identity fields. Formats 1 and 2 carry plugin ID,
plugin version and build identity; the build SDK must match the metadata.
Identity checks compare against the manifest. Only format 2 supports
split app files; entry chunks must belong to the declared set. Unknown
formats and malformed metadata fail validation. **Format 2 does not mean
Context**, and format 1 does not mean V1.

The [runtime](../../apps/server/src/services/plugins/plugin-runtime.ts)
also distinguishes mutable sources and prebuilt installations:

- Path servers build from source. For an npm server on SDK major zero,
  only a matching SDK version qualifies for prebuilt reuse. An older
  prebuild falls back to source. That is not a guarantee for packages
  with no buildable source.
- Mutable apps can rebuild when stale. An installed npm app is not rebuilt
  for SDK drift. Same-major bundles can still run. A mismatched major
  reports `compatible: false` without necessarily stopping the server.
- Mutable host artifacts have their own freshness checks. Delivery checks
  metadata, size and digest. Do not relax them for an old consumer.

The [regression matrix](regression.md#archived-consumers) executes original
bundled helpers. The [installed package test](../../apps/server/test/services/plugins/plugin-app-bundle.test.ts)
checks the .324 app bytes across two loads while a deliberately unusable
stale server prebuild falls back to valid source. This is a fixture in
a disposable installation, not a live registry or desktop test.

## Proposed support and deprecation windows

These are **not current commitments**. Start a window only after a
replacement ships with migration instructions and the change is announced.

- Preview source: provide at least one published SDK release of notice
  before a future incompatible rename. Keep old preview **bundles** in
  the regression matrix; source notice is not permission to break them.
- Stable source and installed V1 entries: carry them through the first
  stable major. Deprecate in documentation first. Remove no earlier than
  the next major and at least 12 months after notice, whichever is later,
  with a separate decision and a tested upgrade path.
- Artifact formats: maintain readers independently of the writer. Before
  retiring a reader, ship a migration and rollback path and apply the
  stable-entry window. Include npm installations without editable sources.

## Before publishing `@get-bb/plugin` 1.0

The new package has its own version number, so its 1.0 does not touch the
major check on `@get-bb/plugin-sdk`. That check would only matter if the old
SDK itself moved to 1.0, which is not planned.

- Run the [archived bundle replay](regression.md) without rebuilding anything.
- Archive the final contracts (`node packages/plugin/scripts/contracts.mjs
  --archive`) after the version stops being a prerelease.
- Upgrade and roll back a real installed server, browser and machine.
- Publish `@get-bb/plugin-sdk` first: the new package depends on it.
