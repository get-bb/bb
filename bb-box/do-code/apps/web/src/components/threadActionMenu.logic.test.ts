import { describe, expect, it } from "vite-plus/test";

import {
  buildDraftActionMenuItems,
  buildThreadActionMenuItems,
  type ThreadActionMenuState,
} from "./threadActionMenu.logic";

const baseState: ThreadActionMenuState = {
  canOperate: true,
  branch: null,
  isPinned: false,
  isSettled: false,
  autoSettleEnabled: true,
  isSnoozed: false,
  canSnoozeNow: true,
  isRegeneratingTitle: false,
  isRunning: false,
  snoozePresets: [
    {
      id: "hour",
      label: "In 1 hour",
      whenLabel: "3:00 PM",
      snoozedUntil: "2026-08-07T15:00:00Z",
    },
  ],
};

function ids(state: ThreadActionMenuState): string[] {
  return buildThreadActionMenuItems(state).map((item) => item.id);
}

function allIds(state: ThreadActionMenuState): string[] {
  const flatten = (
    items: ReturnType<typeof buildThreadActionMenuItems>,
  ): string[] =>
    items.flatMap((item) => [
      item.id,
      ...(item.children ? flatten(item.children) : []),
    ]);
  return flatten(buildThreadActionMenuItems(state));
}

