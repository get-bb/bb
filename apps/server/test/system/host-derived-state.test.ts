import type {
  HostDaemonOnlineRpcRequestMessage,
  ProviderCliStatusResponse,
} from "@bb/host-daemon-contract";
import { describe, expect, it, vi } from "vitest";
import {
  installHostDerivedStateBaseline,
  requestHostDerivedStateRefreshForPluginChange,
} from "../../src/services/hosts/host-derived-state.js";
import { setPluginAgentContributions } from "../../src/services/plugins/plugin-agent-contributions.js";
import {
  registerHostRpcResponder,
  type HostRpcHandlerResult,
} from "../helpers/host-rpc.js";
import { seedHostSession } from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

type StatusCommand = Extract<
  HostDaemonOnlineRpcRequestMessage["command"],
  { type: "provider.installation.status" }
>;

function statusAnswer(
  command: StatusCommand,
  installed: boolean,
): HostRpcHandlerResult {
  return {
    ok: true,
    result: {
      executableName: command.providerId,
      executablePath: `/usr/local/bin/${command.providerId}`,
      installed,
      installSource: "external",
      currentVersion: "1.0.0",
      latestVersion: "1.0.0",
      minimumSupportedVersion: null,
      npmPackageName: null,
      npmGlobalPackageVersion: null,
      installAction: null,
      needsUpdate: false,
      versionUnsupported: false,
    },
  };
}

const CODEX_DIRECTORY = "/opt/codex-bin";

function seedHost(harness: TestAppHarness, hostId: string) {
  let appliedPath: string | null = null;
  const { host, session } = seedHostSession(harness.deps, { id: hostId });
  const { requests } = registerHostRpcResponder(harness, {
    hostId: host.id,
    sessionId: session.id,
    onMachineEnvironment: ({ environment }) => {
      const value = environment.entries.find(
        (entry) => entry.name === "PATH",
      )?.value;
      appliedPath = typeof value === "string" ? value : null;
    },
    handle: ({ command }) => {
      if (command.type !== "provider.installation.status") {
        throw new Error(`Unexpected RPC command ${command.type}`);
      }
      return statusAnswer(
        command,
        appliedPath?.includes(CODEX_DIRECTORY) ?? false,
      );
    },
  });
  const hostChanges: string[] = [];
  harness.hub.onChangedMessage((message) => {
    if (message.entity === "host" && message.id === host.id) {
      hostChanges.push(...message.changes);
    }
  });
  return {
    hostId: host.id,
    hostChanges,
    probes: () =>
      requests.filter(
        ({ command }) => command.type === "provider.installation.status",
      ).length,
  };
}

async function codexInstalled(
  harness: TestAppHarness,
  hostId: string,
): Promise<boolean | undefined> {
  const response = await harness.app.request(
    `/api/v1/hosts/${hostId}/provider-clis/status`,
  );
  expect(response.status).toBe(200);
  const body: ProviderCliStatusResponse = await response.json();
  return body.codex?.installed;
}

describe("host-derived state owner", () => {
  it("re-probes a host after its daemon applies a changed machine environment, both ways", async () => {
    await withTestHarness(async (harness) => {
      const host = seedHost(harness, "host-derived-machine-env");
      expect(await codexInstalled(harness, host.hostId)).toBe(false);

      const setPath = async (method: "POST" | "DELETE") => {
        const changesBefore = host.hostChanges.filter(
          (change) => change === "provider-cli-status-changed",
        ).length;
        const response = await harness.app.request(
          "/api/v1/settings/machine-environment",
          {
            method,
            headers: { "content-type": "application/json" },
            body: JSON.stringify(
              method === "POST"
                ? { name: "PATH", value: `${CODEX_DIRECTORY}:/usr/bin` }
                : { name: "PATH" },
            ),
          },
        );
        expect(response.status).toBe(200);
        await vi.waitFor(() =>
          expect(
            host.hostChanges.filter(
              (change) => change === "provider-cli-status-changed",
            ).length,
          ).toBeGreaterThan(changesBefore),
        );
      };

      await setPath("POST");
      const probesAfterInstall = host.probes();
      expect(await codexInstalled(harness, host.hostId)).toBe(true);
      expect(host.probes()).toBe(probesAfterInstall);

      await setPath("DELETE");
      expect(await codexInstalled(harness, host.hostId)).toBe(false);
    });
  });

  it("re-probes after a plugin change only when it changes a provider's contributed env", async () => {
    await withTestHarness(async (harness) => {
      const host = seedHost(harness, "host-derived-plugin-env");
      let executable = "/opt/plugin/claude";
      setPluginAgentContributions({
        listSkillRootContributions: () => [],
        listAgentTools: () => [],
        listInstructionContributions: () => [],
        findAgentTool: () => undefined,
        resolveMention: async () => ({ ok: false, error: "unused" }),
        invokeAgentTool: async () => ({ success: false, contentItems: [] }),
        resolveProviderEnv: async ({ providerId }) => ({
          entries:
            providerId === "claude-code"
              ? [
                  {
                    name: "BB_CLAUDE_CODE_EXECUTABLE",
                    value: executable,
                    source: { plugin: "claude-pack" },
                    reason: "bundled",
                    recordValue: false,
                  },
                ]
              : [],
        }),
      });
      const baseline = installHostDerivedStateBaseline(harness.deps);
      try {
        await new Promise((resolve) => setTimeout(resolve, 50));
        requestHostDerivedStateRefreshForPluginChange(harness.deps);
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(host.probes()).toBe(0);

        executable = "/opt/plugin-v2/claude";
        requestHostDerivedStateRefreshForPluginChange(harness.deps);
        await vi.waitFor(() => expect(host.probes()).toBeGreaterThan(0));
      } finally {
        baseline.stop();
        setPluginAgentContributions(undefined);
      }
    });
  });
});
