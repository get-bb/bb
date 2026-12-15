// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { PluginSidebarThreadIndicator } from "@get-bb/plugin-sdk";
import { SIDEBAR_WORKING_STATUS_COLOR_CLASS } from "@bb/shared-ui/sidebar-row-classes";
import { ThreadStatusGlyph } from "./ThreadStatusGlyph";

afterEach(() => {
  cleanup();
});

function glyphClasses(label: string): string[] {
  const labelled = screen.getByLabelText(label);
  const root = labelled.closest("[data-motion]") ?? labelled;
  return Array.from(root.classList);
}

describe("ThreadStatusGlyph", () => {
  it.each([
    ["runtime", "Thread working"],
    ["unread-error", "Unread thread failed"],
    ["waiting-for-input", "Thread needs user input"],
  ] satisfies [PluginSidebarThreadIndicator, string][])(
    "keeps %s ahead of a row status",
    (indicator, label) => {
      render(
        <ThreadStatusGlyph
          indicator={indicator}
          rowStatus={{ icon: "AiContentGenerator01", label: "Improving" }}
        />,
      );

      expect(screen.getByLabelText(label)).not.toBeNull();
      expect(screen.queryByLabelText("Improving")).toBeNull();
    },
  );

  it.each([
    ["runtime", "Thread working"],
    ["working-draft", "Thread working with unsubmitted draft"],
    ["workflow", "Workflow running"],
    ["background-agent", "Background agent running"],
    ["background-command", "Background command running"],
    ["plan-mode", "Plan mode active"],
  ] satisfies [PluginSidebarThreadIndicator, string][])(
    "draws %s in the unread accent color only when unread",
    (indicator, label) => {
      const { rerender } = render(<ThreadStatusGlyph indicator={indicator} />);
      expect(glyphClasses(label)).toContain(SIDEBAR_WORKING_STATUS_COLOR_CLASS);

      rerender(<ThreadStatusGlyph indicator={indicator} unread />);
      const classes = glyphClasses(label);
      expect(classes).toContain("text-timeline-accent");
      expect(classes).not.toContain(SIDEBAR_WORKING_STATUS_COLOR_CLASS);
    },
  );

  it("draws a running row status in the unread accent color when unread", () => {
    const rowStatus = {
      icon: "AiContentGenerator01",
      label: "Improving",
      tone: "running",
    } as const;
    const { rerender } = render(
      <ThreadStatusGlyph indicator="unread-success" rowStatus={rowStatus} />,
    );
    const pulse = () =>
      screen.getByLabelText("Improving").closest("[data-motion]")
        ?.parentElement;
    expect(Array.from(pulse()?.classList ?? [])).toContain("text-success");

    rerender(
      <ThreadStatusGlyph
        indicator="unread-success"
        rowStatus={rowStatus}
        unread
      />,
    );
    expect(Array.from(pulse()?.classList ?? [])).toContain(
      "text-timeline-accent",
    );
    expect(Array.from(pulse()?.classList ?? [])).not.toContain("text-success");
  });

  it("keeps non-working glyphs in their own colors when unread", () => {
    const { rerender } = render(
      <ThreadStatusGlyph indicator="unread-success" unread />,
    );
    expect(glyphClasses("Unread thread succeeded")).not.toContain(
      "text-timeline-accent",
    );

    rerender(<ThreadStatusGlyph indicator="waiting-for-input" unread />);
    expect(glyphClasses("Thread needs user input")).not.toContain(
      "text-timeline-accent",
    );

    rerender(
      <ThreadStatusGlyph
        indicator="unread-success"
        rowStatus={{ icon: "AiContentGenerator01", label: "Ready" }}
        unread
      />,
    );
    expect(glyphClasses("Ready")).not.toContain("text-timeline-accent");
  });
});
