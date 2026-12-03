// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getSidebarThreadNavigationTargets,
  getSidebarThreadShortcutTargets,
} from "./sidebarThreadShortcuts";

function appendShortcutTarget(root: HTMLElement, threadId?: string) {
  const target = document.createElement("a");
  target.dataset.sidebarThreadShortcutTarget = "";
  if (threadId) {
    target.dataset.sidebarThreadId = threadId;
  }
  root.append(target);
  return target;
}

const checkVisibilityDescriptor = Object.getOwnPropertyDescriptor(
  Element.prototype,
  "checkVisibility",
);

describe("sidebar thread shortcuts", () => {
  beforeEach(() => {
    Object.defineProperty(Element.prototype, "checkVisibility", {
      configurable: true,
      writable: true,
      value: vi.fn(() => true),
    });
  });

  afterEach(() => {
    if (checkVisibilityDescriptor) {
      Object.defineProperty(
        Element.prototype,
        "checkVisibility",
        checkVisibilityDescriptor,
      );
    } else {
      Reflect.deleteProperty(Element.prototype, "checkVisibility");
    }
  });

  it("skips invisible rows and windowed placeholders before numbering targets", () => {
    const root = document.createElement("aside");
    const hidden = appendShortcutTarget(root, "thr_hidden");
    hidden.checkVisibility = () => false;
    appendShortcutTarget(root, "thr_a");
    const placeholder = document.createElement("div");
    placeholder.setAttribute(
      "data-sidebar-windowed-nav",
      "thr_hidden_windowed:proj_1",
    );
    placeholder.checkVisibility = () => false;
    root.append(placeholder);
    appendShortcutTarget(root, "thr_b");

    for (const targets of [
      getSidebarThreadShortcutTargets(root),
      getSidebarThreadNavigationTargets(root),
    ]) {
      expect(targets.map(({ threadId, key }) => ({ threadId, key }))).toEqual([
        { threadId: "thr_a", key: "1" },
        { threadId: "thr_b", key: "2" },
      ]);
    }
  });

  it("assigns 1 through 9 in rendered row order", () => {
    const root = document.createElement("aside");
    appendShortcutTarget(root);
    for (let index = 0; index < 10; index += 1) {
      appendShortcutTarget(root, `thr_${index + 1}`);
    }

    const targets = getSidebarThreadShortcutTargets(root);

    expect(targets).toEqual(
      Array.from({ length: 9 }, (_, index) => ({
        key: String(index + 1),
        threadId: `thr_${index + 1}`,
        projectId: null,
      })),
    );
    expect(getSidebarThreadNavigationTargets(root)).toHaveLength(10);
  });

  it("includes windowed-out placeholder threads in navigation order", () => {
    const root = document.createElement("aside");
    appendShortcutTarget(root, "thr_a");
    const placeholder = document.createElement("div");
    placeholder.setAttribute(
      "data-sidebar-windowed-nav",
      "thr_b:proj_1 thr_c:proj_2",
    );
    root.append(placeholder);
    appendShortcutTarget(root, "thr_d");

    const navigation = getSidebarThreadNavigationTargets(root);
    expect(
      navigation.map(({ threadId, projectId }) => ({ threadId, projectId })),
    ).toEqual([
      { threadId: "thr_a", projectId: null },
      { threadId: "thr_b", projectId: "proj_1" },
      { threadId: "thr_c", projectId: "proj_2" },
      { threadId: "thr_d", projectId: null },
    ]);

    expect(
      getSidebarThreadShortcutTargets(root).map((target) => target.threadId),
    ).toEqual(["thr_a", "thr_d"]);
  });

  it("excludes More menu rows and placeholders from both shortcut orders", () => {
    const root = document.createElement("aside");
    appendShortcutTarget(root, "thr_a");
    const overflow = document.createElement("div");
    overflow.dataset.sidebarOverflow = "true";
    root.append(overflow);
    const nestedGroup = document.createElement("div");
    overflow.append(nestedGroup);
    appendShortcutTarget(nestedGroup, "thr_hidden");
    const placeholder = document.createElement("div");
    placeholder.setAttribute(
      "data-sidebar-windowed-nav",
      "thr_hidden_windowed:proj_1",
    );
    nestedGroup.append(placeholder);
    appendShortcutTarget(root, "thr_b");

    for (const targets of [
      getSidebarThreadShortcutTargets(root),
      getSidebarThreadNavigationTargets(root),
    ]) {
      expect(targets.map(({ threadId, key }) => ({ threadId, key }))).toEqual([
        { threadId: "thr_a", key: "1" },
        { threadId: "thr_b", key: "2" },
      ]);
    }
  });
});
