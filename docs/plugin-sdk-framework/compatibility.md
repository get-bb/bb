# Plugin compatibility

V1 (`@get-bb/plugin-sdk`) is the API for new plugins until `@get-bb/plugin` 1.0
is stable. The same loader runs both. The support windows below are a proposal
for review; no removal date follows from this document.

| Plugin written with  | New work                               | What has to keep working                                                       |
| -------------------- | -------------------------------------- | ------------------------------------------------------------------------------ |
| `@get-bb/plugin` 1.x | Preview, `bb plugin new --preview-api` | From 1.0: source and bundles written for any release of the same major version |
| `@get-bb/plugin-sdk` | Default for `bb plugin new`            | Source and bundles, unrebuilt; `bb plugin migrate --api` lists what to change  |

A plugin that uses `@get-bb/plugin` needs `engines.bbPluginSdk` of `>=0.6.354`,
the first bb that can load it. The rest of this page covers plugins built with
`@get-bb/plugin-sdk`.

## What is supported today

There are three independent questions. A yes to one does not answer the others.

1. **Does this bb have the SDK that the plugin needs?** Set
   `engines.bbPluginSdk` to at least the newest feature that **any** entry uses.
   The [server](../../apps/server/src/services/plugins/sdk-compat.ts) checks
   semver first. It also accepts a valid range whose minimum is on the
   running major and no higher than the running version, even when an
   older exact pin or upper bound would normally exclude it. Invalid
   ranges fail. A passing range does not prove that the built files load.
2. **Which API does each entry use?** Look at what the entry exports, not at the
   package version or at another entry. One plugin can mix both APIs.
3. **Can this bb load the files?** Check the build metadata, file layout and
   runtime apart from the API. Do not edit metadata to force a match.

| Entry   | V1                        | `@get-bb/plugin`              | What has to keep working                                                                 |
| ------- | ------------------------- | ----------------------------- | ---------------------------------------------------------------------------------------- |
| Server  | A function that gets `bb` | `definePlugin` from `/server` | Activation, granted services, caller identity, disposal, install and rollback            |
| App     | `definePluginApp`         | `definePlugin` from `/app`    | Slot ownership, services in components and subscription cleanup                          |
| Machine | V1 host entry             | `definePlugin` from `/host`   | Both use host ABI 1. Preserve validated calls, per-call cancellation and worker lifetime |

The machine ABI and the daemon protocol have their own versions, apart from the
SDK version.

## Installed files

The [metadata reader](../../apps/server/src/services/plugins/app-bundle.ts)
checks the declared SDK major against the SDK version. Legacy metadata
can omit the format and identity fields. Formats 1 and 2 carry plugin ID,
plugin version and build identity; the build SDK must match the metadata.
Identity checks compare against the manifest. Only format 2 supports
split app files; entry chunks must belong to the declared set. Unknown
formats and malformed metadata fail validation. The format says nothing about
the API that a plugin uses.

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

The [archived bundle](regression.md#archived-v1-plugin) runs with the helpers it
was built with. The [installed package test](../../apps/server/test/services/plugins/plugin-app-bundle.test.ts)
serves an archived app file unchanged across two loads, while a stale server
build that cannot run falls back to valid source. This is a fixture in
a disposable installation, not a live registry or desktop test.

## Proposed support and deprecation windows

These are **not current commitments**. Start a window only after a
replacement ships with migration instructions and the change is announced.

- V1 source and installed V1 entries: carry them through the first
  stable major. Deprecate in documentation first. Remove no earlier than
  the next major and at least 12 months after notice, whichever is later,
  with a separate decision and a tested upgrade path.
- Artifact formats: maintain readers independently of the writer. Before
  retiring a reader, ship a migration and rollback path and apply the
  window for V1 entries. Include npm installations without editable sources.

## Before publishing `@get-bb/plugin` 1.0

The new package has its own version number, so its 1.0 does not touch the
major check on `@get-bb/plugin-sdk`. That check would only matter if the old
SDK itself moved to 1.0, which is not planned.

- Run the [archived bundle replay](regression.md) without rebuilding anything.
- Archive the final contracts (`node packages/plugin/scripts/contracts.mjs
  --archive`) after the version stops being a prerelease.
- Upgrade and roll back a real installed server, browser and machine.
- Publish `@get-bb/plugin-sdk` first: the new package depends on it.
