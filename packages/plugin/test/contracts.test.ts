import { it, expect, vi, expectTypeOf } from "vitest";
import {
  pluginServiceManifestSchema,
  type PluginServiceManifest,
} from "@bb/domain/plugin-service-contract";
import * as v from "valibot";
import { z } from "zod";
import {
  defineService,
  describeService,
  describeServices,
  method,
  state,
  local,
  event,
  hook,
  slot,
  type Implementation,
  type MachineCallOptions,
  type ServiceClient,
  type SlotProps,
  type Listeners,
  type RefreshPath,
  type Provider,
} from "../src/index.js";
import { execute } from "../src/execute.js";
import { parseRefresh } from "../src/refresh.js";

const Tasks = defineService(
  "tasks",
  {
    list: state({
      id: v.picklist(["proj_1", "proj_10"]),
      input: v.object({ page: v.number() }),
      output: v.array(v.string()),
    }),
    get: state({
      id: z.string().regex(/^task_/u),
      output: z.string().nullable(),
    }),
    openCount: state({ output: v.number() }),
    create: method({
      input: z.object({ title: z.string() }),
      output: z.string(),
    }),
    changed: event(v.object({ id: v.string() })),
    beforeDispatch: hook({
      input: z.string(),
      output: z.enum(["wait", "reject", "proceed"]),
    }),
    connection: local<() => Map<string, string>>(),
  },
  { version: "2.0.0", range: "^2" },
);
const View = defineService(
  "tasks/view",
  { rowBadge: slot<{ taskId: string }>() },
  { on: "app" },
);
const Machine = defineService(
  "keep-awake/machine",
  {
    setEnabled: method({ input: v.boolean(), output: v.boolean() }),
    internal: local<() => string>(),
  },
  { on: "host" },
);

it("produces loader-compatible snapshots without validators or implementation code", () => {
  const manifest: PluginServiceManifest = describeServices({
    inject: [Tasks],
    optional: [Machine],
    provides: [View],
  });
  expect(
    pluginServiceManifestSchema.parse(JSON.parse(JSON.stringify(manifest))),
  ).toEqual(manifest);
  expect(manifest.inject[0].range).toBe("^2");
  expect(manifest.inject[0].contract.members.get.schema).toMatchObject({
    id: { type: "string", pattern: "^task_" },
  });
  expect(manifest.inject[0].contract.members.changed.schema).toMatchObject({
    input: { type: "object" },
  });
  expect(
    manifest.inject[0].contract.members.beforeDispatch.schema,
  ).toMatchObject({ output: { enum: ["wait", "reject", "proceed"] } });
  expect(manifest.provides[0].members.rowBadge).toEqual({
    kind: "slot",
    schema: {},
  });
  expect(manifest.optional[0].contract.runtime).toBe("host");
  expect(JSON.stringify(manifest)).not.toContain("~standard");
  expect(() => defineService("unscoped", { bad: slot() })).toThrow("app");
  expect(() => defineService("tasks", { then: local() })).toThrow("member");
  expect(() => defineService("a:b", { get: local() })).toThrow("ID");
});

it("keeps declaration-only methods and listener paths separate from provider handles", () => {
  type Client = ServiceClient<typeof Tasks>;
  expectTypeOf<keyof Client>().toEqualTypeOf<
    "get" | "list" | "openCount" | "create" | "connection"
  >();
  expectTypeOf<Client["get"]>().toEqualTypeOf<
    (id: string) => Promise<string | null>
  >();
  expectTypeOf<Client["list"]>().toEqualTypeOf<
    (id: "proj_1" | "proj_10", input: { page: number }) => Promise<string[]>
  >();
  expectTypeOf<Client["connection"]>().toEqualTypeOf<
    () => Map<string, string>
  >();
  expectTypeOf<keyof Implementation<typeof Tasks>>().toEqualTypeOf<
    keyof Client
  >();
  expectTypeOf<keyof Listeners<typeof Tasks>>().toEqualTypeOf<
    "tasks/changed" | "tasks/beforeDispatch"
  >();
  expectTypeOf<
    Parameters<Provider<typeof Tasks>["refresh"]>[0]
  >().toEqualTypeOf<RefreshPath<typeof Tasks>>();
  expectTypeOf<RefreshPath<typeof Tasks>>().toEqualTypeOf<
    | "openCount"
    | "get"
    | `get/${string}`
    | "list"
    | "list/proj_1"
    | "list/proj_10"
  >();
  expectTypeOf<SlotProps<typeof View, "rowBadge">>().toEqualTypeOf<{
    taskId: string;
  }>();
  type Target = ServiceClient<typeof Machine, "server">;
  expectTypeOf<keyof Target>().toEqualTypeOf<"setEnabled">();
  expectTypeOf<Target["setEnabled"]>().toEqualTypeOf<
    (
      hostId: string,
      input: boolean,
      options?: MachineCallOptions,
    ) => Promise<boolean>
  >();
});

