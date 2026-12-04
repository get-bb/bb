import { describe, expect, it } from "vite-plus/test";

import {
  knownToolResultIndicatesFailure,
  summarizeKnownToolCalls,
  type KnownToolSummaryCall,
} from "./knownToolSummary.ts";

function call(
  outcome: KnownToolSummaryCall["outcome"],
  output?: unknown,
): KnownToolSummaryCall {
  return { input: {}, output, outcome };
}

describe("summarizeKnownToolCalls", () => {
  it("counts the secrets asked for, and says so when none was given", () => {
    expect(
      summarizeKnownToolCalls("secret-request", [
        call("completed"),
        call("completed"),
      ]),
    ).toEqual({ label: "Asked for 2 secrets", failedCount: 0 });
    expect(
      summarizeKnownToolCalls("secret-request", [call("unfinished")]),
    ).toEqual({
      label: "Tried to ask for 1 secret",
      failedCount: 0,
    });
  });

  it("counts rendered pages, and a result that is an error as a failure", () => {
    expect(
      summarizeKnownToolCalls("html-render", [call("completed")]).label,
    ).toBe("Rendered 1 HTML page");
    expect(
      summarizeKnownToolCalls("html-render", [
        call("completed"),
        call("completed", {
          isError: true,
          content: [{ type: "text", text: "bad" }],
        }),
      ]),
    ).toEqual({ label: "Rendered 1 HTML page", failedCount: 1 });
  });
});

describe("knownToolResultIndicatesFailure", () => {
  it("reads errors returned as data, in an MCP envelope or as JSON text", () => {
    expect(knownToolResultIndicatesFailure({ isError: true })).toBe(true);
    expect(knownToolResultIndicatesFailure('{"error":"nope"}')).toBe(true);
    expect(
      knownToolResultIndicatesFailure([
        { type: "text", text: '{"_tag":"SecretFailure"}' },
      ]),
    ).toBe(true);
    expect(
      knownToolResultIndicatesFailure({ structuredContent: { ok: true } }),
    ).toBe(false);
  });
});
