import { expect, it, vi } from "vitest";
import {
  createFakePluginHost,
  makeHostResponse,
  startPlugin,
} from "@get-bb/plugin/testing";
import entry from "./server.js";
import { usageSnapshotSchema } from "./usage-schema.js";
import {
  usageListMethod,
  usageFetchMethod,
  usageFetchInputSchema,
  usageRenameMethod,
} from "./usage-source-contract.js";

it("resumes an interrupted refresh in inventory order even after discovery order changes", async () => {
  const controller = new AbortController();
  const reads: string[] = [];
  let order = ["beta"];
  const { bb, harness } = createFakePluginHost({
    pluginId: "bb--provider-usage",
    sdk: {
      system: { config: async () => null },
      hosts: { list: async () => [] },
      providers: { catalog: async () => [] },
      plugins: {
        experimental_discoverRpc: async () =>
          order.map((pluginId) => ({
            pluginId,
            displayName: pluginId,
            method: usageListMethod,
          })),
        callRpc: async ({ method, pluginId, input }) => {
          if (method === usageListMethod)
            return {
              resources: ["one", "two"].map((id) => ({
                id,
                providerId: "codex",
                label: id,
                scope: { kind: "shared" },
              })),
            };
          reads.push(
            pluginId + ":" + usageFetchInputSchema.parse(input).resourceId,
          );
          if (reads.length === 3) controller.abort();
          return {
            observedAt: 123,
            usage: {
              status: "ok",
              accountEmail: null,
              planLabel: pluginId,
              windows: [],
            },
          };
        },
      },
    },
  });
  try {
    await startPlugin(entry, { bb });
    const list = {
      force: false,
      machineIds: null,
      providerIds: [],
      maxAgeMs: 60_000,
    };
    const read = { ...list, providerIds: ["codex"] };
    await harness.behavior.callRpc("getUsage", list);
    order = ["alpha", "beta"];
    await expect(
      harness.behavior.callRpc(
        "getUsage",
        { ...read, force: true },
        { signal: controller.signal },
      ),
    ).rejects.toMatchObject({ code: "handler_error" });
    expect(reads).toEqual(["beta:one", "beta:two", "alpha:one"]);
    expect(await harness.behavior.callRpc("getUsage", list)).toMatchObject({
      machines: [
        {
          id: "source:beta",
          providers: [{ usage: { status: "ok" } }, { usage: { status: "ok" } }],
        },
        {
          id: "source:alpha",
          providers: [{ usage: { status: "ok" } }, { usage: null }],
        },
      ],
    });
    await harness.behavior.callRpc("getUsage", read);
    expect(reads).toEqual(["beta:one", "beta:two", "alpha:one", "alpha:two"]);
  } finally {
    await harness.dispose();
  }
});

it.each([{ machineIds: null }, { machineIds: ["host"] }])(
  "resolves resource metadata without native usage support for $machineIds",
  async ({ machineIds }) => {
    const host = createFakePluginHost({
      pluginId: "bb--provider-usage",
      sdk: {
        system: { config: async () => ({ primaryHostId: null }) },
        hosts: {
          list: async () => [
            makeHostResponse({ id: "host", status: "connected" }),
          ],
        },
        providers: {
          catalog: async () => [
            {
              id: "external-agent",
              displayName: "External Agent",
              logoUrl: "/external-agent.svg",
              info: {
                id: "external-agent",
                displayName: "External Agent",
                logoUrl: "/external-agent.svg",
                icon: { glyph: "external/agent" },
              },
            },
            {
              id: "unused-agent",
              displayName: "Unused Agent",
              logoUrl: null,
              info: null,
            },
          ],
        },
        plugins: {
          experimental_discoverRpc: async () => [
            {
              pluginId: "quota",
              displayName: "Quota",
              method: usageListMethod,
            },
          ],
          callRpc: async () => ({
            resources: [
              {
                id: "account",
                providerId: "external-agent",
                label: "External Agent",
                scope: { kind: "host", hostId: "host", hostName: "Host" },
              },
            ],
          }),
        },
      },
    });
    await startPlugin(entry, { bb: host.bb });
    try {
      const snapshot = await host.harness.behavior.callRpc("getUsage", {
        force: false,
        machineIds,
        providerIds: [],
        maxAgeMs: 0,
      });
      expect(snapshot).toMatchObject({
        machines: [
          {
            providers: [
              {
                providerId: "external-agent",
                displayName: "External Agent",
                logoUrl: "/external-agent.svg",
                icon: { glyph: "external/agent" },
              },
            ],
          },
        ],
      });
    } finally {
      await host.harness.lifecycle.dispose();
    }
  },
);

