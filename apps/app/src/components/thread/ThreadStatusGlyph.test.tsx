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
      expect(glyph.classList.contains("animate-shine-icon")).toBe(false);
    },
  );

  it.each([
    ["runtime", "Thread working", false],
    ["workflow", "Workflow running", true],
    ["plan-mode", "Plan mode active", true],
  ] satisfies [PluginSidebarThreadIndicator, string, boolean][])(
    "keeps %s styled as working",
    (indicator, label, expectsShine) => {
      render(<ThreadStatusGlyph indicator={indicator} />);

      const glyph = screen.getByLabelText(label);
      expect(glyph.classList.contains(SIDEBAR_WORKING_STATUS_COLOR_CLASS)).toBe(
        true,
      );
      expect(glyph.classList.contains("animate-shine-icon")).toBe(expectsShine);
    },
  );
});
