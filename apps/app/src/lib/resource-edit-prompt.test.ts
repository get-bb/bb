import { describe, expect, it } from "vitest";
import { buildPluginEditThreadPrompt } from "@/lib/resource-edit-prompt";
import { initialPromptSeedFromComposer } from "@/lib/initial-prompt-seed";

describe("resource edit thread prompts", () => {
  it("points the thread at the writable resource with a path mention", () => {
    expect(
      initialPromptSeedFromComposer(
        buildPluginEditThreadPrompt({
          name: "Pattern Atlas",
          path: "/Users/me/plugins/pattern-atlas/",
        }),
        null,
      ),
    ).toEqual({
      text: 'Edit the bb plugin "Pattern Atlas" at @/Users/me/plugins/pattern-atlas/. I want to ',
      mentions: [
        {
          start: 38,
          end: 71,
          resource: {
            kind: "path",
            source: "workspace",
            entryKind: "directory",
            path: "/Users/me/plugins/pattern-atlas",
            label: "pattern-atlas",
          },
        },
      ],
    });
  });

  it("refuses a kindless plugin mention when core seeds the draft", () => {
    expect(() =>
      initialPromptSeedFromComposer(
        [{ provider: "notes", id: "n1", label: "Note" }],
        null,
      ),
    ).toThrow('Mention "Note" has no kind and no plugin to resolve it.');
  });
});
