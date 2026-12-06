import { describe, expect, it } from "vitest";
import {
  initialThreadStorageFolderState,
  syncThreadStorageFolderState,
  toggleThreadStorageFolderChain,
} from "./use-thread-storage-browser";

describe("thread storage folder state", () => {
  it("opens and closes every folder in a merged chain together", () => {
    const opened = toggleThreadStorageFolderChain(new Set(), [
      "qa",
      "qa/shots",
    ]);
    expect([...opened]).toEqual(["qa", "qa/shots"]);

    expect(
      toggleThreadStorageFolderChain(opened, ["qa", "qa/shots"]).size,
    ).toBe(0);
  });

  it("starts each thread with every folder closed", () => {
    const threadA = {
      ...initialThreadStorageFolderState("thr_a"),
      expandedFolders: new Set(["docs"]),
      foldersShowingAll: new Set(["docs"]),
    };

    expect(syncThreadStorageFolderState(threadA, "thr_a")).toBe(threadA);
    const threadB = syncThreadStorageFolderState(threadA, "thr_b");
    expect(threadB.expandedFolders.size).toBe(0);
    expect(threadB.foldersShowingAll.size).toBe(0);
  });
});