describe("buildThreadActionMenuItems", () => {
  it.each([false, true])(
    "disables both lifecycle directions without permission (reversed: %s)",
    (reversed) => {
      const items = buildThreadActionMenuItems({
        ...baseState,
        canOperate: false,
        isPinned: reversed,
        isSettled: reversed,
        isSnoozed: reversed,
      });
      const expected = reversed
        ? [
            "unpin",
            "unsettle",
            "unsnooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ]
        : [
            "pin",
            "settle",
            "snooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ];
      expect(
        items.filter((item) => item.disabled).map((item) => item.id),
      ).toEqual(expected);
      expect(
        items
          .find((item) => item.id === "snooze")
          ?.children?.every((child) => child.disabled) ?? true,
      ).toBe(true);
    },
  );

  it("preserves local actions and restores mutations after a grant", () => {
    const denied = buildThreadActionMenuItems({
      ...baseState,
      canOperate: false,
      branch: "main",
    });
    expect(
      denied.filter((item) => !item.disabled).map((item) => item.id),
    ).toEqual([
      "new-thread-on-branch",
      "mark-unread",
      "copy",
      // do-code: no "project-settings"; there are no projects.
    ]);
    const allowed = buildThreadActionMenuItems({
      ...baseState,
      canOperate: true,
    });
    expect(allowed.every((item) => !item.disabled)).toBe(true);
  });

  // do-code: "Project settings" is left out, so archive follows copy.
  it("puts archive after the utility actions", () => {
    const items = buildThreadActionMenuItems(baseState);
    const copyIndex = items.findIndex((item) => item.id === "copy");
    expect(items.some((item) => item.id === "project-settings")).toBe(false);
    expect(items[copyIndex + 1]?.id).toBe("archive");
  });

  // do-code: the scratch project has no path, so "Copy" offers the thread's id (and a branch).
  it("offers no path to copy", () => {
    const copy = (state: ThreadActionMenuState) =>
      buildThreadActionMenuItems(state)
        .find((item) => item.id === "copy")
        ?.children?.map((child) => child.id);
    expect(copy(baseState)).toEqual(["copy-thread-id"]);
    expect(copy({ ...baseState, branch: "feat/menu" })).toEqual([
      "copy-branch",
      "copy-thread-id",
    ]);
    expect(
      buildDraftActionMenuItems({
        hasBranch: true,
      })[0]?.children?.map((child) => child.id),
    ).toEqual(["copy-branch"]);
    expect(buildDraftActionMenuItems({ hasBranch: false })[0]).toMatchObject({
      id: "copy",
      disabled: true,
      children: [],
    });
  });

  it("includes branch items only for threads with a branch", () => {
    const withBranch = allIds({ ...baseState, branch: "feat/menu" });
    expect(withBranch).toContain("new-thread-on-branch");
    expect(withBranch).toContain("copy-branch");
    expect(allIds(baseState)).not.toContain("new-thread-on-branch");
    expect(allIds(baseState)).not.toContain("copy-branch");
  });

  it("flips lifecycle labels with thread state", () => {
    expect(
      ids({ ...baseState, isPinned: true, isSettled: true, isSnoozed: true }),
    ).toEqual(expect.arrayContaining(["unpin", "unsettle", "unsnooze"]));
    expect(ids(baseState)).toEqual(
      expect.arrayContaining(["pin", "settle", "snooze"]),
    );
  });

  it("offers auto-settle as a submenu with the current option checked", () => {
    const find = (state: ThreadActionMenuState) =>
      buildThreadActionMenuItems(state).find(
        (item) => item.id === "auto-settle",
      );
    const on = find(baseState);
    expect(on?.label).toBe("Auto-settle behaviour");
    expect(on?.children?.map((child) => [child.id, child.checked])).toEqual([
      ["auto-settle:enabled", true],
      ["auto-settle:disabled", false],
    ]);
    const off = find({ ...baseState, autoSettleEnabled: false });
    expect(off?.children?.map((child) => child.checked)).toEqual([false, true]);
    const items = buildThreadActionMenuItems(baseState);
    expect(
      items[items.findIndex((item) => item.id === "mark-unread") + 1]?.id,
    ).toBe("auto-settle");
  });

  it("disables snooze when the thread cannot snooze, keeping presets visible", () => {
    const snooze = buildThreadActionMenuItems({
      ...baseState,
      canSnoozeNow: false,
    }).find((item) => item.id === "snooze");
    expect(snooze?.disabled).toBe(true);
    expect(snooze?.children?.map((child) => child.id)).toEqual([
      "snooze:hour",
      "snooze:custom",
    ]);
  });

  it("disables title regeneration while one is in flight", () => {
    const item = buildThreadActionMenuItems({
      ...baseState,
      isRegeneratingTitle: true,
    }).find((candidate) => candidate.id === "regenerate-title");
    expect(item).toMatchObject({ label: "Regenerating…", disabled: true });
  });

  it("marks delete as destructive and keeps it last", () => {
    const items = buildThreadActionMenuItems({ ...baseState, branch: "main" });
    expect(items.at(-1)).toMatchObject({ id: "delete", destructive: true });
  });
  it("offers archive as a non-destructive action right before delete", () => {
    const items = buildThreadActionMenuItems(baseState);
    const archiveItem = items.at(-2);
    expect(archiveItem?.id).toBe("archive");
    expect(archiveItem?.icon).toBe("archive");
    expect(archiveItem?.separatorBefore).toBe(true);
    expect(archiveItem?.destructive).toBeFalsy();
    expect(items.at(-1)?.id).toBe("delete");
  });

  it("disables archive while the thread is running", () => {
    const archiveItem = buildThreadActionMenuItems({
      ...baseState,
      isRunning: true,
    }).find((item) => item.id === "archive");
    expect(archiveItem?.disabled).toBe(true);
  });
});

describe("buildDraftActionMenuItems", () => {
  it("offers only the copy values the draft has", () => {
    const items = buildDraftActionMenuItems({ hasBranch: true });
    expect(items[0]).toMatchObject({ id: "copy", disabled: false });
    expect(items[0]?.children?.map((item) => item.id)).toEqual(["copy-branch"]);

    const noCopy = buildDraftActionMenuItems({
      hasBranch: false,
    });
    expect(noCopy[0]).toMatchObject({
      id: "copy",
      disabled: true,
      children: [],
    });
  });

  it("drops project settings without a project and keeps discard last", () => {
    const items = buildDraftActionMenuItems({ hasBranch: false });
    expect(items.map((item) => item.id)).toEqual(["copy", "discard"]);
    expect(items.at(-1)).toMatchObject({
      label: "Discard draft",
      destructive: true,
    });
  });
});
