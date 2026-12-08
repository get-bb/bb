import path from "node:path";
import { describe, expect, it } from "vitest";
import { createProviderForId } from "./provider-registry.js";
import type { AgentRuntimeBridgeLaunch } from "./types.js";

const dynamicAcpLaunchSpec = {
  displayName: "Custom ACP",
  command: "custom-agent",
  args: ["serve"],
  env: { CUSTOM_AGENT_TOKEN: "token" },
  cwd: "/agent-home",
  modelCli: {
    listArgs: ["models", "list"],
    selectFlag: "--model",
    primaryModels: ["model-a"],
  },
};

const ACP_BRIDGE_LAUNCH: AgentRuntimeBridgeLaunch = {
  pluginId: "provider-fixture",
  dataDir: "/data/plugins/provider-fixture/bridge-data",
  source: {
    kind: "artifact",
    digest: "e".repeat(64),
    artifactPath: "/data/provider-bridges/acp.mjs",
  },
  providerOptions: {
    acpLaunchSpec: {
      displayName: "Grok Build",
      command: "grok",
      args: ["agent", "stdio"],
      env: {},
    },
  },
  envPassthrough: [],
  capabilities: {
    providerInstallation: false,
    supportsServiceTier: true,
    permissionModes: ["accept-edits", "full"],
    supportsThreadArchive: false,
    supportsThreadRename: false,
    fork: "tip",
  },
};

const PI_BRIDGE_LAUNCH: AgentRuntimeBridgeLaunch = {
  pluginId: "provider-fixture",
  dataDir: "/data/plugins/provider-fixture/bridge-data",
  source: {
    kind: "artifact",
    digest: "b".repeat(64),
    artifactPath: "/data/provider-bridges/pi.mjs",
  },
  providerOptions: {},
  envPassthrough: [],
  capabilities: {
    providerInstallation: false,
    supportsServiceTier: false,
    permissionModes: ["full"],
    supportsThreadArchive: false,
    supportsThreadRename: false,
    fork: "checkpoint",
  },
};

describe("provider registry", () => {
  it("starts bridge workers with only the daemon's Node network flags", () => {
    const execArgv = process.execArgv;
    process.execArgv = [
      ...execArgv,
      "--use-system-ca",
      "--inspect",
      "--use-env-proxy",
    ];
    try {
      const provider = createProviderForId("pi", {
        bridgeBundleDir: "/tmp",
        bridgeLaunch: PI_BRIDGE_LAUNCH,
      });
      expect(provider.process.args).toEqual([
        "--use-system-ca",
        "--use-env-proxy",
        path.resolve("/tmp", "bb-provider-bridge-worker.mjs"),
        "/data/provider-bridges/pi.mjs",
        "provider-fixture",
        "/data/plugins/provider-fixture/bridge-data",
      ]);
    } finally {
      process.execArgv = execArgv;
    }
  });

  it("carries a configured acp agent's declared launch spec", () => {
    const provider = createProviderForId("acp-custom", {
      bridgeLaunch: {
        ...ACP_BRIDGE_LAUNCH,
        providerOptions: { acpLaunchSpec: dynamicAcpLaunchSpec },
      },
    });

    expect(provider.id).toBe("acp-custom");
    expect(
      provider.buildCommandPlan({ type: "model/list", envVars: {} }),
    ).toMatchObject({
      kind: "request",
      method: "model/list",
      params: {
        providerOptions: { acpLaunchSpec: dynamicAcpLaunchSpec },
      },
    });

    const startPlan = provider.buildCommandPlan({
      type: "thread/start",
      threadId: "thread-1",
      cwd: "/workspace",
      options: {
        providerOptions: {},
        permissionMode: "full",
        permissionScope: "full",
        approvalReviewer: null,
        permissionEscalation: null,
        envVars: { BB_THREAD_ID: "thread-1" },
        additionalDirectories: [],
        additionalWorkspaceWriteRoots: ["/extra-root"],
      },
      instructionMode: "append",
    });
    expect(startPlan).toMatchObject({
      kind: "request",
      method: "thread/start",
      params: {
        options: {
          providerOptions: {
            acpLaunchSpec: dynamicAcpLaunchSpec,
          },
        },
      },
    });
  });

  it("carries session write roots and declared capabilities onto an artifact bridge", () => {
    const provider = createProviderForId("codex", {
      bridgeLaunch: {
        pluginId: "provider-fixture",
        dataDir: "/data/plugins/provider-fixture/bridge-data",
        providerOptions: {},
        envPassthrough: [],
        source: {
          kind: "artifact",
          digest: "b".repeat(64),
          artifactPath: "/data/provider-bridges/codex.mjs",
        },
        capabilities: {
          providerInstallation: false,
          supportsServiceTier: true,
          permissionModes: ["accept-edits", "auto", "full"],
          supportsThreadArchive: true,
          supportsThreadRename: true,
          fork: "checkpoint",
        },
      },
    });

    expect(provider.capabilities).toMatchObject({
      supportsThreadArchive: true,
      supportsThreadRename: true,
      supportsFork: true,
      supportsServiceTier: true,
      permissionModes: ["accept-edits", "auto", "full"],
    });
    const plan = provider.buildCommandPlan({
      type: "thread/start",
      threadId: "thread-1",
      cwd: "/workspace",
      options: {
        providerOptions: {},
        permissionMode: "full",
        permissionScope: "full",
        approvalReviewer: null,
        permissionEscalation: null,
        additionalDirectories: [],
        additionalWorkspaceWriteRoots: ["/extra-root"],
      },
      instructionMode: "append",
    });
    expect(plan).toMatchObject({
      kind: "request",
      method: "thread/start",
      params: {
        options: {
          providerOptions: {},
        },
      },
    });
  });
});
