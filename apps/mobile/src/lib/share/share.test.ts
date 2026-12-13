import {
  INITIAL_PROMPT_MAX_LENGTH,
  buildPageNavigationEvent,
} from "@bb/mobile-bridge";
import { describe, expect, it } from "vitest";
import { composeSeedFromShareIntent } from "./share-intent";

describe("composeSeedFromShareIntent", () => {
  it("puts a web URL after the text and never repeats it", () => {
    expect(
      composeSeedFromShareIntent({
        type: "weburl",
        text: "Look at this",
        webUrl: "https://example.com/x",
      }),
    ).toEqual({ initialPrompt: "Look at this\n\nhttps://example.com/x" });
    expect(
      composeSeedFromShareIntent({
        type: "weburl",
        text: "https://example.com/x",
        webUrl: "https://example.com/x",
      }),
    ).toEqual({ initialPrompt: "https://example.com/x" });
  });

  it("caps long shares at the composer limit so an open page can still take them", () => {
    const seed = composeSeedFromShareIntent({
      type: "text",
      text: "word ".repeat(2000) + "🐝",
    });
    expect(seed?.initialPrompt).toBe("word ".repeat(1600).trimEnd());
    const path = `/?initialPrompt=${encodeURIComponent(seed?.initialPrompt ?? "")}`;
    expect(
      buildPageNavigationEvent(path, ["navigate", "shared-prompt"]),
    ).toEqual({ type: "shared-prompt", text: seed?.initialPrompt });
    const emoji = composeSeedFromShareIntent({
      type: "text",
      text: "a" + "🐝".repeat(INITIAL_PROMPT_MAX_LENGTH),
    });
    expect(emoji?.initialPrompt).toBe("a" + "🐝".repeat(3999));
  });
});
