import { describe, expect, it } from "vitest";
import {
  promptInputSchema,
  providerPromptInputSchema,
  toProviderPromptInput,
} from "../src/shared-types.js";

describe("a prompt text item's caption", () => {
  it("labels an agent-only item", () => {
    expect(
      promptInputSchema.parse({
        type: "text",
        text: '[The person suggests working on the machine "bee".]',
        caption: "Hint: bee",
        visibility: "agent-only",
      }),
    ).toMatchObject({ caption: "Hint: bee", visibility: "agent-only" });
  });

  it("is left out of what a provider is given", () => {
    const captioned = promptInputSchema.parse({
      type: "text",
      text: "[context]",
      caption: "Hint: bee",
      visibility: "agent-only",
    });
    const plain = promptInputSchema.parse({ type: "text", text: "hello" });
    const file = promptInputSchema.parse({ type: "localFile", path: "/a.md" });

    expect(toProviderPromptInput(captioned)).toEqual({
      type: "text",
      text: "[context]",
      mentions: [],
      visibility: "agent-only",
    });
    expect(toProviderPromptInput(plain)).toBe(plain);
    expect(toProviderPromptInput(file)).toBe(file);
    expect(providerPromptInputSchema.parse(captioned)).not.toHaveProperty(
      "caption",
    );
  });

  it("is refused on an item the person sees, where it would be dropped", () => {
    const parsed = promptInputSchema.safeParse({
      type: "text",
      text: "hello",
      caption: "Hint: bee",
    });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.path).toEqual(["caption"]);
    expect(
      promptInputSchema.safeParse({
        type: "text",
        text: "hello",
        caption: "",
        visibility: "agent-only",
      }).success,
    ).toBe(false);
  });
});
