import { expect, test, vi } from "vitest";
import { testProgram } from "./authoring.js";
import type { RunProgram } from "./program.js";

test("a simulated case always supplies fixtures, never implicitly invokes live tools, and rejects mismatches", async () => {
  const signal = new AbortController().signal;
  const run = vi.fn<RunProgram>(async () => ({
    value: { complete: false },
    store: {},
  }));
  await expect(
    testProgram(run, "t", 'return wake("Final");', [], signal),
  ).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
  await expect(
    testProgram(
      run,
      "t",
      'return wake("Final");',
      [{ expect: "wake" }],
      signal,
    ),
  ).rejects.toThrow("expected wake, got silent");
  expect(run).toHaveBeenCalledWith(
    "t",
    expect.objectContaining({ fixtures: {}, store: {} }),
  );
});
