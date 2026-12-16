# Task Dependencies

This private example works against the [Tasks contracts](../../../packages/tasks-api/README.md).
It is a separate plugin, **not** the marketplace plugin from
[#9937](https://github.com/get-bb/bb/issues/9937). It never writes to Tasks.

## Try the server example

From a bb checkout with dependencies already installed, run:

```sh
pnpm exec turbo run test --filter=@bb/integration-tests -- fake/task-dependencies.test.ts
```

The [fixture](../../../tests/integration/helpers/task-dependencies.ts)
copies this project outside the workspace, installs local API tarballs
offline, and compiles it with strict NodeNext resolution. Only this example's
own entry is evaluated to capture its declarations at build time. It packs
the Tasks pilot and this plugin separately and installs both without
source files, author dependencies or lifecycle scripts. The test uses an
isolated server, not your usual Tasks data. The SDK and API versions in
`package.json` are private test builds, not available on npm.

On a development instance with both installed, create tasks `API-1` and
`WEB-1` in different projects. Find the permanent ID of `API-1` and use
it as `TASK_ID`. The second command makes `WEB-1` a prerequisite of `API-1`:

```sh
bb plugin call tasks getByKey --id API-1
bb plugin call task-dependencies link --id "$TASK_ID" --input '{"blockerKey":"WEB-1"}'
bb plugin call task-dependencies blockers --id "$TASK_ID"
```

In **Plugins → Installed → Service operations**, use the same operation,
ID and JSON input. Methods run as you. The equivalent product SDK call is:

```ts
await sdk.plugins.experimental_callService({
  contractId: "task-dependencies",
  member: "link",
  id: taskId,
  input: { blockerKey: "WEB-1" },
});
```

## What the extension owns

- `blockers(id)` returns the task summaries this task depends on.
  `blocks(id)` returns the tasks waiting on it. Closed tasks remain linked.
- `link(id, { blockerId })` and `link(id, { blockerKey })` reject unknown
  tasks, self-links and cycles. `unlink(id, { blockerId })` uses the permanent
  ID. Both commands return `false` for a no-op. Commands are serialized.
- The extension saves only ID pairs, in **its own** `storage/kv` namespace.
  The example is for small graphs: one value is limited to 256 KiB.
  It reads current keys, titles and statuses from Tasks instead of copying them.
- `tasks/changed` invalidates the affected neighbors. On activation the
  extension checks both ends of every saved link. Only a successful `null`
  lookup proves an endpoint is gone. A missing provider leaves the extension
  waiting. A failed read leaves the stored links intact.
