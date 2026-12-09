import { describe, expect, it } from "vitest";
import {
  FILE_PREVIEW_TEXT_MAX_BYTES,
  buildFilePreview,
  buildFilePreviewFromSample,
} from "../src/file-preview-content.js";

describe("file-preview", () => {
  it("builds text previews from declared text mime types or detected UTF-8 content", () => {
    const declaredTextPreview = buildFilePreview({
      contentBytes: new TextEncoder().encode("export const value = 1;\n"),
      mimeType: "text/plain",
      name: "notes.txt",
      path: "notes.txt",
      url: "/files/notes.txt",
    });
    const detectedUtf8Preview = buildFilePreview({
      contentBytes: new TextEncoder().encode('{"ok":true}\n'),
      mimeType: "application/octet-stream",
      path: "result.log",
      url: "/files/result.log",
    });

    expect(declaredTextPreview).toEqual({
      kind: "text",
      mimeType: "text/plain",
      name: "notes.txt",
      path: "notes.txt",
      url: "/files/notes.txt",
      content: "export const value = 1;\n",
    });
    expect(detectedUtf8Preview).toEqual({
      kind: "text",
      mimeType: "application/octet-stream",
      path: "result.log",
      url: "/files/result.log",
      content: '{"ok":true}\n',
    });
  });

  it("prefers UTF-8 text over ambiguous video mime types", () => {
    const preview = buildFilePreview({
      contentBytes: new TextEncoder().encode("export const value = 1;\n"),
      mimeType: "video/mp2t",
      name: "commands.ts",
      path: "apps/server/test/helpers/commands.ts",
      url: "/files/commands.ts",
    });

    expect(preview).toEqual({
      kind: "text",
      mimeType: "video/mp2t",
      name: "commands.ts",
      path: "apps/server/test/helpers/commands.ts",
      url: "/files/commands.ts",
      content: "export const value = 1;\n",
    });
  });

  it("marks null-byte text and non-text binary files as unsupported", () => {
    const textWithNullBytePreview = buildFilePreview({
      contentBytes: Uint8Array.from([97, 0, 98]),
      mimeType: "text/plain",
      path: "broken.txt",
      url: "/files/broken.txt",
    });
    const binaryPreview = buildFilePreview({
      contentBytes: Uint8Array.from([0, 1, 2, 3]),
      mimeType: "application/octet-stream",
      path: "archive.bin",
      url: "/files/archive.bin",
    });

    expect(textWithNullBytePreview).toEqual({
      kind: "unsupported",
      mimeType: "text/plain",
      path: "broken.txt",
      url: "/files/broken.txt",
      reason: "binary",
      sizeBytes: 3,
    });
    expect(binaryPreview).toEqual({
      kind: "unsupported",
      mimeType: "application/octet-stream",
      path: "archive.bin",
      url: "/files/archive.bin",
      reason: "binary",
      sizeBytes: 4,
    });
  });

  describe("buildFilePreviewFromSample", () => {
    const target = { path: "qa/sample", url: "/raw/qa/sample" };

    it("classifies a binary sample without needing the rest of the file", () => {
      expect(
        buildFilePreviewFromSample({
          ...target,
          mimeType: "application/zip",
          sampleBytes: Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff]),
          sizeBytes: 90_000_000,
        }),
      ).toEqual({
        kind: "unsupported",
        mimeType: "application/zip",
        ...target,
        reason: "binary",
        sizeBytes: 90_000_000,
      });
    });

    it("treats a UTF-8 sample cut inside a character as text needing full content", () => {
      const euro = new TextEncoder().encode("price: €");
      expect(
        buildFilePreviewFromSample({
          ...target,
          mimeType: "application/octet-stream",
          sampleBytes: euro.subarray(0, euro.length - 1),
          sizeBytes: 200_000,
        }),
      ).toBeNull();
    });

    it("refuses to fetch text larger than the preview limit", () => {
      expect(
        buildFilePreviewFromSample({
          ...target,
          mimeType: "text/plain",
          sampleBytes: new TextEncoder().encode("log line\n"),
          sizeBytes: FILE_PREVIEW_TEXT_MAX_BYTES + 1,
        }),
      ).toMatchObject({ kind: "unsupported", reason: "too-large" });
    });
  });
});
