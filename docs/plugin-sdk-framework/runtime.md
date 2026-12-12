# Runtime comparison: keep the native binding for now

Historical probe: use the tree at `4f426f3540` to reproduce the two original
adapters below. The [loader experiment](cordis-loader.md) replaces the
server side of the comparison and uses the pinned rc.15 control.

Tested upstream `cordis@4.0.0-rc.12` (the Harness vendor baseline,
not its patches), and bb at #9636. Run from the root, with a disposable
npm prefix and no change to workspace dependencies:

```sh
pnpm exec turbo run build --filter=@get-bb/plugin-sdk
dir=$(mktemp -d)
npm install --prefix "$dir" --ignore-scripts --no-audit --no-fund cordis@4.0.0-rc.12
(cd packages/plugin-sdk && node scripts/compare-context.mjs "$dir/node_modules/cordis/lib/index.js")
```

The probe loads **the actual Provider Retry server entry** and the same
consumer for both adapters. The native adapter uses production ContextServices.
The Cordis adapter uses a real Context, inject, provide, get and fiber
disposal. Both use bb's fake product bindings, schema registrar and ordinary
entry builder, not a second transport. Both passed two install/withdraw
cycles: a missing service prevents consumer activation, the consumer sees
only its declared dependency, local getDecision and wire decision.get
agree, withdrawal cleans up exactly once, and a retained reference fails.

| Full browser export, esbuild ESM | Minified bytes | Gzip bytes |
| -------------------------------- | -------------: | ---------: |
| Cordis entry alone               |         30,254 |     10,661 |
| bb /next in 0.6.309              |         13,767 |      5,047 |
| bb /next in 0.6.312              |         13,031 |      4,844 |

This is a **size comparison of whole entries**, not an incremental runtime
cost or speed benchmark. A shared, server-only or tree-shaken Cordis would
have different costs. Do not charge Cordis to each plugin by assumption.
The stronger reason to keep native is the code we would still need:
capability filtering, explicit missing-dependency reporting, generation
guards, bb call attribution, separate entry lifetimes and transactional
replacement. The prototype adapts the first three; it is **not** a drop-in
replacement for the production graph. In particular, binding a provider
directly in the active root isn't bb's stage-then-commit operation. The
probe does not claim to test a failed hot swap in Cordis.

Keep the native graph, not another new framework. Reuse Cordis's compact
authoring conventions. Revisit if a shared runtime can delete the graph
and match rollback, ownership and worker lifetime tests without a second
policy implementation. The probe is manual, not a production dependency
or networked CI test.
