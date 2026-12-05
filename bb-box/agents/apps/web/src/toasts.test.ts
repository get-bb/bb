import type { ScopedThreadRef } from "@bb-box/agents-shared/types";
import { assert, describe, it } from "vite-plus/test";

import {
  hasVisibleToastAction,
  hiddenToastActionProps,
  shouldRenderThreadScopedToast,
  stackedThreadToast,
  toastManager,
} from "./toasts";

describe("hasVisibleToastAction", () => {
  it("treats a labeled action as visible", () => {
    assert.equal(hasVisibleToastAction({ children: "Update" }), true);
  });

  it("hides an explicit empty action used to clear a previous one", () => {
    assert.equal(hasVisibleToastAction({ children: null }), false);
    assert.equal(hasVisibleToastAction({ children: "" }), false);
    assert.equal(hasVisibleToastAction(undefined), false);
  });
});

describe("stackedThreadToast", () => {
  it("passes an explicit hidden action through, and leaves an absent one out", () => {
    assert.equal(hiddenToastActionProps.children, null);
    assert.equal(
      "actionProps" in
        stackedThreadToast({ type: "loading", title: "Updating" }),
      false,
    );
    assert.deepEqual(
      stackedThreadToast({
        type: "loading",
        title: "Updating",
        actionProps: hiddenToastActionProps,
      }).actionProps,
      hiddenToastActionProps,
    );
  });
});

describe("shouldRenderThreadScopedToast", () => {
  const activeThreadRef = { threadId: "thread-1" } as ScopedThreadRef;

  it("renders a toast scoped to the active thread ref", () => {
    assert.equal(
      shouldRenderThreadScopedToast(
        { threadRef: activeThreadRef },
        activeThreadRef,
      ),
      true,
    );
  });

  it("hides a toast scoped to another thread", () => {
    assert.equal(
      shouldRenderThreadScopedToast(
        { threadRef: { threadId: "thread-2" } as ScopedThreadRef },
        activeThreadRef,
      ),
      false,
    );
    assert.equal(
      shouldRenderThreadScopedToast({ threadId: "thread-2" as never }, null),
      false,
    );
  });

  it("keeps thread-id scoped toasts working", () => {
    assert.equal(
      shouldRenderThreadScopedToast(
        { threadId: "thread-1" as never },
        activeThreadRef,
      ),
      true,
    );
  });

  it("shows an unscoped toast everywhere", () => {
    assert.equal(shouldRenderThreadScopedToast(undefined, null), true);
  });
});

describe("toastManager", () => {
  it("adds, updates and closes by id, and replaces a toast added again with its id", () => {
    const id = toastManager.add({ type: "loading", title: "Working" });
    toastManager.update(id, {
      type: "success",
      title: "Done",
      description: undefined,
    });
    const fixed = toastManager.add({ id: "fixed", title: "One" });
    assert.equal(toastManager.add({ id: "fixed", title: "Two" }), fixed);
    toastManager.close(id);
    toastManager.close(fixed);
  });
});