it.each([{ machineIds: null }, { machineIds: ["primary-host"] }])(
  "resolves installed-only provider metadata from the catalog for a non-primary host for $machineIds",
  async ({ machineIds }) => {
    const antigravityInfo = {
      id: "acp-antigravity",
      pluginId: "provider-acp",
      displayName: "Antigravity",
      available: true,
      maintenance: { health: true, usage: true, installation: false },
      logoUrl: "/api/v1/system/providers/acp-antigravity/logo?h=ef068db2",
      icon: { glyph: "provider-acp/registry-antigravity-acp" },
      capabilities: {
        supportsThreadArchive: false,
        supportsThreadRename: false,
        supportsServiceTier: true,
        supportsNativeUserQuestion: false,
        permissionModes: ["accept-edits" as const, "full" as const],
        supportsFork: true,
        supportsSessionRewind: false,
        modelCatalogScope: "host" as const,
      },
      composerActions: [],
      completedTurnDisplay: "collapse" as const,
      strings: {
        signInHint: "Run `agy acp --login` on the machine to sign in.",
        expiredHint:
          "Your Antigravity session expired. Run `agy acp --login`, then reload.",
        installUrl: "https://antigravity.google/docs/cli",
      },
      reasoningLevels: [],
      serviceTiers: [],
    };
    const host = createFakePluginHost({
      pluginId: "bb--provider-usage",
      sdk: {
        system: { config: async () => ({ primaryHostId: "primary-host" }) },
        hosts: {
          list: async () => [
            makeHostResponse({
              id: "primary-host",
              name: "Laptop",
              status: "connected",
            }),
            makeHostResponse({
              id: "remote-host",
              name: "Workstation",
              status: "connected",
            }),
          ],
        },
        providers: {
          list: async () => [
            { id: "codex", displayName: "Codex", logoUrl: "/codex.svg" },
          ],
          catalog: async () => [
            {
              id: "codex",
              displayName: "Codex",
              pluginId: "provider-codex",
              pluginName: "Codex",
              pluginEnabled: true,
              enabled: true,
              available: true,
              logoUrl: "/codex.svg",
              info: null,
            },
            {
              id: "acp-antigravity",
              displayName: "Antigravity",
              pluginId: "provider-acp",
              pluginName: "ACP providers",
              pluginEnabled: true,
              enabled: true,
              available: true,
              logoUrl: antigravityInfo.logoUrl,
              info: antigravityInfo,
            },
          ],
        },
        plugins: {
          experimental_discoverRpc: async () => [
            {
              pluginId: "provider-acp",
              displayName: "ACP providers",
              method: usageListMethod,
            },
          ],
          callRpc: async () => ({
            resources: [
              {
                id: JSON.stringify(["remote-host", "acp-antigravity"]),
                providerId: "acp-antigravity",
                label: "Antigravity",
                scope: {
                  kind: "host",
                  hostId: "remote-host",
                  hostName: "Workstation",
                },
              },
            ],
          }),
        },
      },
    });
    await startPlugin(entry, { bb: host.bb });
    try {
      const snapshot = await host.harness.behavior.callRpc("getUsage", {
        force: false,
        machineIds,
        providerIds: [],
        maxAgeMs: 0,
      });
      expect(snapshot).toMatchObject({
        machines: [
          { id: "primary-host" },
          {
            id: "remote-host",
            providers: [
              {
                providerId: "acp-antigravity",
                displayName: "Antigravity",
                logoUrl:
                  "/api/v1/system/providers/acp-antigravity/logo?h=ef068db2",
                icon: { glyph: "provider-acp/registry-antigravity-acp" },
                signInHint: "Run `agy acp --login` on the machine to sign in.",
                expiredHint:
                  "Your Antigravity session expired. Run `agy acp --login`, then reload.",
              },
            ],
          },
        ],
      });
    } finally {
      await host.harness.lifecycle.dispose();
    }
  },
);

