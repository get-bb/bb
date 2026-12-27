import { describe, expect, it } from "vitest";
import { createFakePluginHost, startPlugin } from "@get-bb/plugin/testing";
import { experimental_createHostEntryHarness } from "@get-bb/plugin/testing/host";
import piPlugin from "./server.js";
import hostEntry from "./src/host.js";

async function registeredDeclaration() {
  const host = createFakePluginHost({ pluginId: "provider-pi" });
  await startPlugin(piPlugin, { bb: host.bb });
  const declaration = host.harness.registrations.providerRegistrations.find(
    (entry) => entry.id === "pi",
  );
  if (declaration === undefined)
    throw new Error("expected pi to be registered");
  return declaration;
}

describe("the pi plugin's skill roots", () => {
  it("declares pi's directories as recursive, walks ancestors for .agents/skills only, and resolves the rest per host", async () => {
    const declaration = await registeredDeclaration();
    expect(declaration.experimental_nativeSkillRoots).toMatchObject({
      user: [
        { path: ".pi/agent/skills", recursive: true },
        { path: ".agents/skills", recursive: true },
      ],
      project: [
        { path: ".pi/skills", recursive: true, ancestors: false },
        { path: ".agents/skills", recursive: true, ancestors: true },
      ],
    });
    expect(declaration.experimental_resolvesNativeRoots).toBe(true);
  });

  it("answers the native-roots method the daemon calls by name", async () => {
    const harness = experimental_createHostEntryHarness(hostEntry);
    try {
      await expect(
        harness.experimental_call("resolveNativeRoots", {
          providerId: "pi",
          cwd: null,
        }),
      ).resolves.toEqual({
        skills: expect.any(Array),
        commands: expect.any(Array),
      });
    } finally {
      await harness.experimental_dispose();
    }
  });
});
