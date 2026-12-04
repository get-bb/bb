import { describe, expect, it } from "vite-plus/test";

import {
  KNOWN_TOOL_NAMES,
  resolveKnownToolDefinition,
  resolveKnownToolId,
  resolveKnownToolPresentation,
} from "./knownTools.ts";

describe("known tools", () => {
  it("names the agent's request_secret and the timeline's html_render", () => {
    expect([...KNOWN_TOOL_NAMES]).toEqual(["request_secret", "html_render"]);
    expect(resolveKnownToolPresentation("request_secret")).toEqual({
      displayName: "Ask for a secret",
      logo: "do-code",
    });
    expect(resolveKnownToolPresentation("html_render")).toEqual({
      displayName: "Render an HTML page",
      logo: "do-code",
    });
    expect(resolveKnownToolDefinition("request_secret")?.summaryAction).toBe(
      "secret-request",
    );
  });

  it("reads a title that ends in completed as the tool's name", () => {
    expect(resolveKnownToolId("html_render completed")).toBe("html_render");
    expect(resolveKnownToolId(" request_secret Complete ")).toBe(
      "request_secret",
    );
  });

  it("leaves every other tool to the generic renderer", () => {
    for (const name of [
      "visual",
      "bash",
      "mcp__github__search_issues",
      "",
      null,
      undefined,
    ]) {
      expect(resolveKnownToolPresentation(name), String(name)).toBeNull();
    }
  });
});
