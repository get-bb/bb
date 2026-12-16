import { pluginServiceManifestSchema } from "@bb/domain/plugin-service-contract";
import {
  describeServices,
  type Listeners,
  type ServiceClient,
  type SlotProps,
} from "@get-bb/plugin";
import { it, expect, expectTypeOf } from "vitest";
import * as v from "valibot";
import {
  Tasks,
  TasksView,
  type TaskChange,
  type TaskFilters,
  type TaskPage,
  type TaskSummary,
} from "../src/index.js";

const id = "01HZZZZZZZZZZZZZZZZZZZZZZ1";
const projectId = "01HZZZZZZZZZZZZZZZZZZZZZZ2";
const row = {
  id,
  projectId,
  key: "APP-12",
  title: "A task",
  status: "in_review",
  priority: "none",
  parentTaskId: null,
};

it("keeps the supported read contract independent of editing and typed across both runtimes", () => {
  type Reader = ServiceClient<typeof Tasks>;
  expectTypeOf<keyof Reader>().toEqualTypeOf<
    "get" | "getByKey" | "list" | "projects" | "openCount"
  >();
  expectTypeOf<Reader["get"]>().toEqualTypeOf<
    (id: string) => Promise<TaskSummary | null>
  >();
  expectTypeOf<Reader["list"]>().toEqualTypeOf<
    (id: string, filters: TaskFilters) => Promise<TaskPage>
  >();
  expectTypeOf<
    Parameters<Listeners<typeof Tasks>["tasks/changed"]>[0]
  >().toEqualTypeOf<TaskChange>();
  expectTypeOf<SlotProps<typeof TasksView, "rowBadge">>().toEqualTypeOf<{
    taskId: string;
  }>();
  const manifest = describeServices({ inject: [Tasks, TasksView] });
  expect(
    pluginServiceManifestSchema.parse(JSON.parse(JSON.stringify(manifest))),
  ).toEqual(manifest);
  expect(
    manifest.inject.map(({ contract }) => [contract.id, contract.runtime]),
  ).toEqual([
    ["tasks", "server"],
    ["tasks/view", "app"],
  ]);
  expect(manifest.inject[0].contract.members.get).toMatchObject({
    kind: "state",
    user: true,
    schema: { id: { type: "string" } },
  });
  expect(Object.keys(manifest.inject[1].contract.members)).toEqual([
    "detailSection",
    "rowBadge",
  ]);
});

it("strips implementation fields and distinguishes missing tasks from invalid results", () => {
  const output = Tasks.members.get.output;
  expect(
    v.parse(output, { ...row, description: "extra", labelIds: [] }),
  ).toEqual(row);
  expect(v.parse(output, null)).toBeNull();
  expect(() => v.parse(output, { ...row, status: "unknown" })).toThrow();
  expect(() => v.parse(output, { ...row, key: "APP-00" })).toThrow();
  expect(() => v.parse(Tasks.members.get.id, row.key)).toThrow();
  expect(() => v.parse(Tasks.members.getByKey.id, id)).toThrow();
});

it("validates filters, cursor bounds and both sides of a move", () => {
  const filters = Tasks.members.list.input;
  for (const input of [
    { projectId },
    { cursor: "" },
    { limit: 0 },
    { limit: 501 },
    { limit: 1.5 },
    { statuses: ["blocked"] },
  ])
    expect(() => v.parse(filters, input)).toThrow();
  const query = { statuses: ["todo"], search: "UI", limit: 1, cursor: "next" };
  expect(v.parse(filters, query)).toEqual(query);
  const moved = { kind: "moved", id, projectId };
  expect(() => v.parse(Tasks.members.changed.input, moved)).toThrow();
  expect(
    v.parse(Tasks.members.changed.input, { ...moved, previousProjectId: id }),
  ).toMatchObject(moved);
  expect(() =>
    v.parse(Tasks.members.changed.input, {
      ...moved,
      kind: "deleted",
      previousProjectId: id,
    }),
  ).toThrow();
});
