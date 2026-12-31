import { describe, expect, it } from "vitest";
import {
  createFakePluginHost,
  startPlugin,
} from "@get-bb/plugin/bb-only/testing";
import { Tasks } from "./contract";
import plugin, { TASKS_PLUGIN_VERSION } from "./server";
import { TasksUi } from "./shared/contract";

describe("Tasks plugin scaffold", () => {
  it("registers the CLI and RPC surfaces after opening plugin storage", async () => {
    const { bb, harness } = createFakePluginHost({ pluginId: "tasks" });

    await startPlugin(plugin, { bb });

    expect(harness.logEntries).toEqual([
      {
        level: "info",
        message: `Tasks ${TASKS_PLUGIN_VERSION} loaded`,
      },
    ]);
    await expect(harness.callRpc("ping", null)).resolves.toEqual({
      ok: true,
      version: TASKS_PLUGIN_VERSION,
    });
    await expect(harness.runCli(["status"])).resolves.toEqual({
      exitCode: 0,
      stdout: `Tasks ${TASKS_PLUGIN_VERSION}`,
      stderr: "",
    });
    await expect(harness.runCli(["status", "--json"])).resolves.toEqual({
      exitCode: 0,
      stdout: JSON.stringify({
        name: "Tasks",
        version: TASKS_PLUGIN_VERSION,
      }),
      stderr: "",
    });

    await harness.dispose();
  });

  it("tells other plugins the names of projects and labels", async () => {
    const started = await startPlugin(plugin);
    const ui = started.service(TasksUi);
    const tasks = started.service(Tasks, "estimates");
    expect(await tasks.projects()).toEqual([]);
    const { project } = await ui.createProject({
      name: "Site",
      prefix: "SITE",
      color: "#0000ff",
    });
    const { id } = project;
    expect(await tasks.projects()).toMatchObject([
      { id, name: "Site", prefix: "SITE", linkedBbProjectId: null },
    ]);
    await ui.createLabel({ projectId: id, name: "bug", color: "#ff0000" });
    expect(await tasks.labels(id)).toMatchObject([{ name: "bug" }]);
    await started.stop();
  });
});
