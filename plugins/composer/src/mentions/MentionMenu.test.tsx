// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExperimentalComposerMentionSuggestion } from "@get-bb/plugin-sdk/app";
import { MentionMenu } from "./MentionMenu";

afterEach(cleanup);

describe("MentionMenu", () => {
  it("numbers rows across groups so keyboard selection follows display order", () => {
    const path = (name: string): ExperimentalComposerMentionSuggestion => ({
      kind: "path",
      key: name,
      text: name,
      mention: {
        kind: "path",
        source: "workspace",
        entryKind: "file",
        path: name,
        label: name,
      },
    });
    render(
      <MentionMenu
        state={{
          trigger: "mention",
          state: {
            kind: "results",
            refreshing: false,
            groups: [
              { key: "a", label: "A", suggestions: [path("one"), path("two")] },
              { key: "b", label: "B", suggestions: [path("three")] },
            ],
          },
        }}
        selectedIndex={2}
        onApply={vi.fn()}
      />,
    );

    expect(screen.getByText("three").closest("button")?.className).toContain(
      "bg-state-active",
    );
    expect(screen.getByText("two").closest("button")?.className).not.toContain(
      "bg-state-active",
    );
  });
});
