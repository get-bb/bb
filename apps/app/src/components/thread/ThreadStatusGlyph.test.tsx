// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { PluginSidebarThreadIndicator } from "@get-bb/plugin-sdk";
import {
  SIDEBAR_SUCCESS_STATUS_COLOR_CLASS,
  SIDEBAR_WORKING_STATUS_COLOR_CLASS,
} from "@bb/shared-ui/sidebar-row-classes";
import { ThreadStatusGlyph } from "./ThreadStatusGlyph";

afterEach(() => {
  cleanup();
});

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
    ["background-command", "Thread ready; background command running"],
    ["background-agent", "Thread ready; background agent running"],
  ] satisfies [PluginSidebarThreadIndicator, string][])(
    "renders %s as ready rather than working",
    (indicator, label) => {
      render(<ThreadStatusGlyph indicator={indicator} />);

      const glyph = screen.getByLabelText(label);
      expect(glyph.classList.contains(SIDEBAR_SUCCESS_STATUS_COLOR_CLASS)).toBe(
        true,
      );
      expect(glyph.classList.contains(SIDEBAR_WORKING_STATUS_COLOR_CLASS)).toBe(
        false,
      );
      expect(glyph.closest("[data-motion]")).toBeNull();
    },
  );

  it.each([
    ["runtime", "Thread working", "spin"],
    ["workflow", "Workflow running", "shine"],
    ["plan-mode", "Plan mode active", "shine"],
  ] satisfies [PluginSidebarThreadIndicator, string, string][])(
    "keeps %s styled as working",
    (indicator, label, motion) => {
      render(<ThreadStatusGlyph indicator={indicator} />);

      const glyph = screen
        .getByLabelText(label)
        .closest(`[data-motion="${motion}"]`);
      expect(
        glyph?.classList.contains(SIDEBAR_WORKING_STATUS_COLOR_CLASS),
      ).toBe(true);
    },
  );
});
