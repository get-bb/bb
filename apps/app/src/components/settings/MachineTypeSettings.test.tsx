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
import { sdk } from "@bb/app-kit/sdk";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { MachineTypeSettings } from "./MachineTypeSettings";

vi.mock("@bb/app-kit/sdk", () => ({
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
});
