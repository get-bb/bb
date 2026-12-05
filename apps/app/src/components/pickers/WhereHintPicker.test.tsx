// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { makeHost } from "@bb/test-helpers/domain-fixtures";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ResolvedWhereHint,
  WhereHintPick,
} from "@/components/promptbox/where-hint";
import { WhereHintPicker } from "./WhereHintPicker";

const bee = makeHost({ id: "host_bee", name: "bee", status: "connected" });
const omarchy = makeHost({
  id: "host_omarchy",
  name: "omarchy",
  status: "disconnected",
});
const NOW = 1_800_000_000_000;

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function renderPicker(overrides?: {
  value?: ResolvedWhereHint | null;
  currentProjectId?: string | null;
  projectLocked?: boolean;
  onPick?: (pick: WhereHintPick) => void;
}) {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  const onPick = overrides?.onPick ?? vi.fn();
  render(
    <WhereHintPicker
      value={overrides?.value ?? null}
      currentProjectId={overrides?.currentProjectId ?? null}
      projectLocked={overrides?.projectLocked}
      recents={[
        {
          projectId: "proj_bb",
          projectName: "bb",
          hostId: "host_bee",
          hostName: "bee",
          usedAt: NOW - 2 * 60 * 60 * 1000,
        },
      ]}
      projects={[
        {
          projectId: "proj_bb",
          name: "bb",
          defaultSource: {
            hostId: "host_bee",
            hostName: "bee",
            path: "/home/sawyer/projects/bb",
          },
        },
        { projectId: "proj_docs", name: "docs", defaultSource: null },
      ]}
      machines={[bee, omarchy]}
      onPick={onPick}
    />,
  );
  return { onPick };
}

function openMenu(): void {
  fireEvent.click(screen.getByRole("button", { name: /^Where to work:/u }));
}

function option(name: RegExp): HTMLElement {
  return screen.getByRole("option", { name });
}

describe("WhereHintPicker", () => {
  it("says the agent decides until something is picked", () => {
    renderPicker();

    expect(
      screen.getByRole("button", { name: "Where to work: Agent decides" }),
    ).toBeTruthy();
    openMenu();
    expect(
      option(/Agent decides/u).querySelector(".opacity-100"),
    ).not.toBeNull();
  });

  it("offers recent pairs, projects with where they are checked out, and machines", () => {
    renderPicker();
    openMenu();

    expect(option(/^bb\s*on\s*bee\s*2h ago/u)).toBeTruthy();
    expect(option(/^bb\s*bee · \/home\/sawyer\/projects\/bb/u)).toBeTruthy();
    expect(option(/^docs$/u)).toBeTruthy();
    expect(option(/^bee$/u).hasAttribute("data-offline")).toBe(false);
    const offline = option(/^omarchy\s*offline$/u);
    expect(offline.hasAttribute("data-offline")).toBe(true);
    expect(offline.className).toContain("opacity-60");
  });

  it("reports the row that was picked, an offline machine included", () => {
    const { onPick } = renderPicker();

    openMenu();
    fireEvent.click(option(/^bb\s*on\s*bee/u));
    openMenu();
    fireEvent.click(option(/^docs$/u));
    openMenu();
    fireEvent.click(option(/^omarchy/u));
    openMenu();
    fireEvent.click(option(/Agent decides/u));

    expect(vi.mocked(onPick).mock.calls.map(([pick]) => pick)).toEqual([
      { kind: "pair", projectId: "proj_bb", hostId: "host_bee" },
      { kind: "project", projectId: "proj_docs" },
      { kind: "machine", hostId: "host_omarchy" },
      { kind: "agent-decides" },
    ]);
  });

  it("shows the hint and marks the one row that says the most of it", () => {
    const marked = () =>
      screen
        .getAllByRole("option")
        .filter((row) => row.querySelector(".opacity-100") !== null)
        .map((row) => row.textContent);

    renderPicker({
      value: { hostId: "host_bee", hostName: "bee", projectName: "bb" },
      currentProjectId: "proj_bb",
    });
    expect(
      screen.getByRole("button", { name: "Where to work: bb on bee" }),
    ).toBeTruthy();
    openMenu();
    expect(marked()).toEqual(["bbonbee2h ago"]);
    cleanup();

    renderPicker({
      value: { hostId: null, hostName: null, projectName: "docs" },
      currentProjectId: "proj_docs",
    });
    openMenu();
    expect(marked()).toEqual(["docs"]);
    cleanup();

    renderPicker({
      value: { hostId: "host_omarchy", hostName: "omarchy", projectName: "bb" },
      currentProjectId: "proj_bb",
    });
    openMenu();
    expect(marked()).toEqual(["omarchyoffline"]);
  });

  it("offers only machines where the project cannot be changed", () => {
    renderPicker({ projectLocked: true });
    openMenu();

    expect(screen.getAllByRole("option").map((row) => row.textContent)).toEqual(
      ["bee", "omarchyoffline", "Agent decidesNo hint"],
    );
  });
});
