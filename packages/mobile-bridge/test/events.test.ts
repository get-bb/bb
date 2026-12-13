import { describe, expect, it } from "vitest";
import {
  buildPageNavigationEvent,
  parseShellToPageEvent,
} from "../src/index.js";

describe("shared prompts on a live page", () => {
  it("only uses a typed prompt when the page advertises it", () => {
    const text = "Try C++ & C# at https://example.test/?a=1&b=2 %26";
    const path = "/?initialPrompt=" + encodeURIComponent(text);
    expect(buildPageNavigationEvent(path, ["navigate"])).toEqual({
      type: "navigate",
      path,
    });
    expect(
      buildPageNavigationEvent(path, ["navigate", "shared-prompt"]),
    ).toEqual({ type: "shared-prompt", text });
  });

  it("does not silently send an oversized path to an older page", () => {
    const path = "/?initialPrompt=" + encodeURIComponent("界".repeat(8000));
    expect(buildPageNavigationEvent(path, ["navigate"])).toBeNull();
  });

  it("keeps ordinary links, including other composer parameters, as navigation", () => {
    for (const path of [
      "/" + "x".repeat(4095),
      "/?initialPrompt=hello&projectId=p1",
      "/?initialPrompt=hello#section",
    ]) {
      const event = buildPageNavigationEvent(path, [
        "navigate",
        "shared-prompt",
      ]);
      expect(event).toEqual({ type: "navigate", path });
      expect(parseShellToPageEvent(event)).toEqual(event);
    }
  });

  it("bounds the decoded UTF-16 field and rejects extra fields", () => {
    const event = { type: "shared-prompt", text: "🐝".repeat(4000) };
    expect(parseShellToPageEvent(event)).toEqual(event);
    expect(
      parseShellToPageEvent({ ...event, text: event.text + "!" }),
    ).toBeNull();
    expect(parseShellToPageEvent({ ...event, path: "/" })).toBeNull();
    expect(parseShellToPageEvent({ ...event, text: "  " })).toBeNull();
  });

  it("only upgrades a well-formed, single legacy prompt", () => {
    const path = "/?initialPrompt=" + "界".repeat(8000);
    expect(parseShellToPageEvent({ type: "navigate", path })).toEqual({
      type: "shared-prompt",
      text: "界".repeat(8000),
    });
    const long = "/?initialPrompt=" + "x".repeat(4096);
    for (const invalid of [
      path + "x",
      long + "&other=1",
      long + "#hash",
      long + "%",
      "/other" + path,
      "/" + path,
    ]) {
      expect(
        parseShellToPageEvent({ type: "navigate", path: invalid }),
      ).toBeNull();
    }
    expect(
      parseShellToPageEvent({ type: "navigate", path, extra: true }),
    ).toBeNull();
  });
});
