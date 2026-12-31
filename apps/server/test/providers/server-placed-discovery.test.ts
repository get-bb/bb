import { PERSONAL_PROJECT_ID } from "@bb/domain";
import { expect, it } from "vitest";
import { listProviderLiveCommands } from "../../src/services/providers/provider-live-commands.js";
import {
  BB_HARNESS_PROVIDER_ID,
  installBbHarness,
} from "../helpers/bb-harness.js";
import { registerHostRpcResponder } from "../helpers/host-rpc.js";
import {
  catalogAnswer,
  requireRegistration,
} from "../helpers/provider-model-catalogs.js";
import { seedHostSession } from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

it("skips host discovery for a server provider with a host artifact", async () => {
  await withTestHarness({ seedFirstPartyProviders: false }, async (harness) => {
    await installBbHarness(harness);
    const { deps } = harness;
    const registration = requireRegistration(harness, BB_HARNESS_PROVIDER_ID);
    expect(registration.placement).toBe("server");
    expect(deps.pluginHostArtifacts.get(registration.pluginId)).toBeDefined();

    const { host, session } = seedHostSession(deps, { id: "discovery-host" });
    const responder = registerHostRpcResponder(harness, {
      hostId: host.id,
      sessionId: session.id,
      handle: ({ command }) =>
        command.type === "provider.list_models"
          ? catalogAnswer([])
          : { ok: true, result: { commands: [] } },
    });
    await deps.lifecycleDedupers.providerModelCatalogs.refreshForPrewarm(deps, {
      hostId: host.id,
      provider: registration.info,
    });
    await listProviderLiveCommands(deps, {
      providerId: registration.info.id,
      scope: {
        hostId: host.id,
        projectId: PERSONAL_PROJECT_ID,
        threadId: null,
      },
      cwd: null,
    });

    expect(responder.requests.map(({ command }) => command.type)).toEqual([]);
  });
});
