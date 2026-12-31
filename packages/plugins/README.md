# @get-bb/plugins

The services of bb's own plugins. Import one to use or extend that plugin.

```sh
npm install @get-bb/plugins@next
```

```tsx
import { definePlugin, useObserve, useService } from "@get-bb/plugin/app";
import { Tasks, TasksView } from "@get-bb/plugins/tasks";

function Status({ taskId }: { taskId: string }) {
  const task = useObserve(useService(Tasks).get(taskId));
  return <p>{task.data?.status}</p>;
}

export default definePlugin({
  inject: [Tasks, TasksView],
  apply(ctx) {
    ctx.tasksView.detailSection.add({ id: "status", component: Status });
  },
});
```

| Import                             | Services             |
| ---------------------------------- | -------------------- |
| `@get-bb/plugins/bb-harness`       | `HarnessAgents`      |
| `@get-bb/plugins/tasks`            | `Tasks`, `TasksView` |
| `@get-bb/plugins/git`              | `Git`, `GitDiff`     |
| `@get-bb/plugins/github-pr-status` | `PullRequestStatus`  |
| `@get-bb/plugins/provider-retry`   | `ProviderRetry`      |
| `@get-bb/plugins/provider-usage`   | `UsageSources`       |
| `@get-bb/plugins/skills`           | `SkillsView`         |
| `@get-bb/plugins/connect`          | `Connect`            |
| `@get-bb/plugins/mcp`              | `Mcp`                |
| `@get-bb/plugins/account`          | `Account`            |
| `@get-bb/plugins/account-pool`     | `PoolRoute`          |

The package has only descriptions of services, not the plugins. Your plugin
starts when the plugin that provides the service runs.
