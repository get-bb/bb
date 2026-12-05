import {
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
} from "@bb-box/agents-shared/types";
import { describe, expect, it } from "vite-plus/test";

import { uploadAllowed } from "./uploads";

const picture = {
  name: "screenshot.png",
  mimeType: "image/png",
  sizeBytes: 3,
} as const;

describe("uploadAllowed", () => {
  it("allows supported pictures", () => {
    expect(uploadAllowed(picture)).toBe(true);
  });

  it("refuses picture types that providers do not take", () => {
    expect(uploadAllowed({ ...picture, mimeType: "image/svg+xml" })).toBe(
      false,
    );
  });

  it("allows any other file, without holding it to a picture's limits", () => {
    expect(
      uploadAllowed({
        type: "file",
        name: "report.pdf",
        mimeType: "application/pdf",
        sizeBytes: PROVIDER_SEND_TURN_MAX_IMAGE_BYTES + 1,
      }),
    ).toBe(true);
    expect(
      uploadAllowed({
        type: "file",
        name: "diagram.svg",
        mimeType: "image/svg+xml",
        sizeBytes: 3,
      }),
    ).toBe(true);
  });

  it("refuses empty, oversized and nameless uploads", () => {
    expect(uploadAllowed({ ...picture, sizeBytes: 0 })).toBe(false);
    expect(
      uploadAllowed({
        ...picture,
        sizeBytes: PROVIDER_SEND_TURN_MAX_IMAGE_BYTES + 1,
      }),
    ).toBe(false);
    expect(
      uploadAllowed({
        type: "file",
        name: "archive.zip",
        mimeType: "application/zip",
        sizeBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES + 1,
      }),
    ).toBe(false);
    expect(uploadAllowed({ ...picture, name: "   " })).toBe(false);
    expect(
      uploadAllowed({
        type: "file",
        name: "a.bin",
        mimeType: " ",
        sizeBytes: 3,
      }),
    ).toBe(false);
  });
});
