# Tasks API (private pilot)

`@get-bb/tasks-api` exports **contracts**, not the installed Tasks plugin.
The development tarball works with the matching `@get-bb/plugin` tarball.
Neither package is published. Installing the API alone does not start a
provider, create a database or mount a view. The stock V1 Tasks entry does
not yet offer these contracts.

The [server pilot](../plugin-pilots/tasks/server.ts) adds these reads to
the existing Tasks commands and store in **one** installation. It runs as
`tasks-pilot` in disposable profiles, not against your usual Tasks data.
Its [installed test](../../tests/integration/fake/tasks-services.test.ts)
builds the pilot and copies only its package metadata and artifacts into
a temporary server. Run it from the bb checkout:

```sh
pnpm exec turbo run test --filter=@bb/integration-tests -- fake/tasks-services.test.ts
pnpm exec turbo run test --filter=@bb/plugin-pilots
```

The second suite checks the transaction boundary and exact refresh paths.
For example, moving a parent and child changes both keys and both project
lists, but not the open count. A failed transaction sends no event. This is
a provider migration, not a change to stock V1 behavior or packaging.

The [app pilot](../plugin-pilots/tasks/app.tsx) wraps the existing Tasks
page. It offers `TasksView.detailSection` in Properties (including compact
layouts) and `TasksView.rowBadge` in the list and board. Each outlet passes
only `{ taskId }`. Use that ID to observe your own service. Do not rely on a
row staying mounted while scrolling, on a display key remaining the same,
or on access to a Tasks component, DOM node or storage namespace.

## Read current tasks

```ts
import { definePlugin } from "@get-bb/plugin/server";
import { Tasks } from "@get-bb/tasks-api";

export default definePlugin({
  inject: [Tasks],
  apply(ctx) {
    ctx.on("tasks/changed", async ({ id }) => {
      const task = await ctx.tasks.get(id);
      if (task) ctx.log.info(task.key + ": " + task.status);
    });
  },
});
```

The contract is `tasks@1.0.0`, independent of the package version.
Each read also supports the authenticated owner through `bb plugin call`
and `sdk.plugins.experimental_callService` when a provider is installed.

| Operation                  | Result                                                                                     |
| -------------------------- | ------------------------------------------------------------------------------------------ |
| `get(taskId)`              | Current summary, or `null` if deleted or missing.                                          |
| `getByKey("APP-12")`       | One lookup by canonical uppercase display key. Save the returned ID, not the key.          |
| `projects()`               | Projects with their Tasks IDs, names and prefixes.                                         |
| `list(projectId, filters)` | One page of summaries and a nullable `nextCursor`. Use `{}` for the first unfiltered page. |
| `openCount()`              | Count of open tasks across projects.                                                       |

The IDs for tasks and projects are uppercase ULIDs, not keys, project
prefixes or bb workspace IDs. A task keeps its ID across moves. Read
`get(id)` again to resolve its current key and project. A summary contains
`id`, `key`, `projectId`, `title`, `status`, `priority` and `parentTaskId`,
not comments, description, label links or implementation metadata.

To enumerate tasks, read each project and page until `nextCursor` is
`null`. Supply each non-null cursor only with the same project and filters.
Do not combine pages after an invalidation. Filters include `statuses`,
`priorities`, `search`, `sort` (manual, priority or due), `parentTaskId`
(`null` for roots) and `limit` (1–500). A project refresh targets every
observed page and filter of that project, not similar-looking IDs.

`tasks/changed` carries `id`, `projectId` and `kind` (`created`, `updated`,
`moved` or `deleted`). Moves carry `previousProjectId` as well as the new
project. Deletions identify the former project. Events are live hints, not
a history. Reconcile stored IDs on activation and after missed changes.
Never interpret a failed read or an unavailable provider as a deletion.

See [Task Dependencies](../../examples/service-plugins/task-dependencies/README.md)
for a standalone consumer, including cross-project moves and recovery after
a missed deletion.

## Contribute UI

Inject `TasksView` (`tasks/view@1.0.0`) in the app entry. Add a component
with `ctx.tasksView.detailSection.add({ id, component })` or
`ctx.tasksView.rowBadge.add({ id, component })`. Both components receive
`{ taskId: string }`. Read your own injected services from the component;
the outlet does not grant access to the owner's dependencies. Store links
in your own plugin, not a Tasks label or a DOM attribute.

## Verify the package

Run `pnpm exec turbo run test --filter=@get-bb/tasks-api` in the repository.
The external reader test packs the two packages and their schema dependencies,
installs them offline in a temporary directory, compiles a strict TypeScript
consumer and compares its manifest with the source declarations. It uses
neither the implementation nor React.
