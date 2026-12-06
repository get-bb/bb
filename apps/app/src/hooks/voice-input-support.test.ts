import { describe, expect, it } from "vitest";
import { resolveVoiceSupport } from "./voice-input-support";

describe("resolveVoiceSupport", () => {
  it("blames the origin on a plain-HTTP LAN server", () => {
    expect(
      resolveVoiceSupport({
        hasMediaDevices: false,
        hasMediaRecorder: true,
        isSecureContext: false,
      }),
    ).toEqual({ isSupported: false, reason: "insecure-origin" });
  });

  it("blames the browser on a secure origin", () => {
    expect(
      resolveVoiceSupport({
        hasMediaDevices: true,
        hasMediaRecorder: false,
        isSecureContext: true,
      }),
    ).toEqual({ isSupported: false, reason: "unsupported-browser" });
  });
});
