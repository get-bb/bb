import { definePlugin } from "@get-bb/plugin/server";
import {
  Projects,
  ProjectEdits,
  ProjectSources,
} from "@get-bb/plugin/projects";

export default definePlugin({
  inject: [Projects, ProjectEdits, ProjectSources],
  apply(ctx) {
    const observe: unknown = Reflect.get(globalThis, "__bbTestProjects");
    if (typeof observe !== "function") throw Error("Missing project observer");
    ctx.effect(() => {
      observe({
        projects: ctx.projects,
        edits: ctx.projectsEdits,
        sources: ctx.projectsSources,
      });
    });
  },
});
