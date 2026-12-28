import {
  createFakePluginHost,
  startPlugin,
} from "@get-bb/plugin/bb-only/testing";
import { fakeService } from "@get-bb/plugin/testing";
import { Tasks } from "@get-bb/plugins/tasks";
import { afterEach, describe, expect, it } from "vitest";
import { TaskDependencies } from "./contract.js";
import plugin from "./server.js";
import { makeTask } from "./test-task.js";

let dispose: () => Promise<void> = async () => {};
afterEach(() => dispose());

async function start() {
  const all = new Map([1, 2, 3].map((n) => [makeTask(n).id, makeTask(n)]));
  const tasks = fakeService(Tasks, {
    get: (id) => all.get(id) ?? null,
    byKey: (key) => [...all.values()].find((task) => task.key === key) ?? null,
    canEdit: () => true,
  });
  const { bb, harness } = createFakePluginHost({
    pluginId: "bb--task-dependencies",
  });
  dispose = () => harness.dispose();
  const started = await startPlugin(plugin, { bb, services: [tasks] });
  const [one, two, three] = [...all.keys()] as [string, string, string];
  return {
    all,
    tasks,
    harness,
    service: started.service(TaskDependencies),
    one,
    two,
    three,
    change: (id: string) =>
      tasks.emit("changed", { id, projectId: makeTask(1).projectId }),
  };
}

describe("task dependencies", () => {
  it("links two tasks and lists the open blockers", async () => {
    const { service, all, one, two } = await start();
    await service.add(one, { blockerId: two });
    expect(await service.links(one)).toMatchObject({
      blockedBy: [{ key: "ABC-2" }],
      blocks: [],
    });
    expect(await service.links(two)).toMatchObject({
      blockedBy: [],
      blocks: [{ key: "ABC-1" }],
    });
    expect(await service.blocked()).toEqual({ [one]: ["ABC-2"] });
    all.set(two, { ...all.get(two)!, status: "done" });
    expect(await service.blocked()).toEqual({});
    await service.remove(one, { blockerId: two });
    expect(await service.links(one)).toEqual({ blockedBy: [], blocks: [] });
  });

  it("refuses a circle, also through another task", async () => {
    const { service, one, two, three } = await start();
    await service.add(one, { blockerId: two });
    await service.add(two, { blockerId: three });
    await expect(service.add(three, { blockerId: one })).rejects.toThrow(
      "would block each other",
    );
    await expect(service.add(one, { blockerId: one })).rejects.toThrow(
      "cannot block itself",
    );
    await expect(
      service.add(one, { blockerId: makeTask(9).id }),
    ).rejects.toThrow("must exist");
  });

  it("drops the links of a deleted task and tells the other side", async () => {
    const { service, all, one, two, change } = await start();
    await service.add(one, { blockerId: two });
    const seen: unknown[] = [];
    const links = service.links(one);
    const stop = links.subscribe(() => seen.push(links.getSnapshot()));
    await expect
      .poll(() => seen.at(-1))
      .toMatchObject({ data: { blockedBy: [{ key: "ABC-2" }] } });
    all.delete(two);
    await change(two);
    await expect
      .poll(() => seen.at(-1))
      .toEqual({ status: "ready", data: { blockedBy: [], blocks: [] } });
    stop();
    all.set(two, makeTask(2));
    expect(await service.links(one)).toEqual({ blockedBy: [], blocks: [] });
  });

  it("works from the command line", async () => {
    const { harness } = await start();
    const added = await harness.runCli(["add", "ABC-1", "ABC-2"]);
    expect(added).toMatchObject({ exitCode: 0 });
    expect(added.stdout).toContain("ABC-2  Task 2");
    const missing = await harness.runCli(["show", "ABC-9"]);
    expect(missing.exitCode).not.toBe(0);
    expect(missing.stderr).toContain("Task not found: ABC-9");
  });
});
