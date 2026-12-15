import { describe, expect, it } from "vitest";
import {
  bbDesktopClipboardPngSchema,
  bbDesktopInfoSchema,
} from "../src/info.js";

const baseInfo = {
  lastCheckedAt: null,
  latestVersion: "0.0.32",
  pendingVersion: null,
  platform: "macos",
  updateAvailable: true,
  updateDownloaded: false,
  version: "0.0.31",
} as const;

describe("bbDesktopClipboardPngSchema", () => {
  const validPng = { dataUrl: "data:image/png;base64,cG5nLWJ5dGVz" };

  it("accepts a PNG data URL", () => {
    expect(bbDesktopClipboardPngSchema.parse(validPng)).toEqual(validPng);
  });

  it("rejects other MIME types and malformed data URLs", () => {
    expect(
      bbDesktopClipboardPngSchema.safeParse({
        dataUrl: "data:image/jpeg;base64,cG5nLWJ5dGVz",
      }).success,
    ).toBe(false);
    expect(
      bbDesktopClipboardPngSchema.safeParse({
        dataUrl: "https://example.com/image.png",
      }).success,
    ).toBe(false);
    expect(
      bbDesktopClipboardPngSchema.safeParse({
        dataUrl: "data:image/png;base64,not base64!",
      }).success,
    ).toBe(false);
  });

  it("rejects missing and extra keys", () => {
    expect(bbDesktopClipboardPngSchema.safeParse({}).success).toBe(false);
    expect(
      bbDesktopClipboardPngSchema.safeParse({ ...validPng, text: "no" })
        .success,
    ).toBe(false);
  });

  it("rejects non-object and legacy string payloads", () => {
    expect(bbDesktopClipboardPngSchema.safeParse(null).success).toBe(false);
    expect(bbDesktopClipboardPngSchema.safeParse(42).success).toBe(false);
    expect(
      bbDesktopClipboardPngSchema.safeParse(validPng.dataUrl).success,
    ).toBe(false);
  });

  it("rejects data URLs larger than 64 MiB", () => {
    const dataUrl = `data:image/png;base64,${"A".repeat(64 * 1024 * 1024)}`;
    expect(bbDesktopClipboardPngSchema.safeParse({ dataUrl }).success).toBe(
      false,
    );
  });
});

describe("bbDesktopInfoSchema", () => {
  it("accepts both explicit download state and legacy shell payloads", () => {
    expect(
      bbDesktopInfoSchema.safeParse({
        ...baseInfo,
        downloadState: "downloading",
      }).success,
    ).toBe(true);
    expect(bbDesktopInfoSchema.safeParse(baseInfo).success).toBe(true);
    expect(
      bbDesktopInfoSchema.safeParse({
        ...baseInfo,
        lastCheckedAt: "2026-05-21T00:00:00.000Z",
      }).success,
    ).toBe(true);
  });

  it("rejects an unknown download state", () => {
    expect(
      bbDesktopInfoSchema.safeParse({
        ...baseInfo,
        downloadState: "available",
      }).success,
    ).toBe(false);
  });
});
