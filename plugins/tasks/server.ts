import { definePlugin } from "@get-bb/plugin/server";

import { createTasksAccess } from "./access";
import { createStore, registerHandlers } from "./api";
import { registerAttachments } from "./attachments";
import { registerTasksCli } from "./cli";
import { Tasks } from "./contract";
import { handlers as delegationHandlers } from "./delegate";
import { registerLifecycle } from "./lifecycle";
import { registerMentions } from "./mentions";
import { publicTasks } from "./public-tasks";
import {
  optional,
  required,
  type TaskRef,
  type TasksServices,
} from "./services";
import { TasksUi } from "./shared/contract";
import { taskChangedTags } from "./shared/tags";

const TASKS_PLUGIN_NAME = "Tasks";
export const TASKS_PLUGIN_VERSION = "0.1.2";

export default definePlugin({
  inject: required,
  optional,
  provides: [Tasks, TasksUi],
  async apply(ctx) {
    ctx.log.info(`${TASKS_PLUGIN_NAME} ${TASKS_PLUGIN_VERSION} loaded`);

    const services: TasksServices = {
      ...ctx,
      refresh(tags) {
        ui.refreshTags(tags);
        tasks.refreshTags(tags);
      },
      changed(changed, alsoRefresh = []) {
        services.refresh([...changed.flatMap(taskChangedTags), ...alsoRefresh]);
        for (const { id, projectId } of changed) announce({ id, projectId });
      },
    };
    const access = createTasksAccess(ctx, createStore(ctx.storage.sqlite()));
    const { store } = access;
    const handlers = registerHandlers(services, store);
    const ui = ctx.provide(TasksUi, {
      ...access.handlers(handlers),
      ...access.handlers(delegationHandlers(services, store)),
      ping: () => ({ ok: true as const, version: TASKS_PLUGIN_VERSION }),
    });
    const tasks = ctx.provide(
      Tasks,
      access.handlers({
        ...publicTasks(handlers),
        canEdit: (taskId: string) => access.canEdit(taskId),
      }),
    );
    function announce(task: TaskRef) {
      void tasks.emit("changed", task).catch((error: unknown) => {
        ctx.log.warn(`Could not announce task ${task.id}: ${String(error)}`);
      });
    }

    registerAttachments(services, store.tasks, { within: access.within });
    registerTasksCli({ ...services, cli: access.cli }, store, {
      name: TASKS_PLUGIN_NAME,
      version: TASKS_PLUGIN_VERSION,
    });
    registerMentions(services, store, access);
    await registerLifecycle(services, store);
  },
});
