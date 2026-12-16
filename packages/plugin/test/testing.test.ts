import { it, expect, expectTypeOf, vi } from "vitest";
import * as v from "valibot";
import {
  defineService,
  event,
  local,
  method,
  state,
  type Implementation,
  type ServiceClient,
} from "../src/index.js";
import { testProvider } from "../src/testing.js";

const Notes = defineService("notes", {
  read: state({ id: v.string(), output: v.string() }),
  save: method({
    user: true,
    id: v.string(),
    input: v.pipe(v.string(), v.minLength(1)),
    output: v.string(),
  }),
  who: local<() => string>(),
  changed: event(v.string()),
});
const implementation: Implementation<typeof Notes> = {
  read(id) {
    return this.pluginId + ":" + id;
  },
  save(id, text) {
    return (
      ("userId" in this ? this.userId : this.pluginId) + ":" + id + ":" + text
    );
  },
  who() {
    return "here";
  },
};

it("exercises the real validators and restricts simulated user calls in types and JavaScript", async () => {
  const { signal } = new AbortController();
  const plugin = testProvider(Notes, implementation, {
    pluginId: "reader",
    signal,
  });
  const user = testProvider(Notes, implementation, {
    userId: "operator",
    signal,
  });
  expectTypeOf(plugin).toEqualTypeOf<ServiceClient<typeof Notes>>();
  expectTypeOf<keyof typeof user>().toEqualTypeOf<"save">();
  expect(Object.keys(user)).toEqual(["save"]);
  expect(Object.keys(plugin)).toEqual(["read", "save", "who"]);
  expect(await plugin.read("p")).toBe("reader:p");
  expect(await user.save("p", "text")).toBe("operator:p:text");
  expect(await plugin.save("p", "text")).toBe("reader:p:text");
  await expect(user.save("", "text")).rejects.toThrow("unchanged string ID");
  await expect(user.save("p", "")).rejects.toThrow("Invalid service input");
  await expect(Reflect.apply(user.save, undefined, ["p"])).rejects.toThrow(
    "number of service arguments",
  );
  await expect(
    testProvider(
      Notes,
      { ...implementation, save: () => JSON.parse("42") },
      { pluginId: "bad", signal },
    ).save("p", "text"),
  ).rejects.toThrow("Invalid service output");
});

it("refuses invalid caller identities and non-server contracts from untyped code", () => {
  const { signal } = new AbortController();
  const invoke = (service: unknown, caller: unknown) =>
    Reflect.apply(testProvider, undefined, [service, implementation, caller]);
  expect(() => invoke(Notes, { signal })).toThrow("one test identity");
  expect(() => invoke(Notes, { pluginId: "  ", signal })).toThrow(
    "test caller",
  );
  expect(() => invoke(Notes, { userId: "owner" })).toThrow("test caller");
  expect(() =>
    invoke({ ...Notes, runtime: "host" }, { pluginId: "reader", signal }),
  ).toThrow("server provider");
});

it("rejects incomplete and ambiguous fixtures and does not retry aborted writes", async () => {
  const controller = new AbortController();
  const caller = { pluginId: "author", signal: controller.signal };
  expect(() =>
    testProvider(
      Notes,
      { ...implementation, changed: () => {} } as Implementation<typeof Notes>,
      caller,
    ),
  ).toThrow("Invalid implementation");
  expect(() =>
    testProvider(Notes, {} as Implementation<typeof Notes>, caller),
  ).toThrow("Missing implementation");
  const both = { ...caller, userId: "owner" };
  expect(() => testProvider(Notes, implementation, both)).toThrow(
    "one test identity",
  );
  const write = vi.fn(() => {
    controller.abort();
    return "committed";
  });
  const plugin = testProvider(
    Notes,
    { ...implementation, save: write },
    caller,
  );
  expect(plugin.who()).toBe("here");
  await expect(plugin.save("p", "")).rejects.toThrow("Invalid service input");
  expect(write).not.toHaveBeenCalled();
  await expect(plugin.save("p", "valid")).rejects.toThrow();
  await expect(plugin.save("p", "again")).rejects.toThrow();
  expect(() => plugin.who()).toThrow();
  expect(write).toHaveBeenCalledTimes(1);
});
