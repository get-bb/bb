import { ProviderEnvironment } from "../src/providers.js";
import { expect, it, expectTypeOf } from "vitest";
import * as v from "valibot";
import {
  defineService,
  event,
  state,
  method,
  hook,
  describeServices,
} from "../src/index.js";
import {
  THREAD_CHANGE_KINDS,
  PROJECT_CHANGE_KINDS,
  ENVIRONMENT_CHANGE_KINDS,
  HOST_CHANGE_KINDS,
  SYSTEM_CHANGE_KINDS,
} from "@bb/domain";
import {
  ThreadChanges,
  ServerConnection,
  ProjectChanges,
  EnvironmentChanges,
  HostChanges,
  SystemChanges,
} from "../src/changes.js";
import { Agents } from "../src/agents.js";
import { definePlugin } from "../src/server.js";

it("derives server aliases, listeners, handles and child grants without running an entry", () => {
  const Tasks = defineService("tasks", {
    list: state({ id: v.picklist(["project"]), output: v.array(v.string()) }),
    changed: event(v.object({ id: v.string() })),
  });
  const Gate = defineService("queue/dispatch-gate", {
    before: hook({ input: v.string(), output: v.picklist(["wait", "reject"]) }),
    recheck: method({ output: v.number() }),
  });
  const declaration = definePlugin({
    inject: [Gate],
    optional: [Tasks],
    apply(ctx) {
      expectTypeOf<keyof typeof ctx>().toEqualTypeOf<
        | "settings"
        | "signal"
        | "log"
        | "on"
        | "inject"
        | "provide"
        | "effect"
        | "pluginId"
        | "queueDispatchGate"
      >();
      ctx.on("queue/dispatch-gate/before", (id) =>
        id.length ? "wait" : "reject",
      );
      ctx.inject([Tasks], (child) => {
        child.on("tasks/changed", ({ id }) => ctx.log.info(id));
        expectTypeOf(child.tasks.list("project")).toEqualTypeOf<
          Promise<string[]>
        >();
      });
      // @ts-expect-error Optional services belong to the child only.
      ctx.tasks.list("project");
      // @ts-expect-error Methods are not listeners.
      ctx.on("queue/dispatch-gate/recheck", () => {});
      // @ts-expect-error A listener must provide a valid decision.
      ctx.on("queue/dispatch-gate/before", () => "skip");
      // @ts-expect-error A reader cannot dispatch hooks.
      ctx.queueDispatchGate.listeners("before");
      // @ts-expect-error An import does not grant provision.
      ctx.provide(Tasks, { list: () => [] });
    },
  });
  expect(declaration.services).toEqual(
    describeServices({ inject: [Gate], optional: [Tasks] }),
  );
  definePlugin({
    provides: [Tasks],
    apply(ctx) {
      const tasks = ctx.provide(Tasks, {
        list(id) {
          expectTypeOf(id).toEqualTypeOf<"project">();
          expectTypeOf(this.pluginId).toBeString();
          return [];
        },
      });
      tasks.whileObserved("list", (id, signal) => {
        expectTypeOf(id).toEqualTypeOf<"project">();
        expectTypeOf(signal).toEqualTypeOf<AbortSignal>();
      });
      tasks.refresh("list/project");
      // @ts-expect-error Events are not state.
      tasks.refresh("changed");
      // @ts-expect-error No unchecked IDs.
      tasks.refresh("list/other");
      // @ts-expect-error Invalid event payload.
      void tasks.emit("changed", { id: 1 });
    },
  });
});

it("tracks all five SDK change vocabularies", () => {
  for (const [service, kinds] of [
    [ThreadChanges, THREAD_CHANGE_KINDS],
    [ProjectChanges, PROJECT_CHANGE_KINDS],
    [EnvironmentChanges, ENVIRONMENT_CHANGE_KINDS],
    [HostChanges, HOST_CHANGE_KINDS],
    [SystemChanges, SYSTEM_CHANGE_KINDS],
  ] as const)
    expect(service.members.changed.input.entries.changes.item.options).toEqual(
      kinds,
    );
});
it("requires a provider ID, permits resource detail selection and rejects connection selectors", () => {
  definePlugin({
    inject: [ThreadChanges, ServerConnection, ProviderEnvironment],
    apply(ctx) {
      type Required = Parameters<
        typeof ctx.on<"providers/environment/entries">
      >;
      expectTypeOf<Required[2]>().toEqualTypeOf<{
        id: string;
        signal?: AbortSignal;
      }>();
      type Select = Parameters<typeof ctx.on<"threads/changes/changed">>[2];
      type Connection = Parameters<
        typeof ctx.on<"system/connection/changed">
      >[2];
      expectTypeOf<NonNullable<Select>["id"]>().toEqualTypeOf<
        string | undefined
      >();
      expectTypeOf<NonNullable<Connection>["id"]>().toEqualTypeOf<undefined>();
    },
  });
});
it("infers validated agent input and restricts selection to the session projection", () => {
  const entry = definePlugin({
    inject: [Agents],
    apply(ctx) {
      expectTypeOf<keyof typeof ctx.agents>().toEqualTypeOf<"tool">();
      ctx.agents.tool({
        name: "lookup",
        description: "Find a note",
        input: v.strictObject({ id: v.optional(v.string(), "latest") }),
        execute({ id }, call) {
          expectTypeOf(id).toBeString();
          expectTypeOf(call.signal).toEqualTypeOf<AbortSignal>();
          return id;
        },
      });
      ctx.on("agents/configure", (session) => {
        expectTypeOf<keyof typeof session>().toEqualTypeOf<
          "thread" | "project" | "origin"
        >();
        expectTypeOf(session.origin.pluginId).toEqualTypeOf<string | null>();
        return { tools: ["lookup"], skills: [] };
      });
    },
  });
  expect(entry.services.inject[0].contract.members).toMatchObject({
    tool: { kind: "local" },
    configure: { kind: "hook" },
  });
});

