import { describe, expect, it } from "vitest";
import { machineProviderOf } from "../src/machine-icon.js";

describe("machineProviderOf", () => {
  it("uses a provider fallback, not the laptop glyph or another provider's presentation, when an ephemeral machine's provider is not loaded", () => {
    const provider = machineProviderOf(
      { type: "ephemeral", machineProviderId: "modal-sandbox" },
      {
        id: "other-provider",
        displayName: "Other",
        icon: "Cloud",
        logoUrl: null,
      },
    );

    expect(provider).not.toBeNull();
    expect(provider?.id).toBe("modal-sandbox");
    expect(provider?.icon).not.toBe("Cloud");
  });
});
