import { definePlugin } from "@get-bb/plugin/server";
import {
  ProjectWorkspace,
  ProjectExecution,
  ProjectAttachments,
} from "@get-bb/plugin/projects";

export default definePlugin({
  inject: [ProjectWorkspace, ProjectExecution, ProjectAttachments],
  apply(ctx) {
    const observe: unknown = Reflect.get(
      globalThis,
      "__bbTestProjectWorkspace",
    );
    if (typeof observe !== "function")
      throw Error("Missing project workspace observer");
    ctx.effect(() => {
      observe({
        workspace: ctx.projectsWorkspace,
        execution: ctx.projectsExecution,
        attachments: ctx.projectsAttachments,
      });
    });
  },
});