it("lists cheaply, fetches only the selected source/provider, preserves failed measurements, and evicts removed resources", async () => {
  let enabled = true;
  let failure = false;
  let hasWork = true;
  const rpc = vi.fn(async ({ pluginId, method, input }) => {
    if (method === usageListMethod)
      return pluginId === "pool"
        ? {
            label: "Account Pooler",
            resources: [
              {
                id: "claude",
                providerId: "claude-code",
                label: "claude@example.com",
                scope: { kind: "shared" },
              },
              {
                id: "personal",
                providerId: "codex",
                label: "personal@example.com",
                scope: { kind: "shared" },
              },
              ...(hasWork
                ? [
                    {
                      id: "work",
                      providerId: "codex",
                      label: "work@example.com",
                      scope: { kind: "shared" },
                    },
                  ]
                : []),
            ],
          }
        : {
            resources: [
              {
                id: "host",
                providerId: "codex",
                label: "Codex",
                scope: { kind: "host", hostId: "host", hostName: "Machine" },
              },
            ],
          };
    if (failure && input.resourceId === "claude") {
      return {
        observedAt: null,
        usage: {
          status: "error",
          message: "Subscription required.",
          accountEmail: null,
          planLabel: null,
        },
      };
    }
    if (failure && input.resourceId === "work")
      throw new Error("Upstream failed");
    return {
      observedAt: 123,
      usage: {
        status: "ok",
        accountEmail: `${input.resourceId}@example.com`,
        planLabel: null,
        windows: [
          {
            id: "week",
            label: "Weekly",
            usedPercent: 42,
            resetsAt: null,
            model: null,
            cost: null,
          },
        ],
      },
    };
  });
  const host = createFakePluginHost({
    pluginId: "bb--provider-usage",
    sdk: {
      system: { config: async () => ({ primaryHostId: null }) },
      hosts: {
        list: async () => [
          makeHostResponse({
            id: "host",
            name: "Machine",
            status: "connected",
          }),
        ],
      },
      providers: {
        catalog: async () => [
          {
            id: "codex",
            displayName: "Codex",
            logoUrl: "/codex.svg",
            info: null,
          },
          {
            id: "claude-code",
            displayName: "Claude Code",
            logoUrl: "/claude.svg",
            info: null,
          },
        ],
      },
      plugins: {
        experimental_discoverRpc: async () =>
          enabled
            ? [
                {
                  pluginId: "pool",
                  displayName: "Account Pooler",
                  method: usageListMethod,
                },
                {
                  pluginId: "local",
                  displayName: "Codex",
                  method: usageListMethod,
                },
              ]
            : [],
        callRpc: rpc,
      },
    },
  });
  await startPlugin(entry, { bb: host.bb });
  const request = {
    force: false,
    machineIds: null,
    providerIds: [],
    maxAgeMs: 60_000,
  };
  try {
    const listed = await host.harness.behavior.callRpc("getUsage", request);
    expect(listed).toMatchObject({
      machines: [
        { id: "host" },
        {
          id: "source:pool",
          providers: [
            { providerId: "codex", usage: null },
            { providerId: "codex", usage: null },
            { providerId: "claude-code", usage: null },
          ],
        },
      ],
    });
    expect(
      rpc.mock.calls.every(([args]) => args.method === usageListMethod),
    ).toBe(true);
    const target = {
      ...request,
      machineIds: ["source:pool"],
      providerIds: ["codex"],
    };
    await host.harness.behavior.callRpc("getUsage", target);
    expect(
      rpc.mock.calls
        .filter(([args]) => args.method === usageFetchMethod)
        .map(([args]) => [
          args.pluginId,
          args.input.resourceId,
          args.input.refresh,
        ]),
    ).toEqual([
      ["pool", "personal", false],
      ["pool", "work", false],
    ]);
    await host.harness.behavior.callRpc("getUsage", target);
    expect(
      rpc.mock.calls.filter(([args]) => args.method === usageFetchMethod),
    ).toHaveLength(2);
    failure = true;
    expect(
      await host.harness.behavior.callRpc("getUsage", {
        ...target,
        providerIds: ["codex", "claude-code"],
        force: true,
      }),
    ).toMatchObject({
      machines: [
        { id: "host" },
        {
          id: "source:pool",
          error: null,
          providers: [
            { usage: { status: "ok" } },
            {
              usage: { status: "ok" },
              refreshError: "Usage could not be refreshed.",
            },
            { usage: { status: "error", message: "Subscription required." } },
          ],
        },
      ],
    });
    failure = false;
    hasWork = false;
    expect(
      await host.harness.behavior.callRpc("getUsage", {
        ...target,
        force: true,
      }),
    ).toMatchObject({
      machines: [
        { id: "host" },
        {
          id: "source:pool",
          error: null,
          providers: [{ id: "pool:personal" }, { id: "pool:claude" }],
        },
      ],
    });
    await host.harness.behavior.callRpc("getUsage", {
      ...target,
      providerIds: ["claude-code"],
    });
    expect(
      rpc.mock.calls
        .filter(([args]) => args.method === usageFetchMethod)
        .at(-1)?.[0].input.resourceId,
    ).toBe("claude");
    await host.harness.behavior.callRpc("getUsage", {
      ...target,
      machineIds: null,
    });
    expect(
      rpc.mock.calls
        .filter(([args]) => args.method === usageFetchMethod)
        .at(-1)?.[0].pluginId,
    ).toBe("local");
    enabled = false;
    expect(
      await host.harness.behavior.callRpc("getUsage", request),
    ).toMatchObject({ machines: [{ id: "host", providers: [] }] });
  } finally {
    await host.harness.lifecycle.dispose();
  }
});

