import type { ComponentType } from "react";
import { fakeService } from "@get-bb/plugin/testing";
import {
  loadPluginApp,
  renderSlot,
  type RenderSlotOptions,
} from "@get-bb/plugin/bb-only/testing/app";
import { TasksUi } from "./shared/contract.js";

export const app = await loadPluginApp(() => import("./app.js"), {
  pluginId: "tasks",
});

const PREFIX = "svc.tasks.ui.";

export function renderTasks<Props extends object>(
  registration: { component: ComponentType<Props> },
  props: NoInfer<Props>,
  { rpc = {}, ...options }: RenderSlotOptions = {},
) {
  const tasks = fakeService(TasksUi, rpc);
  const slot = renderSlot(registration, props, {
    pluginId: "tasks",
    appContext: app,
    ...options,
    services: [tasks],
  });
  return {
    ...slot,
    get rpcCalls() {
      return slot.rpcCalls.map(({ method, input }) => ({
        method: method.slice(PREFIX.length),
        input,
      }));
    },
    refreshTags(tags: readonly string[]) {
      tasks.refreshTags(tags);
      return slot.settled();
    },
  };
}