it("infers configured values, defaults and unset optional settings", () => {
  const entry = definePlugin({
    settings: {
      region: {
        type: "string",
        label: "Region",
        required: true,
        restart: true,
      },
      max: { type: "number", label: "Capacity", default: 4 },
      limit: { type: "boolean", label: "Use limit" },
    },
    apply(ctx) {
      expectTypeOf(ctx.settings.region).toBeString();
      expectTypeOf(ctx.settings.limit).toEqualTypeOf<boolean | undefined>();
      ctx.settings.onChange((next, previous) => {
        expectTypeOf(next.max).toBeNumber();
        expectTypeOf(previous.region).toBeString();
      });
      // @ts-expect-error Settings are read-only.
      ctx.settings.max = 2;
      // @ts-expect-error No undeclared settings.
      ctx.log.info(ctx.settings.unknown);
    },
  });
  expect(entry.services.settings?.region.required).toBe(true);
});

it("keeps integer ranges in the artifact without narrowing the value to the default", () => {
  const integer = { min: 1, max: 32 };
  const entry = definePlugin({
    settings: {
      runs: { type: "number", label: "Active runs", default: 4, integer },
      cap: { type: "number", label: "Upper limit", integer },
    },
    apply(ctx) {
      expectTypeOf(ctx.settings.runs).toBeNumber();
      expectTypeOf(ctx.settings.cap).toEqualTypeOf<number | undefined>();
      ctx.settings.onChange((next, previous) => {
        expectTypeOf(next.runs).toBeNumber();
        expectTypeOf(previous.cap).toEqualTypeOf<number | undefined>();
      });
    },
  });
  integer.max = 100;
  expect(entry.services.settings?.runs).toMatchObject({
    integer: { min: 1, max: 32 },
    default: 4,
  });
});

it("infers literal select choices and snapshots their ordered values", () => {
  const options = ["6 hours", "24 hours", "No limit"] as const;
  const entry = definePlugin({
    settings: {
      maximumWait: {
        type: "select",
        label: "Wait",
        options,
        default: "6 hours",
      },
      optionalChoice: {
        type: "select",
        label: "Choice",
        options: ["on", "off"],
      },
    },
    apply(ctx) {
      expectTypeOf(ctx.settings.maximumWait).toEqualTypeOf<
        (typeof options)[number]
      >();
      expectTypeOf(ctx.settings.optionalChoice).toEqualTypeOf<
        "on" | "off" | undefined
      >();
      ctx.settings.onChange((next, previous) => {
        expectTypeOf(next.maximumWait).toEqualTypeOf<
          (typeof options)[number]
        >();
        expectTypeOf(previous.optionalChoice).toEqualTypeOf<
          "on" | "off" | undefined
        >();
      });
    },
  });
  const wait = entry.services.settings?.maximumWait;
  if (wait?.type !== "select") throw Error("Missing selector");
  expect(wait.options).toEqual(options);
  expect(wait.options).not.toBe(options);
});

it("distinguishes owner and installed plugin callers only on public operations", () => {
  const Board = defineService("board", {
    list: state({ user: true, output: v.string() }),
    next: method({ output: v.number() }),
  });
  const def = definePlugin({
    provides: [Board],
    apply(ctx) {
      ctx.provide(Board, {
        list() {
          if ("userId" in this) {
            expectTypeOf(this.userId).toBeString();
            return this.userId;
          }
          return this.pluginId;
        },
        next() {
          // @ts-expect-error A private operation has no end-user principal.
          return this.userId.length;
        },
      });
    },
  });
  const { members } = def.services.provides[0];
  expect(members.list.user).toBe(true);
  expect(members.next.user).toBeUndefined();
  expect(() => defineService("machine", Board.members, { on: "host" })).toThrow(
    "server",
  );
});
