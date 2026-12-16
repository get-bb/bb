import {
  defineWorkspaceTestConfig,
  sharedWorkerProjects,
} from "../../vitest.shared.js";
export default defineWorkspaceTestConfig({
  test: {
    projects: sharedWorkerProjects({
      pkgDir: import.meta.dirname,
      name: "@get-bb/tasks-api",
      include: ["test/**/*.test.ts"],
    }),
  },
});
