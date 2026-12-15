import { expect, it, vi } from "vitest";
import { limits as original } from "bb-plugin-concurrency-limit/configuration.js";
import { limits } from "./limits.js";

vi.mock(
  "../../plugins/concurrency-limit/server.js",
  () => import("./limits.js"),
);
await import("../../plugins/concurrency-limit/server.test.js");

it("projects the flat member map onto the existing wire contract", () => {
  expect(limits.key).toBe(original.key);
  for (const name of ["configuration", "update"] as const) {
    const { input: _input, ...ported } = limits.methods[name];
    const { input: _original, ...expected } = original.methods[name];
    expect(ported).toEqual(expected);
  }
  expect(Object.keys(limits.options.events ?? {})).toEqual(["changed"]);
  expect(limits.options.channels).toEqual(original.options.channels);
});
