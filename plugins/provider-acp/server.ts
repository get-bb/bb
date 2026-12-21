import { registerUsageSource } from "./src/usage-source.js";
import type {
  BbPluginApi,
  PluginProviderDeclaration,
} from "@get-bb/plugin-sdk";
import type { AcpAgentProbe } from "@get-bb/plugin-sdk/provider-bridge/acp";
import { z } from "zod";
import { type AcpAgentDefinition } from "./src/agents.js";
import { resolveConfiguredAcpAgents } from "./src/configured-agents.js";
import { acpHostContract } from "./src/contract.js";
import { acpProviderDeclaration } from "./src/declaration.js";
import { applyAcpAgentProbe } from "./src/probe-capabilities.js";
import { registerAcpRegistry } from "./src/registry-service.js";
import {
  KNOWN_ACP_AGENTS,
  RESERVED_ACP_PROVIDER_IDS,
} from "./src/known-agents.js";

const CUSTOM_AGENTS_SETTING_DESCRIPTION =
  "A JSON array of ACP agents to add. Each entry needs id, displayName and command; see the guide for the optional fields.";

function probeKey(agent: AcpAgentDefinition): string {
  return JSON.stringify([
    agent.id,
    agent.launch.command,
    agent.launch.args,
    agent.launch.env,
  ]);
}

const REGISTRY_PROVIDER_IDS_OF_SHIPPED_AGENTS = ["acp-grok-build"];

