// @vitest-environment jsdom

import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { makeHost } from "@bb/test-helpers/domain-fixtures";
import type { Host } from "@bb/domain";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  fakeMachines,
  machineApi,
  resetMachineApi,
} from "../testing/fake-machines";
import { renderDetail } from "../testing/render-section";

beforeEach(resetMachineApi);
afterEach(cleanup);

const laptop = makeHost({
  id: "host_air",
  name: "MacBook Air",
  kind: "laptop",
  detectedKind: "laptop",
  warnWhenOffline: false,
});

async function renderSettings(host: Host) {
  machineApi.update.mockResolvedValue(host);
  await renderDetail(
    "machines",
    host.id,
    fakeMachines({ hosts: () => [host] }),
  );
  return screen.findByRole("switch", { name: "Warn when offline" });
}

describe("MachineTypeSettings", () => {
  it("stores an explicit choice that differs from the default", async () => {
    fireEvent.click(await renderSettings(laptop));
    await waitFor(() => {
      expect(machineApi.update).toHaveBeenCalledWith("host_air", {
        notifyWhenOffline: true,
      });
    });
  });

  it("goes back to the default when the choice matches it", async () => {
    fireEvent.click(
      await renderSettings({
        ...laptop,
        notifyWhenOffline: true,
        warnWhenOffline: true,
      }),
    );
    await waitFor(() => {
      expect(machineApi.update).toHaveBeenCalledWith("host_air", {
        notifyWhenOffline: null,
      });
    });
  });
});
