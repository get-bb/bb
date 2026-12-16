# Task Dependencies

This private example works against the [Tasks contracts](../../../packages/tasks-api/README.md).
It is a separate plugin, **not** the marketplace plugin from
[#9937](https://github.com/get-bb/bb/issues/9937). It never writes to Tasks.

## Build both plugins in isolation

From a bb checkout with dependencies already installed, run:

```sh
pnpm exec turbo run test --filter=@bb/integration-tests -- fake/task-dependencies.test.ts
```

The [fixture](../../../tests/integration/helpers/task-dependencies.ts)
copies this project outside the workspace, installs local API tarballs
offline, and compiles it with strict NodeNext resolution. It reads service
declarations from the example's server and app exports at build time,
before bundling each entry. It packs the Tasks pilot and this plugin
separately and installs both without
source files, author dependencies or lifecycle scripts. The test uses an
isolated server, not your usual Tasks data. The SDK and API versions in
`package.json` are private test builds, not available on npm.

To keep the two installable directories after running the test above,
run this in the same checkout (Node 22 or 24, POSIX shell):

```sh
cd tests/integration
node --conditions=source --import tsx --input-type=module -e '
  import { buildTasksPair } from "./helpers/task-dependencies.ts";
  import { mkdtemp } from "node:fs/promises";
  import { join } from "node:path";
  import { tmpdir } from "node:os";
  const dir = await mkdtemp(join(tmpdir(), "tasks-example-"));
  const { tasks, links } = await buildTasksPair(join(dir, "pair"), "0.0.0-dev");
  console.log(tasks, links);
'
```

Install each printed directory as a local plugin on a **test server built
from this branch**. The paths must be on the server machine. If you install
Task Dependencies first, expect it to wait for Tasks. Keep both directories
in place until you remove the plugins.

## Try it in Tasks

Use a disposable development instance with both **Tasks pilot** and
**Task Dependencies** installed. The stock Tasks package does not offer
these outlets. The independent app injects `TasksView` and its own `Links`
contract. Each outlet passes just `taskId`; the app never reads the Tasks DOM.

1. Create `API-1`, `WEB-1` and `WEB-2` across two projects. Open `API-1`.
   Under **Properties → Blocked by**, type `WEB-1` and press Enter or click
   **Add**. On narrow panels, find the form below the task controls.
2. Add `WEB-2`. Look for **Blocked · 2** on the list row and board card.
   Open `WEB-1` to see **Blocks → API-1**. Linking back would create a cycle.
3. Mark `WEB-1` done. Its link stays in Properties but only one open blocker
   counts. Reopen it and move it to the API project. Look for its new key,
   not a new link. Use the × next to a blocker to remove just that link.
4. Take the browser offline, rename a blocker from another client, then
   reconnect. The badge title should update without a page reload. Disable
   the extension: its section and badges should disappear, not the tasks.
   Delete a blocker while disabled, enable it again and check the stale
   link is gone. Removing and reinstalling under the same ID retains other
   links unless you explicitly clear the plugin's storage.

## Use the same operations outside Tasks

Find the permanent ID of `API-1` and use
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