it("rejects malformed refreshes and round-trips escaped separators without prefix matching", () => {
  expect(parseRefresh(Tasks, "openCount")).toEqual({ name: "openCount" });
  expect(parseRefresh(Tasks, "list")).toEqual({ name: "list" });
  expect(parseRefresh(Tasks, "list/proj_1")).toEqual({
    name: "list",
    id: "proj_1",
  });
  expect(parseRefresh(Tasks, "get/task_a%2Fb%25")).toEqual({
    name: "get",
    id: "task_a/b%",
  });
  for (const path of [
    "get/",
    "get/task_a/b",
    "get/task_%",
    "get/task_%2fb",
    "get/task_%41",
    "get/not_a_task",
    "list/proj_100",
    "openCount/1",
    "create",
    "changed",
    "connection",
    "bad",
    "toString",
  ])
    expect(() => parseRefresh(Tasks, path), path).toThrow();
});

it("rejects invalid arguments before invocation, validates answers and never retries a call", async () => {
  const signal = new AbortController().signal;
  const run = vi.fn(() => ["ok"]);
  const list = Tasks.members.list;
  for (const args of [
    ["proj_1"],
    ["proj_3", { page: 1 }],
    ["proj_1", { page: "bad" }],
  ])
    await expect(execute(list, args, run, signal)).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
  await expect(
    execute(list, ["proj_1", { page: 2 }], run, signal),
  ).resolves.toEqual(["ok"]);
  expect(run).toHaveBeenCalledExactlyOnceWith("proj_1", { page: 2 });
  const invalid = vi.fn(() => "no");
  await expect(
    execute(Tasks.members.beforeDispatch, ["message"], invalid, signal),
  ).rejects.toThrow("output");
  expect(invalid).toHaveBeenCalledTimes(1);
  await expect(
    execute(Tasks.members.changed, [{ id: 3 }], invalid, signal),
  ).rejects.toThrow("input");
  const controller = new AbortController();
  await expect(
    execute(
      Tasks.members.openCount,
      [],
      () => {
        controller.abort();
        return 1;
      },
      controller.signal,
    ),
  ).rejects.toThrow();
});

it("rejects unknown settings and malformed defaults at manifest preflight", () => {
  const manifest = describeServices({});
  for (const settings of [
    { onChange: { type: "number", label: "reserved" } },
    { max: { type: "number", label: "Max", default: "4" } },
    { name: { type: "string", label: "Name", secret: true } },
    { count: { type: "number", label: "Count", restart: "yes" } },
  ])
    expect(
      pluginServiceManifestSchema.safeParse({ ...manifest, settings }).success,
    ).toBe(false);
});
it("refuses validators that cannot be published portably", () => {
  const schema = {
    "~standard": {
      vendor: "fixture",
      version: 1 as const,
      validate: (value: unknown) => ({ value }),
    },
  };
  const describe = () =>
    describeService(defineService("test", { read: state({ output: schema }) }));
  expect(describe).toThrow("JSON Schema support");
  const output = vi.fn<() => Record<string, unknown>>(() => ({
    $ref: "elsewhere",
  }));
  Object.assign(schema["~standard"], { jsonSchema: { output } });
  expect(describe).toThrow("local references");
  output.mockReturnValue({ data: "a".repeat(128 * 1024) });
  expect(describe).toThrow("128 KiB");
});
