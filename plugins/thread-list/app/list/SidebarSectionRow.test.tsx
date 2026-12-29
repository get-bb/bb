// @vitest-environment jsdom

import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeSidebarThread } from "../model/fixtures.js";
import type {
  SidebarSplitLayout,
  SidebarThreadRowStatus,
} from "@get-bb/plugin/ui";
import {
  installTestPluginRuntime,
  renderSlot,
} from "@get-bb/plugin/bb-only/testing/app";

installTestPluginRuntime();
const { SidebarDraftPresenceSync } = await import("./sidebarDraftPresence.js");
const { SidebarSectionRow } = await import("./SidebarSectionRow.js");

const WAITING_ON_YOU: SidebarThreadRowStatus = {
  icon: "CircleQuestion",
  label: "Waiting on you",
};

type SectionRowProps = Parameters<typeof SidebarSectionRow>[0];

function renderSectionRow(
  props: Partial<SectionRowProps>,
  options: {
    draftThreadIds?: readonly string[];
    splitLayout?: SidebarSplitLayout;
    rowStatuses?: Record<string, SidebarThreadRowStatus>;
  } = {},
) {
  return renderSlot(
    {
      component: (rowProps: SectionRowProps) => (
        <>
          <SidebarDraftPresenceSync />
          <SidebarSectionRow {...rowProps} />
        </>
      ),
    },
    {
      name: "Nested work",
      label: "Nested work",
      depth: 1,
      collapsedThreads: [],
      isCollapsed: false,
      onToggleCollapsed: vi.fn(),
      ...props,
    },
    {
      sidebarDraftThreadIds: options.draftThreadIds ?? [],
      sidebarSplitLayout: options.splitLayout,
      sidebarRowStatuses: options.rowStatuses ?? {},
    },
  );
}

afterEach(() => {
  cleanup();
});

describe("SidebarSectionRow", () => {
  it("rolls hidden split threads up to the collapsed section row", () => {
    renderSectionRow(
      {
        name: "Build",
        label: "Work / Build",
        collapsedThreads: [
          makeSidebarThread({ id: "thread-one", hasPendingInteraction: true }),
          makeSidebarThread({ id: "thread-two", isUnread: false }),
        ],
        isCollapsed: true,
      },
      {
        splitLayout: {
          panes: [
            {
              paneId: "pane-first-thread",
              rect: { x: 0, y: 0, width: 0.34, height: 1 },
              threadId: "thread-one",
              isFocused: false,
            },
            {
              paneId: "pane-compose",
              rect: { x: 0.34, y: 0, width: 0.33, height: 1 },
              threadId: null,
              isFocused: false,
            },
            {
              paneId: "pane-second-thread",
              rect: { x: 0.67, y: 0, width: 0.33, height: 1 },
              threadId: "thread-two",
              isFocused: true,
            },
          ],
        },
      },
    );

    const splitMaps = screen.getAllByRole("img", {
      name: "Work / Build — contains a thread open in split",
    });
    const splitMap = splitMaps[0];
    if (!splitMap) {
      throw new Error("Expected a collapsed split mini-map");
    }
    const slots = splitMap.querySelectorAll("rect");

    expect(slots).toHaveLength(3);
    expect(slots[0]?.getAttribute("class")).toContain("fill-muted-foreground");
    expect(slots[1]?.getAttribute("class")).toContain("fill-none");
    expect(slots[2]?.getAttribute("class")).toContain("fill-primary");
    expect(document.querySelector("[data-thread-status-glyph]")).toBeNull();
  });

  it("rolls a hidden plugin status up to the collapsed section row", () => {
    renderSectionRow(
      {
        name: "Building",
        label: "Work / Building",
        collapsedThreads: [
          makeSidebarThread({ id: "thread-one", isUnread: false }),
        ],
        isCollapsed: true,
      },
      {
        rowStatuses: {
          "thread-one": {
            icon: "AiContentGenerator01",
            label: "Plugin improving draft",
            tone: "running",
          },
        },
      },
    );

    expect(
      document
        .querySelector("[data-thread-status-glyph]")
        ?.getAttribute("data-row-status"),
    ).toBe("Plugin improving draft");
  });

  it.each([
    { name: "the draft row last", reversed: false },
    { name: "the draft row first", reversed: true },
  ])(
    "does not show a running row's question because another row has a draft, with $name",
    ({ reversed }) => {
      const threads = [
        makeSidebarThread({
          id: "running",
          status: "active",
          runtimeStatus: "active",
          isUnread: false,
        }),
        makeSidebarThread({ id: "drafting", isUnread: false }),
      ];
      renderSectionRow(
        {
          collapsedThreads: reversed ? threads.reverse() : threads,
          isCollapsed: true,
        },
        {
          draftThreadIds: ["drafting"],
          rowStatuses: { running: WAITING_ON_YOU },
        },
      );

      const glyph = document.querySelector("[data-thread-status-glyph]");
      expect(glyph?.getAttribute("data-thread-status-glyph")).toBe("runtime");
      expect(glyph?.getAttribute("data-row-status")).toBeNull();
    },
  );

  it("shows the question of a later row when an earlier row's plugin status is covered", () => {
    renderSectionRow(
      {
        collapsedThreads: [
          makeSidebarThread({ id: "drafting", isUnread: false }),
          makeSidebarThread({ id: "waiting", isUnread: false }),
        ],
        isCollapsed: true,
      },
      {
        draftThreadIds: ["drafting"],
        rowStatuses: { waiting: WAITING_ON_YOU },
      },
    );

    expect(
      document
        .querySelector("[data-thread-status-glyph]")
        ?.getAttribute("data-row-status"),
    ).toBe("Waiting on you");
  });

  it("does not roll a plugin status up while the section is expanded", () => {
    renderSectionRow(
      {
        name: "Building",
        label: "Work / Building",
        collapsedThreads: [
          makeSidebarThread({ id: "thread-one", isUnread: false }),
        ],
        isCollapsed: false,
      },
      {
        rowStatuses: {
          "thread-one": {
            icon: "AiContentGenerator01",
            label: "Plugin improving draft",
            tone: "running",
          },
        },
      },
    );

    expect(document.querySelector("[data-thread-status-glyph]")).toBeNull();
  });
});
