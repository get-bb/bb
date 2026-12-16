import { definePlugin } from "@get-bb/plugin/server";
import { serverServices } from "./api.js";
import { Tasks } from "@get-bb/tasks-api";
import type { RefreshPath } from "@get-bb/plugin";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createStore } from "../../../plugins/tasks/api/index.js";
import { registerTasks } from "../../../plugins/tasks/server.js";
import { watchTasks, type Change } from "./store.js";

export default async function tasksPlugin(bb: BbPluginApi) {
  let notify: ((changes: Change[]) => void) | undefined;
  const store = watchTasks(createStore(bb), (changes) => notify?.(changes));
  await registerTasks(bb, store);
  return definePlugin({
    ...serverServices,
    apply(ctx) {
      const { tasks } = store;
      const owner = ctx.provide(Tasks, {
        get: (id) => tasks.getTask(id) ?? null,
        getByKey: (key) => tasks.getTaskByKey(key) ?? null,
        list: (projectId, filters) =>
          tasks.listTasksPage({ ...filters, projectId }),
        projects: () => tasks.listProjects(),
        openCount: () => store.openTaskCount(),
      });
      ctx.effect(() => {
        notify = (changes) => {
          if (ctx.signal.aborted) return;
          const paths = new Set<RefreshPath<typeof Tasks>>();
          for (const change of changes) {
            if (change.kind === "projects") {
              paths.add("projects");
              continue;
            }
            const { event, count } = change;
            if (count) paths.add("openCount");
            paths.add(`get/${event.id}`);
            paths.add(`list/${event.projectId}`);
            if (event.kind === "moved")
              paths.add(`list/${event.previousProjectId}`);
          }
          for (const path of paths) owner.refresh(path);
          for (const change of changes) {
            if (change.kind === "task")
              void owner
                .emit("changed", change.event)
                .catch((error: unknown) => {
                  if (!ctx.signal.aborted)
                    ctx.log.warn(
                      "Task change handler failed: " + String(error),
                    );
                });
          }
        };
        return () => {
          notify = undefined;
        };
      });
    },
  });
}
