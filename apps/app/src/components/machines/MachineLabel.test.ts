import { makeHost } from "@bb/test-helpers/domain-fixtures";
import { describe, expect, it } from "vitest";
import { resolveMachineIconProvider } from "./MachineLabel";

describe("resolveMachineIconProvider", () => {
  it("uses a provider fallback, not the laptop glyph or another provider's presentation, when an ephemeral machine's provider is not loaded", () => {
    const provider = resolveMachineIconProvider(
      makeHost({
        name: "Sandbox abc123",
        type: "ephemeral",
        machineProviderId: "modal-sandbox",
      }),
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
