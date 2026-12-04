import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import "../../index.css";
import { useMeStore } from "./me";
import type { Worktree, WorktreeList, WorktreeOutcome } from "./WorktreesModel";

const worktree: Worktree = {
  machineId: "m1",
  machine: "server",
  path: "/home/ada/worktrees/app/ada-feature",
  repository: "/home/ada/app",
  branch: "ada-feature",
  threadId: null,
  thread: null,
  dirty: 0,
  ahead: 0,
  size: null,
  lastActivity: null,
  inUse: false,
};
const listed: WorktreeList = {
  worktrees: [worktree],
  unreachable: [],
  lastRun: null,
};

// The list answers at once the first time; a reload never answers (a slow computer), so what the
// page shows after a remove comes from the remove's own answer. A remove answers when told.
const calls = vi.hoisted(() => ({
  list: 0,
  removes: 0,
  answer: (_: { results: WorktreeOutcome[] }) => {},
}));
vi.mock(import("./WorktreesModel"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    worktreesApi: {
      ...actual.worktreesApi,
      list: async () =>
        calls.list++ === 0 ? listed : new Promise<never>(() => {}),
      remove: () => {
        calls.removes++;
        return new Promise<{ results: WorktreeOutcome[] }>((resolve) => {
          calls.answer = resolve;
        });
      },
    },
  };
});

import { WorktreesSettings } from "./WorktreesSettings";

const outcome = (
  result: "removed" | "kept",
  reason: string,
): WorktreeOutcome => ({
  machineId: worktree.machineId,
  machine: worktree.machine,
  path: worktree.path,
  branch: worktree.branch,
  outcome: result,
  reason,
});

beforeEach(() => {
  calls.list = 0;
  calls.removes = 0;
  useMeStore.setState({
    status: "ready",
    error: null,
    me: { id: "user_1" } as never,
  });
});

async function removeOne(container: HTMLElement) {
  await expect
    .poll(() => container.querySelector("[data-worktree-row]"))
    .not.toBeNull();
  const button = (name: RegExp) =>
    [...document.querySelectorAll<HTMLButtonElement>("button")].find((one) =>
      name.test(one.textContent?.trim() ?? ""),
    );
  container
    .querySelector<HTMLElement>(
      "[data-worktree-row] input, [data-worktree-row] [role=checkbox]",
    )!
    .click();
  await expect.poll(() => button(/^Remove 1$/)).toBeTruthy();
  button(/^Remove 1$/)!.click();
  const confirm = await expect
    .poll(() =>
      document.querySelector(
        "[role=dialog] button:last-of-type, [role=alertdialog] button:last-of-type",
      ),
    )
    .toBeTruthy()
    .then(() =>
      [
        ...document.querySelectorAll<HTMLButtonElement>(
          "[role=dialog] button, [role=alertdialog] button",
        ),
      ].find((one) => one.textContent?.trim() === "Remove")!,
    );
  confirm.click();
  return button;
}

// do-code: removing a worktree can take a while (a computer slow to answer). The page says so on
// its button and does not take a second press; when the answer comes, the row goes, without the
// page being opened again. A refusal ("1 kept: ...") is said, and its row stays.
describe("Removing a worktree", () => {
  it("says it is removing, takes one press, and drops the row on the answer", async () => {
    const container = document.createElement("div");
    await using _screen = await render(<WorktreesSettings />, {
      container,
      router: "/settings/worktrees",
    });
    const button = await removeOne(container);

    // While it goes: the page's button says so, in words one can see (a loading button paints its
    // label transparent under a spinner), and cannot be pressed again.
    await expect.poll(() => button(/^Removing/)).toBeTruthy();
    const removing = button(/^Removing/)!;
    const words = [...removing.querySelectorAll("span")].find(
      (one) =>
        one.children.length === 0 && one.textContent?.startsWith("Removing"),
    )!;
    expect(getComputedStyle(words).color).not.toBe("rgba(0, 0, 0, 0)");
    expect(
      removing.disabled || removing.getAttribute("aria-disabled") === "true",
    ).toBe(true);
    removing.click();
    expect(calls.removes).toBe(1);

    // The answer: the row goes, though the list's own reload has not answered.
    await act(async () => calls.answer({ results: [outcome("removed", "")] }));
    await expect
      .poll(() => container.querySelector("[data-worktree-row]"))
      .toBeNull();
    expect(button(/^Removing/)).toBeUndefined();
  });

  it("keeps the row and says why where the worktree was kept", async () => {
    const container = document.createElement("div");
    await using _screen = await render(<WorktreesSettings />, {
      container,
      router: "/settings/worktrees",
    });
    await removeOne(container);
    await act(async () =>
      calls.answer({ results: [outcome("kept", "uncommitted changes")] }),
    );
    await expect
      .poll(() => container.textContent)
      .toContain("uncommitted changes");
    expect(container.querySelector("[data-worktree-row]")).not.toBeNull();
  });
});
