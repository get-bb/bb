import { describe, expect, it } from "vite-plus/test";

import type { ComposerFileAttachment } from "../../composerDraftStore";
import { fileContextReference } from "../../lib/composerContextRecords";
import {
  reconcileAttachmentContextReferences,
  type RetainedAttachmentContextPayloads,
} from "./composerContextUndo";

const binary = new File(["binary"], "notes.txt", { type: "text/plain" });
const file = {
  type: "file",
  id: "file-1",
  name: "notes.txt",
  mimeType: "text/plain",
  sizeBytes: binary.size,
  file: binary,
} satisfies ComposerFileAttachment;

function retention(): RetainedAttachmentContextPayloads {
  return { files: new Map() };
}

describe("reconcileAttachmentContextReferences", () => {
  it("restores a file, with its bytes, after its chip's removal is undone", () => {
    const retained = retention();
    const removed = reconcileAttachmentContextReferences({
      referencedContextIds: new Set(),
      files: [file],
      retained,
    });
    expect(removed.filesToRemove).toEqual(["file-1"]);

    const restored = reconcileAttachmentContextReferences({
      referencedContextIds: new Set([fileContextReference(file).contextId]),
      files: [],
      retained,
    });
    expect(restored.filesToRestore).toEqual([file]);
    expect(restored.filesToRestore[0]?.file).toBe(binary);
  });

  it("leaves a file the prompt still refers to", () => {
    const changes = reconcileAttachmentContextReferences({
      referencedContextIds: new Set([fileContextReference(file).contextId]),
      files: [file],
      retained: retention(),
    });
    expect(changes).toEqual({ filesToRemove: [], filesToRestore: [] });
  });
});
