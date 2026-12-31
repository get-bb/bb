import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  contextKey,
  defineService,
  event,
  hook,
  local,
  method,
  slot,
  state,
  Threads,
  component,
  reactHook,
} from "../index.js";
import { definePlugin as app } from "../app.js";
import { definePlugin as host } from "../host.js";
import { definePlugin as server } from "../server.js";

const apply = () => {};
const Tasks = defineService("tasks", { close: method() });
const View = defineService("tasks/view", { row: slot() }, { on: "app" });
const Machine = defineService(
  "tasks/machine",
  { run: method() },
  { on: "host" },
);

describe("defineService", () => {
  it.each(["Tasks", "tasks/", "tasks:rows", "tasks/view/row", "", "-tasks"])(
    "rejects the id %j",
    (id) => expect(() => defineService(id, { a: method() })).toThrow(/id/),
  );
  it("gives a service a version of its own", () => {
    const members = { now: method() };
    expect(defineService("clock", members).version).toBe("1.0");
    expect(defineService("clock", members, { version: "0.3" }).version).toBe(
      "0.3",
    );
    for (const version of ["1", "1.2.3", "^1.0", "01.0", ""])
      expect(() => defineService("clock", members, { version })).toThrow(
        "Use two numbers",
      );
    expect(
      defineService("clock/machine", members, { on: "host", version: "2.1" }),
    ).toMatchObject({ on: "host", version: "2.1" });
  });

  it("accepts the ids that official plugins already have", () => {
    expect(defineService("bb--git", { a: method() }).id).toBe("bb--git");
    expect(contextKey("bb--git")).toBe("bbGit");
    expect(contextKey("keep-awake/machine")).toBe("keepAwakeMachine");
  });
  it.each([
    ["a slot on the server", { a: slot() }, "server", /on: "app"/],
    ["a method in the app", { a: method() }, "app", /cannot run in the app/],
    ["a component on the server", { A: component() }, "server", /on: "app"/],
    ["a hook on a machine", { useA: reactHook() }, "host", /on: "app"/],
    ["a component without a capital", { a: component() }, "app", /capital/],
    ["a hook without use", { task: reactHook() }, "app", /starts with "use"/],
    [
      "a state on a machine",
      { a: state({ output: z.string() }) },
      "host",
      /cannot run on a machine/,
    ],
    [
      "a hook on a machine",
      { a: hook({ input: z.string(), output: z.string() }) },
      "host",
      /cannot run on a machine/,
    ],
    ["its own exited event", { exited: event(z.string()) }, "host", /reserved/],
    [
      "a retryable method on the server",
      { a: method({ retryable: true }) },
      "server",
      /on: "host"/,
    ],
    ["no members", {}, "server", /no members/],
    ["a member named then", { then: method() }, "server", /Invalid member/],
  ] as const)("rejects %s", (_name, members, on, message) =>
    expect(() => defineService("tasks", members, { on })).toThrow(message),
  );
});

describe("definePlugin", () => {
  it("names the mistake while the file loads", () => {
    expect(() => server({ inject: [undefined as never], apply })).toThrow(
      /not a service/,
    );
    expect(() => server({ inject: [Tasks, Tasks], apply })).toThrow(/twice/);
    expect(() => server({ inject: [View], apply })).toThrow(/runs in the app/);
    expect(() => app({ provides: [Tasks as never], apply })).toThrow(
      /runs in the server entry/,
    );
    expect(() => host({ provides: [Tasks as never], apply })).toThrow(
      /runs in the server entry/,
    );
    expect(() => server({ inject: [Tasks], provides: [Tasks], apply })).toThrow(
      /cannot also depend/,
    );
    expect(() =>
      server({
        inject: [
          defineService("a-b", { x: method() }),
          defineService("a/b", { x: method() }),
        ],
        apply,
      }),
    ).toThrow(/both be ctx.aB/);
    expect(() =>
      server({ inject: [defineService("log", { x: method() })], apply }),
    ).toThrow(/reserved/);
  });
  it("lets a server entry use core and machine services", () => {
    const entry = server({ inject: [Threads, Machine], apply });
    expect(entry.inject.map(({ id }) => id)).toEqual([
      "threads",
      "tasks/machine",
    ]);
  });
  it("tells an older bb to update instead of failing silently", () => {
    expect(() =>
      (app({ apply }) as unknown as { setup(): void }).setup(),
    ).toThrow("newer version of bb");
  });
});

it("keeps local members off the wire", () => {
  const service = defineService("tasks", { format: local<() => string>() });
  expect(service.members.format).toEqual({ kind: "local" });
});

it("needs a title for a part that other plugins can replace", () => {
  expect(() => slot({ replaceable: { title: " " } })).toThrow(
    "A replaceable slot needs a title to show in Settings",
  );
});
