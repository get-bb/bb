import {
  Cli,
  Environments,
  Hosts,
  Providers,
  Storage,
  Threads,
} from "@get-bb/plugin";
import {
  definePlugin,
  type ProviderDeclaration,
  type ServerContext,
} from "@get-bb/plugin/server";
import type { AcpAgentProbe } from "@get-bb/plugin/provider-bridge/acp";
import { UsageSources } from "@get-bb/plugins/provider-usage";
import { z } from "zod";
import { type AcpAgentDefinition } from "./src/agents.js";
import { resolveConfiguredAcpAgents } from "./src/configured-agents.js";
import { AcpMachine } from "./src/contract.js";
import { acpProviderDeclaration } from "./src/declaration.js";
import { applyAcpAgentProbe } from "./src/probe-capabilities.js";
import { AcpRegistry } from "./src/registry-contract.js";
import { registerAcpRegistry } from "./src/registry-service.js";
import { UsageSource } from "./src/usage-contract.js";
import { createUsageSource } from "./src/usage-source.js";
import {
  KNOWN_ACP_AGENTS,
  RESERVED_ACP_PROVIDER_IDS,
} from "./src/known-agents.js";

const CUSTOM_AGENTS_SETTING_DESCRIPTION =
  "A JSON array of ACP agents to add. Each entry needs id, displayName and command; see the guide for the optional fields.";

const PROBEABLE_ACP_AGENTS = new Map(
  KNOWN_ACP_AGENTS.filter((agent) => (agent.fork ?? "none") !== "none").map(
    (agent) => [agent.id, agent],
  ),
);

const REGISTRY_PROVIDER_IDS_OF_SHIPPED_AGENTS = ["acp-grok-build"];

const inject = [
  AcpMachine,
  Cli,
  Environments,
  Hosts,
  Providers,
  Storage,
  Threads,
] as const;
const optional = [UsageSources] as const;
const provides = [AcpRegistry, UsageSource] as const;
const settings = {
  customAgents: {
    type: "string",
    label: "Custom agents",
    description: CUSTOM_AGENTS_SETTING_DESCRIPTION,
    live: true,
    keepInvalid: true,
    multiline: true,
    schema: z.string().superRefine((value, context) => {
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
} as const;

export default definePlugin({ inject, optional, provides, settings, apply });

async function apply(
  ctx: ServerContext<
    typeof inject,
    typeof provides,
    typeof optional,
    typeof settings
  >,
): Promise<void> {
  const usage = createUsageSource(ctx);
  ctx.provide(UsageSource, usage);
  ctx.inject([UsageSources], (child) => {
    child.on("bb--provider-usage/list", usage.listResources);
    child.on("bb--provider-usage/read", usage.getResource);
  });
  ctx.provide(
    AcpRegistry,
    registerAcpRegistry({
      ctx,
      readCustomAgents: () => ctx.settings.customAgents,
      writeCustomAgents: (value) => ctx.saveSettings({ customAgents: value }),
      reservedProviderIds: new Set([
        ...KNOWN_ACP_AGENTS.map((agent) => agent.id),
        ...REGISTRY_PROVIDER_IDS_OF_SHIPPED_AGENTS,
      ]),
    }),
  );

  const registered = new Map<string, { key: string; dispose(): void }>();

  const narrowed = new Map<string, AcpAgentDefinition>();
  let configuredAgents: readonly AcpAgentDefinition[] = [];

  function desiredAgents(): AcpAgentDefinition[] {
    const configuredIds = new Set(configuredAgents.map((agent) => agent.id));
    return [
      ...KNOWN_ACP_AGENTS.filter((agent) => !configuredIds.has(agent.id)).map(
        (agent) => narrowed.get(agent.id) ?? agent,
      ),
      ...configuredAgents,
    ];
  }

  function register(declaration: ProviderDeclaration): void {
    try {
      const { dispose } = ctx.providers.register(declaration);
      registered.set(declaration.id, {
        key: JSON.stringify(declaration),
        dispose,
      });
    } catch (error) {
      ctx.log.error(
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
      ctx.log.warn(warning);
    }
    configuredAgents = resolved.agents;
    reconcile(desiredAgents());
    if (resolved.agents.length > 0) {
      ctx.log.info(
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
    shipped: AcpAgentDefinition,
    hostId: string,
  ): Promise<void> {
    const agent = narrowed.get(shipped.id) ?? shipped;
    if ((agent.fork ?? "none") === "none") return;
    let probe: AcpAgentProbe;
    try {
      probe = await ctx.providerAcpMachine.probeAgent(hostId, {
        command: agent.launch.command,
        args: agent.launch.args,
        env: agent.launch.env,
      });
    } catch (error) {
      ctx.log.debug(
        `Could not probe ${agent.id} on host ${hostId}: ${String(error)}`,
      );
      return;
    }
    const applied = applyAcpAgentProbe(agent, probe);
    if (applied === null) {
      return;
    }
    ctx.log.info(
      `${agent.id} on host ${hostId}: ${applied.reason}; re-registering.`,
    );
    narrowed.set(agent.id, applied.agent);
    reconcile(desiredAgents());
  }

  for (const agent of desiredAgents()) {
    register(acpProviderDeclaration(agent));
  }

  await queueReconcile(ctx.settings.customAgents);
  ctx.onSettingsChange(() => {
    void queueReconcile(ctx.settings.customAgents).catch((error: unknown) => {
      ctx.log.error(
        `Could not re-register the configured ACP agents: ${String(error)}`,
      );
    });
  });

  const probedAgentIdsByHostId = new Map<string, Set<string>>();
  ctx.on("threads/active", async ({ thread }) => {
    const shipped = PROBEABLE_ACP_AGENTS.get(thread.providerId);
    if (
      shipped === undefined ||
      thread.environmentId === null ||
      configuredAgents.some((agent) => agent.id === shipped.id)
    ) {
      return;
    }
    let hostId: string;
    try {
      ({ hostId } = await ctx.environments.get(thread.environmentId));
    } catch (error) {
      ctx.log.debug(
        `Could not resolve the host of thread ${thread.id} to probe ${shipped.id}: ${String(error)}`,
      );
      return;
    }
    const probedAgentIds =
      probedAgentIdsByHostId.get(hostId) ?? new Set<string>();
    if (ctx.signal.aborted || probedAgentIds.has(shipped.id)) return;
    probedAgentIds.add(shipped.id);
    probedAgentIdsByHostId.set(hostId, probedAgentIds);
    await probeAgent(shipped, hostId);
  });
  ctx.on("hosts/deleted", ({ host: deleted }) => {
    probedAgentIdsByHostId.delete(deleted.id);
  });
}
