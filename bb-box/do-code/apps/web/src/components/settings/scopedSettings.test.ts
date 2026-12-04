import { describe, expect, it } from "vite-plus/test";

import {
  connectedSettingsEnvironment,
  planScopedSettingsPatch,
} from "./scopedSettings";

const environment = (label: string, connected = true) => ({
  label,
  connection: {
    phase: connected ? ("connected" as const) : ("offline" as const),
  },
});

describe("scoped settings", () => {
  it("writes the person's settings only while the server is connected", () => {
    const laptop = environment("Laptop");
    expect(connectedSettingsEnvironment(laptop)).toBe(laptop);
    expect(
      connectedSettingsEnvironment(environment("Offline", false)),
    ).toBeNull();
    expect(connectedSettingsEnvironment(null)).toBeNull();
    expect(
      planScopedSettingsPatch(environment("Offline", false), {
        followUp: "queue",
      }),
    ).toEqual({
      clientPatch: {},
      hasClientWrite: false,
      appWrite: null,
      unavailableReason: "Connect an environment to save this setting.",
    });
  });

  it("splits a change into the device's part and the person's", () => {
    expect(
      planScopedSettingsPatch(environment("Laptop"), {
        followUp: "queue",
        chatWidth: "wide",
      }),
    ).toEqual({
      clientPatch: { chatWidth: "wide" },
      hasClientWrite: true,
      appWrite: { followUp: "queue" },
      unavailableReason: null,
    });
    // Offline, the device's part is still kept.
    expect(
      planScopedSettingsPatch(environment("Offline", false), {
        followUp: "queue",
        chatWidth: "wide",
      }),
    ).toMatchObject({
      hasClientWrite: true,
      appWrite: null,
      unavailableReason: null,
    });
  });
});
