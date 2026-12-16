# Private service pilots

These entries use the unpublished `@get-bb/plugin` workspace. Keep them out
of the official catalog and distributable built-ins: a copy of the shipping
plugin must still work with just its public SDK and registry dependencies.

## Keep Awake

The [server](keep-awake/server.ts) injects `Hosts`, `StorageKv`, `Cli` and
`keep-awake/machine`. It runs the [same policy](../../plugins/keep-awake/reconcile.ts)
as the shipping plugin, with one extra read before deciding whether to write.
A worker can have requested a hold while its child is restarting. In that
case the server should leave the supervisor alone unless the user changed
the selection. If a write loses its reply, the next pass reads the current
request; the transport never resends a command.

The [worker](keep-awake/worker.ts) runs the [same controller](../../plugins/keep-awake/controller.ts).
It owns a single lease and power assertion for its generation. Only its
paired server can set the hold. Disconnects do not remove a service.
A reconnect requests a fresh pass; an unexpected exit schedules one with
backoff. Stopping the plugin cancels the loop and disposes the workers.

### Reproduce the pilot

From a prepared checkout, run:

```sh
pnpm exec turbo run test --filter=@bb/integration-tests -- fake/keep-awake-services.test.ts
pnpm exec turbo run test --filter=bb-plugin-keep-awake
```

The first command installs real bundles on disposable servers and uses
real daemon workers. Only the platform process adapter is replaced with
a journal. It also compares the original CLI help, refusal and status with
the same commands on the new server. The second tests the shipping preview UI, CLI, worker and
policy, including fake macOS and Windows process adapters.

[buildKeepAwake](keep-awake/build.ts) takes a **new directory** and the
target bb version. By default it builds the real server and worker. Its
private package ID is `keep-awake-pilot`, not the reserved `keep-awake`.
Never install a second power controller alongside the shipping plugin.
For a disposable test, select each generation separately at build time.
The preview uses the same configuration methods with the fork owner.
Both generations keep the same `configuration` key under that owner.
Disable before replacing the pair. A service server waits for a missing
machine contract; a preview server paired with a service worker is refused
before activation. Restore the original pair and enable to roll back.

The services pair uses the existing Installed Plugins service controls,
`plugins.experimental_callService` and `bb plugin call`. For example:

```sh
bb plugin call keep-awake/configuration getConfiguration
bb plugin call keep-awake/configuration setConfiguration --input '{"enabled":false,"selection":{"mode":"all"}}'
```

For a selection use `{"mode":"selected","hostIds":["host_1"]}`. The
shipping settings screen and `bb keep-awake` remain on the preview; this
machine proof does not switch defaults or replace those controls.
