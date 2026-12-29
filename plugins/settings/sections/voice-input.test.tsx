// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { VoiceInputSettingsSectionContent } from "./voice-input";

const devices = [
  { deviceId: "macbook-mic", label: "MacBook Pro Microphone" },
  { deviceId: "studio-mic", label: "Studio Display Microphone" },
];

afterEach(() => {
  cleanup();
});

describe("VoiceInputSettingsSectionContent", () => {
  it("falls back when the preferred microphone disconnects and restores it on reconnect", () => {
    const content = (availableDevices: typeof devices) => (
      <VoiceInputSettingsSectionContent
        devices={availableDevices}
        errorMessage={null}
        isLoading={false}
        isSupported={true}
        onPreferredChange={() => undefined}
        onRefresh={() => undefined}
        preferredDeviceId="studio-mic"
      />
    );
    const { rerender } = render(content(devices));
    expect(screen.getByRole("button", { name: "Microphone" }).textContent).toBe(
      "Studio Display Microphone",
    );

    rerender(
      content(devices.filter((device) => device.deviceId !== "studio-mic")),
    );
    expect(screen.getByRole("button", { name: "Microphone" }).textContent).toBe(
      "System default",
    );
    expect(
      screen.getByText(
        "Preferred microphone is disconnected. Using another input until it reconnects.",
      ),
    ).toBeDefined();

    rerender(content([]));
    expect(
      screen.getByRole("button", { name: "Check microphone access" }),
    ).toBeDefined();

    rerender(content(devices));
    expect(screen.getByRole("button", { name: "Microphone" }).textContent).toBe(
      "Studio Display Microphone",
    );
  });
});
