import type { Client } from "@get-bb/plugin";
import type { AgentSkills as Contract } from "@get-bb/plugin/experimental";
import type { GraphProvider } from "@get-bb/plugin-sdk/internal/graph-runtime";
import type { SkillScope } from "@bb/server-contract";
import type { ServerLogger } from "../../types.js";
import { DEFAULT_PLUGIN_HOOK_TIMEOUT_MS } from "../plugins/plugin-hook-registry.js";
import { raceTimeout } from "../plugins/plugin-time-box.js";
import type { ResolvedSkillCatalogEntry } from "./injected-skills.js";

type Api = Client<typeof Contract>;

export interface SkillAudience {
  threadId: string | null;
  projectId: string | null;
  providerId: string | null;
}

export interface AgentSkills {
  connect(provider: GraphProvider | undefined): void;
  pluginsStarted(): void;
  choose(
    candidates: readonly ResolvedSkillCatalogEntry[],
    audience: SkillAudience,
  ): Promise<ResolvedSkillCatalogEntry[]>;
}

function scopeOf({
  provenance,
  runtimeSource,
}: ResolvedSkillCatalogEntry): SkillScope {
  if (provenance.kind === "plugin") return "plugin";
  if (runtimeSource.kind === "host-path") return runtimeSource.sourceType;
  return provenance.kind === "project" ? "bb-project" : "bb-user";
}

export function createAgentSkills(logger: ServerLogger): AgentSkills {
  let api: Api | undefined;
  let connection = new AbortController();
  let settle = () => {};
  const started = new Promise<void>((resolve) => {
    settle = resolve;
  });

  return {
    connect(provider) {
      connection.abort();
      connection = new AbortController();
      const { signal } = connection;
      api =
        provider &&
        (provider.client({
          plugin: "bb",
          signal,
          order: "",
          live: () => !signal.aborted,
          invoke: async (_label, run) => run(),
        }) as Api);
      if (provider) settle();
    },
    pluginsStarted: () => settle(),
    async choose(candidates, audience) {
      await started;
      if (api === undefined) return [];
      let ids: readonly string[];
      try {
        ids = await raceTimeout(
          api.choose({
            ...audience,
            candidates: candidates.map((entry, index) => ({
              id: String(index),
              name: entry.runtimeSource.name,
              description: entry.runtimeSource.description,
              scope: scopeOf(entry),
              pluginId:
                entry.provenance.kind === "plugin"
                  ? entry.provenance.pluginId
                  : null,
            })),
          }),
          DEFAULT_PLUGIN_HOOK_TIMEOUT_MS,
          "The plugin took too long to answer",
        );
      } catch (error) {
        logger.error(
          { err: error, ...audience },
          "Choosing an agent's skills failed; it gets none",
        );
        return [];
      }
      const chosen = new Map<string, ResolvedSkillCatalogEntry>();
      for (const id of ids) {
        const entry = candidates[Number(id)];
        if (entry && !chosen.has(entry.runtimeSource.name))
          chosen.set(entry.runtimeSource.name, entry);
      }
      return [...chosen]
        .sort(([left], [right]) => (left < right ? -1 : 1))
        .map(([, entry]) => entry);
    },
  };
}
