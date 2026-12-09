// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type {
  PluginTimelineTransformEntry,
  PluginTimelineTransformRow,
  PluginTimelineTransformRegistration,
} from "@get-bb/plugin-sdk";
import {
  commandRow,
  conversationRow,
  fileReadRow,
} from "@/test/fixtures/thread-timeline-rows";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { resetAllCrashedPluginSlotsForTest } from "../../plugin/PluginSlotMount";
import { ThreadProviderContext } from "../thread-provider-context";
import { ThreadTimelineRows } from "./ThreadTimelineRows";
import { makePluginRegistrationSet as registrationSet } from "@/test/fixtures/plugins";

function renderRows(ui: ReactElement) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <ThreadProviderContext.Provider
          value={{ providerId: "codex", pluginId: "provider-codex" }}
        >
          {ui}
        </ThreadProviderContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
  resetPluginSlotStoreForTest();
  resetAllCrashedPluginSlotsForTest();
});

const foldTools: PluginTimelineTransformRegistration = {
  id: "fold-tools",
  transform({ rows }) {
    const out: PluginTimelineTransformEntry[] = [];
    let run: PluginTimelineTransformRow[] = [];
    const flush = () => {
      if (run.length > 0) {
        out.push({
          kind: "group",
          id: run[0]!.id,
          label: `Called ${run.length} tools`,
          rows: run,
        });
      }
      run = [];
    };
    for (const row of rows) {
      if (row.kind === "user-message" || row.kind === "assistant-message") {
        flush();
        out.push(row);
      } else {
        run.push(row);
      }
    }
    flush();
    return out;
  },
};

const timelineRows = [
  conversationRow({ id: "u1", role: "user", text: "look around" }),
  commandRow({ id: "c1", command: "ls -la", output: "total 0" }),
  fileReadRow({ id: "r1", path: "README.md" }),
  commandRow({ id: "c2", command: "git status", output: "clean" }),
  conversationRow({ id: "a1", text: "All clean." }),
];

describe("timeline transforms in the rendered timeline", () => {
  it("folds a run of work under one plugin row that opens to bb's own rows", () => {
    setPluginSlotRegistrations(
      "minus",
      registrationSet({ timelineTransforms: [foldTools] }),
    );
    renderRows(
      <ThreadTimelineRows
        threadId="thr_main"
        threadRuntimeDisplayStatus="idle"
        timelineRows={timelineRows}
      />,
    );
    expect(screen.getByText("Called 1 tools")).toBeTruthy();
    expect(screen.getByText("All clean.")).toBeTruthy();
    expect(screen.queryByText("Ran 2 commands", { exact: false })).toBeNull();

    act(() => {
      fireEvent.click(screen.getByText("Called 1 tools"));
    });
    expect(
      screen.getByText("Ran 2 commands, explored 1 file", { exact: false }),
    ).toBeTruthy();
  });

  it("draws the untransformed timeline when a transform breaks the contract", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    setPluginSlotRegistrations(
      "broken",
      registrationSet({
        timelineTransforms: [
          {
            id: "fold-everything",
            transform: ({ rows }) => [
              { kind: "group", id: "all", label: "Everything", rows },
            ],
          },
        ],
      }),
    );
    renderRows(
      <ThreadTimelineRows
        threadId="thr_main"
        threadRuntimeDisplayStatus="idle"
        timelineRows={timelineRows}
      />,
    );
    expect(screen.queryByText("Everything")).toBeNull();
    expect(String(warn.mock.calls[0]?.[0])).toContain("put a message in group");
    expect(screen.getByText("All clean.")).toBeTruthy();
    expect(
      screen.getByText("Ran 2 commands, explored 1 file", { exact: false }),
    ).toBeTruthy();
  });

  it("tells the transform which thread and list it is folding", () => {
    const contexts: unknown[] = [];
    setPluginSlotRegistrations(
      "observer",
      registrationSet({
        timelineTransforms: [
          {
            id: "observe",
            transform({ thread, scope, running }) {
              contexts.push({ thread, scope, running });
              return undefined;
            },
          },
        ],
      }),
    );
    renderRows(
      <ThreadTimelineRows
        threadId="thr_main"
        threadRuntimeDisplayStatus="idle"
        timelineRows={timelineRows}
      />,
    );
    expect(contexts[0]).toEqual({
      thread: { id: "thr_main", providerId: "codex" },
      scope: "top-level",
      running: false,
    });
  });
});