export default async function acpProvidersPlugin(
  bb: BbPluginApi,
): Promise<void> {
  registerUsageSource(bb);
  const host = bb.hosts.experimental_client({ contract: acpHostContract });
  const settings = bb.settings.define({
    customAgents: {
      type: "string",
      label: "Custom agents",
      description: CUSTOM_AGENTS_SETTING_DESCRIPTION,
      experimental_multiline: true,
      experimental_schema: z.string().superRefine((value, context) => {
        const { warnings } = resolveConfiguredAcpAgents({
          settingValue: value,
          reservedProviderIds: RESERVED_ACP_PROVIDER_IDS,
          shippedAgents: KNOWN_ACP_AGENTS,
        });
        const errors = warnings.map((warning) => {
          if (warning.includes("not valid JSON")) {
            return "Custom agents must be valid JSON.";
          }
          if (warning.includes("must be a JSON array")) {
            return "Custom agents must be a JSON array.";
          }
          return warning.replace(/^ACP custom agent setting: /u, "");
        });
        if (errors.length > 0) {
          context.addIssue({ code: "custom", message: errors.join(" ") });
        }
      }),
      default: "",
    },
  });

  registerAcpRegistry({
    bb,
    readCustomAgents: async () => (await settings.get()).customAgents,
    writeCustomAgents: async (value) => {
      await settings.experimental_set({ customAgents: value });
    },
    reservedProviderIds: new Set([
      ...KNOWN_ACP_AGENTS.map((agent) => agent.id),
      ...REGISTRY_PROVIDER_IDS_OF_SHIPPED_AGENTS,
    ]),
  });

  const registered = new Map<string, { key: string; dispose(): void }>();

  const narrowed = new Map<string, AcpAgentDefinition>();
  let configuredAgents: readonly AcpAgentDefinition[] = [];

  function desiredAgents(): AcpAgentDefinition[] {
    const configuredIds = new Set(configuredAgents.map((agent) => agent.id));
    return [
      ...KNOWN_ACP_AGENTS.filter((agent) => !configuredIds.has(agent.id)),
      ...configuredAgents,
    ].map((agent) => narrowed.get(probeKey(agent)) ?? agent);
  }

  function register(declaration: PluginProviderDeclaration): void {
    try {
      const { dispose } = bb.providers.register(declaration);
      registered.set(declaration.id, {
        key: JSON.stringify(declaration),
        dispose,
      });
    } catch (error) {
      bb.log.error(
        `Could not register ACP provider "${declaration.id}": ${String(error)}`,
      );
    }
  }

  function reconcile(agents: readonly AcpAgentDefinition[]): void {
    const desired = new Map(
      agents.map((agent) => [agent.id, acpProviderDeclaration(agent)]),
    );
    for (const [id, entry] of [...registered]) {
      const next = desired.get(id);
      if (next !== undefined && JSON.stringify(next) === entry.key) {
        continue;
      }
      entry.dispose();
      registered.delete(id);
    }
    for (const [id, declaration] of desired) {
      if (registered.has(id)) {
        continue;
      }
      register(declaration);
    }
  }

  function resolveAndReconcile(settingValue: string): void {
    const resolved = resolveConfiguredAcpAgents({
      settingValue,
      reservedProviderIds: RESERVED_ACP_PROVIDER_IDS,
      shippedAgents: KNOWN_ACP_AGENTS,
    });
    for (const warning of resolved.warnings) {
      bb.log.warn(warning);
    }
    configuredAgents = resolved.agents;
    reconcile(desiredAgents());
    if (resolved.agents.length > 0) {
      bb.log.info(
        `Registered ${resolved.agents.length} configured ACP agent(s).`,
      );
    }
  }

  let pending: Promise<void> = Promise.resolve();
  function queueReconcile(settingValue: string): Promise<void> {
    pending = pending
      .catch(() => undefined)
      .then(() => resolveAndReconcile(settingValue));
    return pending;
  }

  async function probeAgent(
    agent: AcpAgentDefinition,
    hostId: string,
    signal: AbortSignal,
  ): Promise<void> {
    let probe: AcpAgentProbe;
    try {
      probe = await host.call(
        "probeAgent",
        {
          command: agent.launch.command,
          args: agent.launch.args,
          env: agent.launch.env,
        },
        { hostId, signal },
      );
    } catch (error) {
      bb.log.debug(
        `Could not probe ${agent.id} on host ${hostId}: ${String(error)}`,
      );
      return;
    }
    const applied = applyAcpAgentProbe(agent, probe);
    if (applied === null) {
      return;
    }
    bb.log.info(
      `${agent.id} on host ${hostId}: ${applied.reason}; re-registering.`,
    );
    narrowed.set(probeKey(agent), applied.agent);
    reconcile(desiredAgents());
  }

  for (const agent of desiredAgents()) {
    register(acpProviderDeclaration(agent));
  }

  const initial = await settings.get();
  await queueReconcile(initial.customAgents);
  settings.onChange((next) => {
    void queueReconcile(next.customAgents).catch((error: unknown) => {
      bb.log.error(
        `Could not re-register the configured ACP agents: ${String(error)}`,
      );
    });
  });

  const probeAbort = new AbortController();
  const probedKeysByHostId = new Map<string, Set<string>>();
  bb.events.on("thread.active", async ({ thread }) => {
    const agent = desiredAgents().find(
      (candidate) => candidate.id === thread.providerId,
    );
    if (
      agent === undefined ||
      (agent.fork ?? "none") === "none" ||
      thread.environmentId === null
    ) {
      return;
    }
    let hostId: string;
    try {
      ({ hostId } = await bb.sdk.environments.get({
        environmentId: thread.environmentId,
      }));
    } catch (error) {
      bb.log.debug(
        `Could not resolve the host of thread ${thread.id} to probe ${agent.id}: ${String(error)}`,
      );
      return;
    }
    const key = probeKey(agent);
    const probedKeys = probedKeysByHostId.get(hostId) ?? new Set<string>();
    if (probeAbort.signal.aborted || probedKeys.has(key)) return;
    probedKeys.add(key);
    probedKeysByHostId.set(hostId, probedKeys);
    await probeAgent(agent, hostId, probeAbort.signal);
  });
  bb.events.on("experimental_host.deleted", ({ host: deleted }) => {
    probedKeysByHostId.delete(deleted.id);
  });

  bb.onDispose(() => {
    probeAbort.abort();
    for (const [, entry] of registered) {
      entry.dispose();
    }
    registered.clear();
  });
}
