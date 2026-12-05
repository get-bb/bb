import { describe, expect, it } from "vitest";
import {
  parsePromptMentionClipboardElement,
  promptMentionClipboardDataAttributes,
} from "../src/prompt/mentions/prompt-mention-clipboard.js";

function attributeElement(
  attributes: ReturnType<typeof promptMentionClipboardDataAttributes>,
): Pick<Element, "getAttribute"> {
  const values = new Map<string, string>(Object.entries(attributes));
  return { getAttribute: (name) => values.get(name) ?? null };
}

describe("parsePromptMentionClipboardElement", () => {
  it("preserves the typed trigger for a plugin mention copied from a pill", () => {
    const resource = {
      kind: "plugin" as const,
      pluginId: "github",
      icon: null,
      itemId: "issue:owner/repo#42",
      label: "#42 Fix login bug",
    };
    const element = attributeElement(
      promptMentionClipboardDataAttributes({
        resource,
        serializedText: "#42 Fix login bug",
      }),
    );

    expect(parsePromptMentionClipboardElement({ element })).toEqual({
      resource,
      serializedText: "#42 Fix login bug",
    });
  });

  it("rejects plugin mention clipboard text that does not match the resource label", () => {
    const element = attributeElement(
      promptMentionClipboardDataAttributes({
        resource: {
          kind: "plugin",
          pluginId: "github",
          icon: null,
          itemId: "issue:owner/repo#42",
          label: "#42 Fix login bug",
        },
        serializedText: "#999 Different issue",
      }),
    );

    expect(parsePromptMentionClipboardElement({ element })).toBeNull();
  });
});
