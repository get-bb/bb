import { describe, expect, it } from "vite-plus/test";

import {
  attachmentUploadBlockReason,
  formatAttachmentUploadProgress,
} from "./attachmentUploadState";

describe("attachmentUploadBlockReason", () => {
  it("allows uploaded images from the active environment", () => {
    expect(
      attachmentUploadBlockReason({
        imageIds: ["image-1"],
        uploadsByImageId: {
          "image-1": {
            status: "ready",
            attachmentId: "pending-1",
          },
        },
      }),
    ).toBeNull();
  });

  it("blocks images that are missing or uploading", () => {
    expect(
      attachmentUploadBlockReason({
        imageIds: ["image-1", "image-2"],
        uploadsByImageId: {
          "image-1": { status: "uploading", progress: 0.5 },
        },
      }),
    ).toBe("Attachments still uploading");
  });

  it("leaves send enabled for failed uploads so sending can retry them", () => {
    expect(
      attachmentUploadBlockReason({
        imageIds: ["image-1"],
        uploadsByImageId: {
          "image-1": { status: "failed", reason: "Upload failed" },
        },
      }),
    ).toBeNull();
  });
});

describe("formatAttachmentUploadProgress", () => {
  it("formats bounded whole percentages", () => {
    expect(formatAttachmentUploadProgress(0.429)).toBe("42%");
    expect(formatAttachmentUploadProgress(2)).toBe("100%");
    expect(formatAttachmentUploadProgress(Number.NaN)).toBe("0%");
  });
});
