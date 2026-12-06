import { describe, expect, it } from "vitest";
import { shouldLoadThreadStorageFileList } from "./useThreadStorageViewer";

describe("shouldLoadThreadStorageFileList", () => {
  it("loads while a storage tab exists so tab pruning keeps working", () => {
    expect(
      shouldLoadThreadStorageFileList({
        hasThread: true,
        isSecondaryPanelOpen: false,
        secondaryTabs: [{ kind: "thread-storage-file-preview" }],
      }),
    ).toBe(true);
  });

  it("never loads without a thread", () => {
    expect(
      shouldLoadThreadStorageFileList({
        hasThread: false,
        isSecondaryPanelOpen: true,
        secondaryTabs: [{ kind: "thread-storage-file-preview" }],
      }),
    ).toBe(false);
  });
});
