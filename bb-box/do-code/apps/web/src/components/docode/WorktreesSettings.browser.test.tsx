import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import "../../index.css";
import { useMeStore } from "./me";
import type { Worktree, WorktreeList } from "./WorktreesModel";

const worktree: Worktree = {
  machineId: "m1",
  machine: "server",
  path: "/home/ada/worktrees/app/ada-feature",
  repository: "/home/ada/app",
  branch: "ada-feature",
  threadId: "thr_1",
  thread: {
    id: "thr_1",
    title: "Cache the pricing client",
    status: "idle",
    archivedAt: null,
    settledAt: null,
  },
  dirty: 2,
  ahead: 1,
  size: null,
  lastActivity: null,
  inUse: true,
};
const listed: WorktreeList = {
  worktrees: [worktree],
  unreachable: [],
  rules: {
    threadDeleted: true,
    archivedDays: 7,
    prMerged: true,
    idleDays: null,
    keepAtMost: null,
  },
  lastRun: null,
};
vi.mock(import("./WorktreesModel"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    worktreesApi: { ...actual.worktreesApi, list: async () => listed },
  };
});

import { WorktreesSettings } from "./WorktreesSettings";

const box = (element: Element) => element.getBoundingClientRect();
/** Where an element's words begin on the page (its padding left out). */
const textLeft = (element: Element) => {
  const range = document.createRange();
  range.selectNodeContents(element);
  return range.getBoundingClientRect().left;
};

// do-code: Settings, Worktrees, as the owner sees it, on a phone (390 px) and on a desktop: one
// "Worktrees" (the page's), its title in line with what is under it, and the buttons over the
// list neither on the heading nor past the page's right edge.
describe("Worktrees settings", () => {
  it.each([390, 1200])("at %i px", async (width) => {
    useMeStore.setState({
      status: "ready",
      error: null,
      me: { id: "user_1" } as never,
    });
    const container = document.createElement("div");
    container.style.cssText = `display: flex; flex-direction: column; width: ${width}px; height: 800px;`;
    await using screen = await render(<WorktreesSettings />, {
      container,
      router: "/settings/worktrees",
    });
    await expect
      .poll(() => container.querySelector("[data-worktree-row]"))
      .not.toBeNull();

    const visibleHeadings = [...container.querySelectorAll("h1, h2, h3")]
      .filter((heading) => box(heading).width > 1)
      .map((heading) => heading.textContent?.trim());
    expect(visibleHeadings.filter((text) => text === "Worktrees")).toHaveLength(
      1,
    );

    const title = [...container.querySelectorAll("h1")].find(
      (heading) => heading.textContent === "Worktrees",
    )!;
    const rules = [...container.querySelectorAll("h2")].find(
      (heading) => heading.textContent?.trim() === "Clean up automatically",
    )!;
    expect(textLeft(title)).toBe(textLeft(rules));

    const page = box(container);
    for (const label of ["Sizes", "Remove merged and orphaned", "Remove"]) {
      const button =
        screen.container.querySelector(`button[aria-label="${label}"]`) ??
        [...screen.container.querySelectorAll("button")].find(
          (one) => one.textContent === label,
        )!;
      expect(box(button).right, label).toBeLessThanOrEqual(page.right);
      expect(box(button).top, label).toBeGreaterThanOrEqual(box(title).bottom);
    }
    expect(screen.container.textContent).not.toContain("·");
  });
});