it("keeps an unconfigured shared group without hosts or measurement requests", async () => {
  const rpc = vi.fn(async () => ({ label: "Account Pooler", resources: [] }));
  const host = createFakePluginHost({
    pluginId: "bb--provider-usage",
    sdk: {
      system: { config: async () => ({ primaryHostId: null }) },
      hosts: { list: async () => [] },
      providers: { catalog: async () => [] },
      plugins: {
        experimental_discoverRpc: async () => [
          { pluginId: "pool", displayName: "Pool", method: usageListMethod },
        ],
        callRpc: rpc,
      },
    },
  });
  await startPlugin(entry, { bb: host.bb });
  try {
    await expect(
      host.harness.behavior.callRpc("getUsage", {
        force: false,
        machineIds: null,
        providerIds: [],
        maxAgeMs: 0,
      }),
    ).resolves.toEqual({
      machines: [
        {
          id: "source:pool",
          displayName: "Account Pooler",
          status: "connected",
          providers: [],
          error: null,
        },
      ],
    });
    expect(rpc).toHaveBeenCalledTimes(1);
  } finally {
    await host.harness.lifecycle.dispose();
  }
});

it("collapses known account observations per machine, preserves unknown identities, and normalizes display labels", async () => {
  const { bb, harness } = createFakePluginHost({
    pluginId: "bb--provider-usage",
    sdk: {
      system: { config: async () => ({ primaryHostId: null }) },
      hosts: {
        list: async () => [
          makeHostResponse({ id: "host", status: "connected" }),
        ],
      },
      providers: { catalog: async () => [] },
      plugins: {
        experimental_discoverRpc: async () => [
          { pluginId: "adapter", displayName: "Adapter" },
          { pluginId: "custom", displayName: "Custom" },
        ],
        callRpc: async ({ pluginId, method }) =>
          method === usageListMethod
            ? {
                resources: [
                  {
                    id: "account",
                    providerId: "codex",
                    accountKey: null,
                    label: "same@example.com",
                    scope: { kind: "host", hostId: "host", hostName: "Host" },
                  },
                  {
                    id: "unknown",
                    providerId: "other",
                    accountKey: null,
                    label: "same@example.com",
                    scope: { kind: "host", hostId: "host", hostName: "Host" },
                  },
                ],
              }
            : {
                accountKey: "issuer:account:1",
                observedAt: 123,
                usage: {
                  status: "ok",
                  accountEmail: "same@example.com",
                  planLabel: "max",
                  plan: { id: "max", multiplier: 20 },
                  windows: [
                    {
                      id: "week",
                      kind: "weekly",
                      label: "168 hour window",
                      model: null,
                      resetsAt: null,
                      cost: null,
                      usedPercent: pluginId === "adapter" ? 42 : 81,
                    },
                  ],
                },
              },
      },
    },
  });
  try {
    await startPlugin(entry, { bb });
    const snapshot = await harness.behavior.callRpc("getUsage", {
      force: false,
      machineIds: ["host"],
      providerIds: ["codex"],
      maxAgeMs: 0,
    });
    expect(snapshot).toMatchObject({
      machines: [
        {
          providers: [
            {
              id: "adapter:account",
              usage: {
                planLabel: "Max (20x)",
                windows: [{ label: "Weekly limit", usedPercent: 42 }],
              },
            },
            { id: "adapter:unknown", usage: null },
            { id: "custom:unknown", usage: null },
          ],
        },
      ],
    });
    expect(JSON.stringify(snapshot)).not.toContain("81");
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("renames through the source that owns the account and keeps names for sources that cannot rename", async () => {
  let pooledLabel = "work@example.com";
  const rpc = vi.fn(async ({ pluginId, method, input }) => {
    if (method === usageRenameMethod) {
      if (input.name === "Taken") throw new Error("Choose a different name.");
      pooledLabel = input.name;
      return { label: pooledLabel };
    }
    if (method === usageFetchMethod)
      return {
        observedAt: 123,
        usage: {
          status: "ok",
          accountEmail: "work@example.com",
          planLabel: null,
          windows: [],
        },
      };
    return pluginId === "pool"
      ? {
          label: "Account Pooler",
          resources: [
            {
              id: "work",
              providerId: "codex",
              label: pooledLabel,
              scope: { kind: "shared" },
            },
          ],
        }
      : {
          resources: [
            {
              id: '["host","acp-antigravity"]',
              providerId: "acp-antigravity",
              label: "Antigravity",
              scope: { kind: "host", hostId: "host", hostName: "Mac" },
            },
          ],
        };
  });
  const host = createFakePluginHost({
    pluginId: "bb--provider-usage",
    sdk: {
      system: { config: async () => ({ primaryHostId: null }) },
      hosts: {
        list: async () => [
          makeHostResponse({ id: "host", name: "Mac", status: "connected" }),
        ],
      },
      providers: { catalog: async () => [] },
      plugins: {
        experimental_discoverRpc: async (input) =>
          (input?.method === usageRenameMethod
            ? ["pool"]
            : ["pool", "provider-acp"]
          ).map((pluginId) => ({
            pluginId,
            displayName: pluginId,
            method: input?.method ?? usageListMethod,
          })),
        callRpc: rpc,
      },
    },
  });
  await startPlugin(entry, { bb: host.bb });
  const names = async () => {
    const snapshot = usageSnapshotSchema.parse(
      await host.harness.behavior.callRpc("getUsage", {
        force: false,
        machineIds: null,
        providerIds: ["codex"],
        maxAgeMs: 60_000,
      }),
    );
    return snapshot.machines.flatMap((machine) =>
      machine.providers.map((provider) => [provider.id, provider.accountLabel]),
    );
  };
  const antigravity = 'provider-acp:["host","acp-antigravity"]';
  const rename = (id: string, name: string) =>
    host.harness.behavior.callRpc("renameAccount", { id, name });
  try {
    expect(await names()).toEqual([
      [antigravity, null],
      ["pool:work", "work@example.com"],
    ]);
    await rename("pool:work", " Codex Work ");
    await rename(antigravity, "Gemini Studio");
    expect(await names()).toEqual([
      [antigravity, "Gemini Studio"],
      ["pool:work", "Codex Work"],
    ]);
    expect(
      rpc.mock.calls
        .filter(([call]) => call.method === usageRenameMethod)
        .map(([call]) => [call.pluginId, call.input]),
    ).toEqual([["pool", { resourceId: "work", name: "Codex Work" }]]);
    expect(
      host.harness.inspection.realtimeSignals.filter(({ channel }) =>
        channel.endsWith("accountRenamed"),
      ),
    ).toHaveLength(1);
    await expect(rename("pool:work", "Taken")).rejects.toThrow(
      "Choose a different name.",
    );
    await expect(rename("pool:removed", "Gone")).rejects.toThrow(
      "no longer listed",
    );
    await expect(rename(antigravity, "   ")).rejects.toThrow();
    expect(await names()).toEqual([
      [antigravity, "Gemini Studio"],
      ["pool:work", "Codex Work"],
    ]);
  } finally {
    await host.harness.lifecycle.dispose();
  }
});

it("keeps getUsage input validation and forwards caller cancellation without legacy", async () => {
  const { bb, harness } = createFakePluginHost({
    pluginId: "bb--provider-usage",
  });
  await startPlugin(entry, { bb });
  try {
    await expect(
      harness.behavior.callRpc("getUsage", { force: "yes" }),
    ).rejects.toThrow();
    const ctrl = new AbortController();
    ctrl.abort(new Error("usage cancelled"));
    await expect(
      harness.behavior.callRpc(
        "getUsage",
        { force: false, providerIds: [], machineIds: null, maxAgeMs: 0 },
        { signal: ctrl.signal },
      ),
    ).rejects.toThrow(/usage cancelled|abort/i);
  } finally {
    await harness.lifecycle.dispose();
  }
});
