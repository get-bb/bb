// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { makeHost } from "@bb/test-helpers/domain-fixtures";
import type { Host } from "@bb/domain";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sdk } from "@/lib/sdk";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import {
  MachineTypeSettings,
  offlineWarningDefaultText,
} from "./MachineTypeSettings";

vi.mock("@/lib/sdk", () => ({
  sdk: { hosts: { update: vi.fn() } },
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const laptop = makeHost({
  id: "host_air",
  name: "MacBook Air",
  kind: "laptop",
  detectedKind: "laptop",
  warnWhenOffline: false,
});

function renderSettings(host: Host) {
  vi.mocked(sdk.hosts.update).mockResolvedValue(host);
  const { wrapper } = createQueryClientTestHarness();
  render(<MachineTypeSettings host={host} />, { wrapper });
}

describe("MachineTypeSettings", () => {
  it("shows the detected type and explains the offline default", () => {
    renderSettings(laptop);
    expect(screen.getByRole("combobox", { name: "Type" }).textContent).toBe(
      "Laptop (detected)",
    );
    expect(
      screen.getByRole("switch", { name: "Warn when offline" }),
    ).toHaveProperty("ariaChecked", "false");
    expect(screen.getByText(/Default for laptops: off\./u)).toBeTruthy();
  });

  it("stores an explicit choice that differs from the default", async () => {
    renderSettings(laptop);
    fireEvent.click(screen.getByRole("switch", { name: "Warn when offline" }));
    await waitFor(() => {
      expect(sdk.hosts.update).toHaveBeenCalledWith({
        hostId: "host_air",
        notifyWhenOffline: true,
      });
    });
  });

  it("goes back to the default when the choice matches it", async () => {
    renderSettings({
      ...laptop,
      notifyWhenOffline: true,
      warnWhenOffline: true,
    });
    fireEvent.click(screen.getByRole("switch", { name: "Warn when offline" }));
    await waitFor(() => {
      expect(sdk.hosts.update).toHaveBeenCalledWith({
        hostId: "host_air",
        notifyWhenOffline: null,
      });
    });
  });

  it("names each default", () => {
    expect(offlineWarningDefaultText("desktop")).toBe(
      "Default for desktops: on.",
    );
    expect(offlineWarningDefaultText("cloud")).toBe(
      "Default for cloud machines: on.",
    );
    expect(offlineWarningDefaultText(null)).toBe(
      "Default for machines of unknown type: on.",
    );
  });
});
