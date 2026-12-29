import { expect, it } from "vitest";
import {
  createFakePluginHost,
  startPlugin,
} from "@get-bb/plugin/bb-only/testing";
import memoryPlugin from "./server";

async function setup() {
  const host = createFakePluginHost({ pluginId: "memory" });
  await startPlugin(memoryPlugin, { bb: host.bb });
  const { experimental_people: people, runCli, callRpc } = host.harness;
  const add = async (scope: "global" | "project", name: string) => {
    const result = await runCli(
      `add --scope ${scope} --name ${name} --summary ${name} --details d --reason r --kind fact --json`.split(
        " ",
      ),
      { projectId: "proj_1", threadId: "thr_1" },
    );
    return { ...result, memory: JSON.parse(result.stdout || "{}").memory };
  };
  const names = async () => {
    const { memories } = (await callRpc("listMemories")) as {
      memories: { name: string }[];
    };
    return memories.map(({ name }) => name).sort();
  };
  const instructionsFor = (readers?: unknown) =>
    host.harness.registrations.instructionProvider?.({
      threadId: "thr_1",
      projectId: "proj_1",
      ...(readers === undefined ? {} : { experimental_readers: readers }),
    } as never) as string;
  return { ...host, people, add, names, instructionsFor };
}

it("keeps the memories of each person apart, and shares those of a project", async () => {
  const { people, add, names } = await setup();
  const ann = people.add("Ann", { proj_1: "editor" });
  const ben = people.add("Ben");
  await add("global", "owners-own");
  await add("project", "of-project");
  await people.as(ann, () => add("global", "anns-own"));

  expect(await names()).toEqual(["of-project", "owners-own"]);
  expect(await people.as(ann, names)).toEqual(["anns-own", "of-project"]);
  expect(await people.as(ben, names)).toEqual([]);
});

it("lets only people who work in a project change its memories", async () => {
  const { people, add, harness } = await setup();
  const viewer = people.add("Vic", { proj_1: "viewer" });
  const stranger = people.add("Sam");
  const { memory } = await add("project", "of-project");
  const { memory: own } = await add("global", "owners-own");
  const remove = (id: string) =>
    harness.callRpc("deleteMemory", { id, expectedVersion: 1 });

  await expect(people.as(viewer, () => remove(memory.id))).rejects.toThrow(
    "editor role",
  );
  await expect(people.as(stranger, () => remove(memory.id))).rejects.toThrow(
    "not found",
  );
  await expect(people.as(viewer, () => remove(own.id))).rejects.toThrow(
    "not found",
  );
  expect(
    (await people.as(viewer, () => add("project", "by-viewer"))).exitCode,
  ).not.toBe(0);
});

it("tells an agent only what all who write to it may know", async () => {
  const { people, add, instructionsFor } = await setup();
  const ann = people.add("Ann", { proj_1: "editor" });
  await add("global", "owners-own");
  await add("project", "of-project");
  await people.as(ann, () => add("global", "anns-own"));

  expect(instructionsFor()).toContain("owners-own");
  const forAnn = instructionsFor({ person: ann, project: true });
  expect(forAnn).toContain("anns-own");
  expect(forAnn).toContain("of-project");
  expect(forAnn).not.toContain("owners-own");
  const forSeveral = instructionsFor({ person: null, project: false });
  expect(forSeveral).not.toContain("anns-own");
  expect(forSeveral).not.toContain("owners-own");
  expect(forSeveral).not.toContain("of-project");
});
