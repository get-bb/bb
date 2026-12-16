import {
  pluginUpdateJobResponseSchema,
  pluginUpdateJobListResponseSchema,
  type PluginUpdateJob,
} from "@bb/server-contract";
export type { PluginServiceInfo, PluginUpdateJob } from "@bb/server-contract";
import { jsonValueSchema, type JsonValue } from "@bb/domain";
import {
  installedPluginSchema,
  pluginRpcDiscoveryQuerySchema,
  pluginRpcDiscoveryResponseSchema,
  type PluginRpcDiscoveryQuery,
  type PublishedPluginRpcMethod,
  pluginCatalogInstallPlanResponseSchema,
  pluginCatalogInstallRequestSchema,
  pluginCatalogSearchResponseSchema,
  pluginCatalogStatusResponseSchema,
  pluginMarketplaceAddRequestSchema,
  pluginMarketplaceListResponseSchema,
  pluginMarketplaceMutationResponseSchema,
  pluginMarketplaceNameSchema,
  pluginMarketplaceRefreshRequestSchema,
  pluginMarketplaceRefreshResponseSchema,
  pluginMarketplaceRemoveResponseSchema,
  pluginMarketplaceSetEnabledRequestSchema,
  pluginApplyUpdateRequestSchema,
  pluginApplyUpdateResultSchema,
  pluginInstallJobListResponseSchema,
  pluginInstallJobResponseSchema,
  pluginInstallJobStartResponseSchema,
  pluginCachePruneRequestSchema,
  pluginCachePruneResponseSchema,
  pluginInstallRequestSchema,
  pluginRemoveResponseSchema,
  pluginSafeModeRequestSchema,
  pluginSafeModeResponseSchema,
  pluginSafeModeUpdateResponseSchema,
  pluginSettingsResponseSchema,
  pluginSettingsUpdateRequestSchema,
  pluginServiceCallRequestSchema,
  pluginServicesResponseSchema,
  pluginServiceUseRequestSchema,
  type PluginServiceInfo,
  pluginSourceDetailSchema,
  pluginTokenRequestSchema,
  pluginTokenResponseSchema,
  pluginUpdateCheckRequestSchema,
  pluginUpdateCheckResponseSchema,
  type InstalledPlugin,
  type PluginCatalogInstallPlan as PluginCatalogInstallPlanContract,
  type PluginCatalogResolvedSource,
  type PluginCatalogSearchResponse as PluginCatalogSearchResponseContract,
  type PluginCatalogSearchResult as PluginCatalogSearchContract,
  type PluginMarketplace as PluginMarketplaceContract,
  type PluginMarketplaceRefreshResult as PluginMarketplaceRefreshContract,
  type PluginCatalogStatus as PluginCatalogStatusContract,
  type PluginInstallJob as PluginInstallJobContract,
  type PluginApplyUpdateResult as PluginApplyUpdateContract,
  type PluginCachePruneResponse,
  type PluginListResponse,
  type PluginReloadResponse,
  type PluginRemoveResponse,
  type PluginSafeModeResponse,
  type PluginSafeModeUpdateResponse,
  type PluginSettingsResponse,
  type PluginSourceDetail,
  type PluginSourceSelection,
  type PluginTokenResponse,
  type PluginUpdateCheckEntry,
} from "@bb/server-contract";
import { z } from "zod";
import { waitForJob } from "../job-wait.js";
import type { CreateSdkAreaArgs } from "./common.js";

/**
 * A server older than `providerIds` (bb-app < 0.39) or `icons` answers with
 * the installed-plugin shape minus those fields. The contract keeps them
 * required — the server fills them once at its boundary — so the tolerance
 * lives here, on the response side only: the SDK never sends this shape, and a
 * default on the contract would leak into request bodies.
 */
const installedPluginResponseSchema = installedPluginSchema.extend({
  screenshots: installedPluginSchema.shape.screenshots.default([]),
  collections: installedPluginSchema.shape.collections.default([]),
  providerIds: z.array(z.string()).default([]),
  icons: z.record(z.string(), z.string()).default({}),
});
const pluginListResponseSchema = z.object({
  plugins: z.array(installedPluginResponseSchema),
});
const pluginInstallResponseSchema = z.object({
  ok: z.literal(true),
  plugin: installedPluginResponseSchema,
});
const pluginInstallStartResponseSchema = z.union([
  pluginInstallJobStartResponseSchema,
  pluginInstallResponseSchema,
]);
const INSTALL_JOB_POLL_INTERVAL_MS = 500;
const pluginReloadResponseSchema = z.object({
  ok: z.literal(true),
  plugins: z.array(installedPluginResponseSchema),
});
const pluginCatalogSearchResponseCompatibilitySchema =
  pluginCatalogSearchResponseSchema.extend({
    collections: pluginCatalogSearchResponseSchema.shape.collections.default(
      [],
    ),
  });

export const pluginMutationResponseSchema = z.object({
  ok: z.boolean(),
  error: z.string().optional(),
  plugin: installedPluginResponseSchema.optional(),
  plugins: z.array(installedPluginResponseSchema).optional(),
});
export type PluginMutationResponse = z.infer<
  typeof pluginMutationResponseSchema
>;

export interface PluginIdArgs {
  pluginId: string;
}

export interface PluginApplyUpdateArgs extends PluginIdArgs {
  range?: string;
  expectedVersion?: string;
}

export interface PluginInstallArgs {
  source: string;
  subdirectory?: string;
  plugin?: string;
}

export interface PluginCatalogInstallArgs {
  entryId: string;
  marketplace?: string;
  confirmedSource?: PluginCatalogResolvedSource;
}

export interface PluginInstallJobArgs {
  jobId: string;
}

export interface PluginInstallJobListArgs {
  signal?: AbortSignal;
}

export interface PluginCatalogInstallPlanArgs {
  entryId: string;
  marketplace?: string;
  signal?: AbortSignal;
}

export interface PluginMarketplaceAddArgs {
  source: string;
  subdirectory?: string;
}

export interface PluginMarketplaceListArgs {
  signal?: AbortSignal;
}

export interface PluginMarketplaceRefreshArgs {
  name?: string;
  signal?: AbortSignal;
}

export interface PluginMarketplaceRemoveArgs {
  name: string;
}

export interface PluginMarketplaceSetEnabledArgs {
  name: string;
  enabled: boolean;
}

export interface PluginReloadArgs {
  pluginId?: string;
}

export interface PluginSettingsUpdateArgs extends PluginIdArgs {
  values: Record<string, JsonValue>;
}

export interface PluginTokenArgs extends PluginIdArgs {
  rotate?: boolean;
}

export interface PluginCheckUpdatesArgs {
  pluginId?: string;
  signal?: AbortSignal;
}

export interface PluginRpcArgs<TOutput> extends PluginIdArgs {
  signal?: AbortSignal;
  input?: JsonValue;
  method: string;
  outputSchema: { parse(value: unknown): TOutput };
}

export interface PluginCatalogSearchArgs {
  query: string;
  signal?: AbortSignal;
}

export interface PluginCatalogStatusArgs {
  signal?: AbortSignal;
}

export interface PluginGetSettingsArgs extends PluginIdArgs {
  signal?: AbortSignal;
}

export interface PluginGetSourceArgs extends PluginIdArgs {
  signal?: AbortSignal;
}

export interface PluginListArgs {
  signal?: AbortSignal;
}

export interface PluginListUpdateResultsArgs {
  signal?: AbortSignal;
}

export interface PluginGetSafeModeArgs {
  signal?: AbortSignal;
}

export interface PluginRpcDiscoveryArgs extends PluginRpcDiscoveryQuery {
  signal?: AbortSignal;
}

export interface PluginSetSafeModeArgs {
  enabled: boolean;
}

export interface PluginListServicesArgs {
  signal?: AbortSignal;
}

export interface PluginChooseServiceArgs {
  service: string;
  pluginId: string | null;
}

export interface PluginCallServiceArgs<TOutput> {
  service: string;
  member: string;
  id?: JsonValue;
  input?: JsonValue;
  hostId?: string;
  outputSchema: z.ZodType<TOutput>;
  signal?: AbortSignal;
}

export interface PluginPruneCacheArgs {
  dryRun?: boolean;
  signal?: AbortSignal;
}

export type PluginDisableResult = InstalledPlugin;
export type PluginEnableResult = InstalledPlugin;
export type PluginGetSettingsResult = PluginSettingsResponse;
export type PluginInstallResult = InstalledPlugin;
export type PluginInstallJob = PluginInstallJobContract;
export type PluginListResult = PluginListResponse;
export type PluginReloadResult = PluginReloadResponse;
export type PluginRemoveResult = PluginRemoveResponse;
export type PluginSafeModeResult = PluginSafeModeResponse;
export type PluginSetSafeModeResult = PluginSafeModeUpdateResponse;
export type PluginPruneCacheResult = PluginCachePruneResponse;
export type PluginTokenResult = PluginTokenResponse;
export type PluginUpdateSettingsResult = PluginSettingsResponse;
export type PluginGetSourceResult = PluginSourceDetail;
export type PluginCheckUpdatesResult = PluginUpdateCheckEntry[];
export type PluginApplyUpdateResult = PluginApplyUpdateContract;

export type PluginCatalogStatusResult = PluginCatalogStatusContract;
export type PluginCatalogSearchEntry = PluginCatalogSearchContract;
export type PluginCatalogSearchResult = PluginCatalogSearchResponseContract;
export type PluginCatalogInstallPlanResult = PluginCatalogInstallPlanContract;
export type PluginMarketplaceListResult = PluginMarketplaceContract[];
export type PluginMarketplaceAddResult = PluginMarketplaceContract;
export type PluginMarketplaceRefreshResult = PluginMarketplaceRefreshContract[];
export type PluginMarketplaceSetEnabledResult = PluginMarketplaceContract;

export interface PluginMarketplaceRemoveResult {
  convertedPluginIds: string[];
}

export interface PluginCatalogArea {
  install(args: PluginCatalogInstallArgs): Promise<PluginInstallResult>;
  startInstall(args: PluginCatalogInstallArgs): Promise<PluginInstallJob>;
  installPlan(
    args: PluginCatalogInstallPlanArgs,
  ): Promise<PluginCatalogInstallPlanResult>;
  search(args: PluginCatalogSearchArgs): Promise<PluginCatalogSearchResult>;
  status(args?: PluginCatalogStatusArgs): Promise<PluginCatalogStatusResult>;
}

export interface PluginMarketplacesArea {
  add(args: PluginMarketplaceAddArgs): Promise<PluginMarketplaceAddResult>;
  list(args?: PluginMarketplaceListArgs): Promise<PluginMarketplaceListResult>;
  refresh(
    args?: PluginMarketplaceRefreshArgs,
  ): Promise<PluginMarketplaceRefreshResult>;
  remove(
    args: PluginMarketplaceRemoveArgs,
  ): Promise<PluginMarketplaceRemoveResult>;
  setEnabled(
    args: PluginMarketplaceSetEnabledArgs,
  ): Promise<PluginMarketplaceSetEnabledResult>;
}

export interface PluginInstallJobsArea {
  cancel(args: PluginInstallJobArgs): Promise<PluginInstallJob>;
  get(args: PluginInstallJobArgs): Promise<PluginInstallJob>;
  list(args?: PluginInstallJobListArgs): Promise<PluginInstallJob[]>;
}

export interface PluginUpdateJobsArea {
  get(args: { jobId: string }): Promise<PluginUpdateJob>;
  list(args?: { signal?: AbortSignal }): Promise<PluginUpdateJob[]>;
}

export interface PluginsArea {
  experimental_discoverRpc(
    args?: PluginRpcDiscoveryArgs,
  ): Promise<PublishedPluginRpcMethod[]>;
  experimental_getSafeMode(
    args?: PluginGetSafeModeArgs,
  ): Promise<PluginSafeModeResult>;
  experimental_setSafeMode(
    args: PluginSetSafeModeArgs,
  ): Promise<PluginSetSafeModeResult>;
  experimental_pruneCache(
    args?: PluginPruneCacheArgs,
  ): Promise<PluginPruneCacheResult>;
  applyUpdate(args: PluginApplyUpdateArgs): Promise<PluginApplyUpdateResult>;
  experimental_startUpdate(
    args: PluginApplyUpdateArgs,
  ): Promise<PluginUpdateJob>;
  experimental_updateJobs: PluginUpdateJobsArea;
  callRpc<TOutput>(args: PluginRpcArgs<TOutput>): Promise<TOutput>;
  callService<TOutput>(args: PluginCallServiceArgs<TOutput>): Promise<TOutput>;
  listServices(args?: PluginListServicesArgs): Promise<PluginServiceInfo[]>;
  chooseService(args: PluginChooseServiceArgs): Promise<PluginServiceInfo[]>;
  checkUpdates(
    args?: PluginCheckUpdatesArgs,
  ): Promise<PluginCheckUpdatesResult>;
  catalog: PluginCatalogArea;
  marketplaces: PluginMarketplacesArea;
  disable(args: PluginIdArgs): Promise<PluginDisableResult>;
  enable(args: PluginIdArgs): Promise<PluginEnableResult>;
  getSettings(args: PluginGetSettingsArgs): Promise<PluginGetSettingsResult>;
  getSource(args: PluginGetSourceArgs): Promise<PluginGetSourceResult>;
  install(args: PluginInstallArgs): Promise<PluginInstallResult>;
  startInstall(args: PluginInstallArgs): Promise<PluginInstallJob>;
  installJobs: PluginInstallJobsArea;
  list(args?: PluginListArgs): Promise<PluginListResult>;
  listUpdateResults(
    args?: PluginListUpdateResultsArgs,
  ): Promise<PluginCheckUpdatesResult>;
  reload(args?: PluginReloadArgs): Promise<PluginReloadResult>;
  remove(args: PluginIdArgs): Promise<PluginRemoveResult>;
  token(args: PluginTokenArgs): Promise<PluginTokenResult>;
  updateSettings(
    args: PluginSettingsUpdateArgs,
  ): Promise<PluginUpdateSettingsResult>;
}

function pluginSourceSelection(
  args: PluginInstallArgs,
): PluginSourceSelection | undefined {
  if (args.subdirectory !== undefined) {
    return { kind: "subdirectory", path: args.subdirectory };
  }
  if (args.plugin !== undefined) return { kind: "entry", name: args.plugin };
  return undefined;
}

function pluginPath(pluginId: string, suffix = ""): string {
  const id = z.string().min(1).parse(pluginId);
  return `/api/v1/plugins/${encodeURIComponent(id)}${suffix}`;
}

export function createPluginsArea(args: CreateSdkAreaArgs): PluginsArea {
  const { transport } = args;

  async function requestParsed<TOutput>(
    path: string,
    schema: z.ZodType<TOutput>,
    init?: RequestInit,
  ): Promise<TOutput> {
    const url = transport.baseUrl
      ? `${transport.baseUrl.replace(/\/$/u, "")}${path}`
      : path;
    const response = await transport.resolve(transport.fetch(url, init));
    const json: unknown = await response.json();
    return schema.parse(json);
  }

  function jsonInit(
    method: "PATCH" | "POST" | "PUT",
    body: unknown,
  ): RequestInit {
    return {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    };
  }

  function installJobPath(jobId: string, suffix = ""): string {
    const id = z.string().min(1).parse(jobId);
    return `/api/v1/plugins/install-jobs/${encodeURIComponent(id)}${suffix}`;
  }

  const updateJobs: PluginUpdateJobsArea = {
    async get(input) {
      const jobId = z.string().min(1).parse(input.jobId);
      const response = await requestParsed(
        `/api/v1/plugins/update-jobs/${encodeURIComponent(jobId)}`,
        pluginUpdateJobResponseSchema,
      );
      return response.job;
    },
    async list(input = {}) {
      const response = await requestParsed(
        "/api/v1/plugins/update-jobs",
        pluginUpdateJobListResponseSchema,
        { signal: input.signal },
      );
      return response.jobs;
    },
  };

  function requestUpdate({ pluginId, ...body }: PluginApplyUpdateArgs) {
    return requestParsed(
      pluginPath(pluginId, "/update"),
      z.union([pluginUpdateJobResponseSchema, pluginApplyUpdateResultSchema]),
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          prefer: "respond-async",
        },
        body: JSON.stringify(pluginApplyUpdateRequestSchema.parse(body)),
      },
    );
  }

  const installJobs: PluginInstallJobsArea = {
    async cancel(input) {
      const response = await requestParsed(
        installJobPath(input.jobId, "/cancel"),
        pluginInstallJobResponseSchema,
        jsonInit("POST", {}),
      );
      return response.job;
    },
    async get(input) {
      const response = await requestParsed(
        installJobPath(input.jobId),
        pluginInstallJobResponseSchema,
      );
      return response.job;
    },
    async list(input = {}) {
      const response = await requestParsed(
        "/api/v1/plugins/install-jobs",
        pluginInstallJobListResponseSchema,
        { signal: input.signal },
      );
      return response.jobs;
    },
  };

  function requestInstall(path: string, body: unknown) {
    return requestParsed(path, pluginInstallStartResponseSchema, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        prefer: "respond-async",
      },
      body: JSON.stringify(body),
    });
  }

  async function startInstall(
    path: string,
    body: unknown,
  ): Promise<PluginInstallJob> {
    const response = await requestInstall(path, body);
    if ("job" in response) return response.job;
    throw new Error(
      `installed "${response.plugin.id}" without an install job; this BB server predates background installs`,
    );
  }

  async function installAndWait(
    path: string,
    body: unknown,
  ): Promise<InstalledPlugin> {
    const response = await requestInstall(path, body);
    if ("plugin" in response) return response.plugin;
    const { id } = response.job;
    const job = await waitForJob({
      job: response.job,
      isActive: (current) =>
        current.state === "queued" ||
        current.state === "running" ||
        current.state === "cancelling",
      read: () => installJobs.get({ jobId: id }),
      intervalMs: INSTALL_JOB_POLL_INTERVAL_MS,
    });
    if (job.state === "succeeded") return job.plugin;
    throw new Error(job.state === "failed" ? job.error : "install cancelled");
  }

  function sourceInstallBody(input: PluginInstallArgs) {
    if (input.subdirectory !== undefined && input.plugin !== undefined) {
      throw new Error(
        "plugin install accepts subdirectory or plugin, not both",
      );
    }
    const selection = pluginSourceSelection(input);
    const body =
      selection === undefined
        ? { source: input.source }
        : { source: input.source, selection };
    pluginInstallRequestSchema.parse(body);
    return body;
  }

  const catalog: PluginCatalogArea = {
    async install(input) {
      return installAndWait(
        "/api/v1/plugin-catalog/install",
        pluginCatalogInstallRequestSchema.parse(input),
      );
    },
    async startInstall(input) {
      return startInstall(
        "/api/v1/plugin-catalog/install",
        pluginCatalogInstallRequestSchema.parse(input),
      );
    },
    async installPlan(input) {
      const body = pluginCatalogInstallRequestSchema.parse(
        input.marketplace === undefined
          ? { entryId: input.entryId }
          : { entryId: input.entryId, marketplace: input.marketplace },
      );
      const query = new URLSearchParams({ entryId: body.entryId });
      if (body.marketplace !== undefined) {
        query.set("marketplace", body.marketplace);
      }
      const response = await requestParsed(
        `/api/v1/plugin-catalog/install-plan?${query.toString()}`,
        pluginCatalogInstallPlanResponseSchema,
        { signal: input.signal },
      );
      return response.plan;
    },
    async search(input) {
      const query = z.string().parse(input.query);
      const response = await requestParsed(
        `/api/v1/plugin-catalog/search?q=${encodeURIComponent(query)}`,
        pluginCatalogSearchResponseCompatibilitySchema,
        { signal: input.signal },
      );
      return response;
    },
    async status(input = {}) {
      const response = await requestParsed(
        "/api/v1/plugin-catalog",
        pluginCatalogStatusResponseSchema,
        { signal: input.signal },
      );
      return response.catalog;
    },
  };

  const marketplaces: PluginMarketplacesArea = {
    async add(input) {
      const body = pluginMarketplaceAddRequestSchema.parse(input);
      const response = await requestParsed(
        "/api/v1/marketplaces",
        pluginMarketplaceMutationResponseSchema,
        jsonInit("POST", body),
      );
      return response.marketplace;
    },
    async list(input = {}) {
      const response = await requestParsed(
        "/api/v1/marketplaces",
        pluginMarketplaceListResponseSchema,
        { signal: input.signal },
      );
      return response.marketplaces;
    },
    async refresh(input = {}) {
      const body = pluginMarketplaceRefreshRequestSchema.parse(
        input.name === undefined ? {} : { name: input.name },
      );
      const response = await requestParsed(
        "/api/v1/marketplaces/refresh",
        pluginMarketplaceRefreshResponseSchema,
        { ...jsonInit("POST", body), signal: input.signal },
      );
      return response.results;
    },
    async remove(input) {
      const name = pluginMarketplaceNameSchema.parse(input.name);
      const response = await requestParsed(
        `/api/v1/marketplaces/${encodeURIComponent(name)}`,
        pluginMarketplaceRemoveResponseSchema,
        { method: "DELETE" },
      );
      return { convertedPluginIds: response.convertedPluginIds };
    },
    async setEnabled(input) {
      const name = pluginMarketplaceNameSchema.parse(input.name);
      const body = pluginMarketplaceSetEnabledRequestSchema.parse({
        enabled: input.enabled,
      });
      const response = await requestParsed(
        `/api/v1/marketplaces/${encodeURIComponent(name)}`,
        pluginMarketplaceMutationResponseSchema,
        jsonInit("PATCH", body),
      );
      return response.marketplace;
    },
  };

  return {
    async applyUpdate(input) {
      const response = await requestUpdate(input);
      if (!("job" in response)) return response;
      const { id } = response.job;
      const job = await waitForJob({
        job: response.job,
        isActive: (current) =>
          current.state === "queued" || current.state === "running",
        read: () => updateJobs.get({ jobId: id }),
        intervalMs: INSTALL_JOB_POLL_INTERVAL_MS,
      });
      if (job.state === "completed") return job.result;
      throw new Error(
        job.state === "failed" ? job.error : "update did not complete",
      );
    },
    async experimental_startUpdate(input) {
      const response = await requestUpdate(input);
      if ("job" in response) return response.job;
      throw new Error(
        "Update completed without a job; this BB server predates background updates",
      );
    },
    experimental_updateJobs: updateJobs,
    async experimental_discoverRpc(input = {}) {
      const query = pluginRpcDiscoveryQuerySchema.parse(input);
      const params = new URLSearchParams();
      if (query.pluginId !== undefined) params.set("pluginId", query.pluginId);
      if (query.method !== undefined) params.set("method", query.method);
      return requestParsed(
        `/api/v1/plugins/rpc?${params}`,
        pluginRpcDiscoveryResponseSchema,
        { signal: input.signal },
      );
    },
    async callRpc(input) {
      const envelope = await requestParsed(
        pluginPath(input.pluginId, `/rpc/${encodeURIComponent(input.method)}`),
        z.object({ ok: z.literal(true), result: jsonValueSchema }),
        { ...jsonInit("POST", input.input ?? null), signal: input.signal },
      );
      return input.outputSchema.parse(envelope.result);
    },
    async callService({ outputSchema, signal, ...call }) {
      const envelope = await requestParsed(
        "/api/v1/plugins/services/call",
        z.object({ ok: z.literal(true), result: jsonValueSchema }),
        {
          ...jsonInit("POST", pluginServiceCallRequestSchema.parse(call)),
          signal,
        },
      );
      return outputSchema.parse(envelope.result);
    },
    async listServices(input = {}) {
      const { services } = await requestParsed(
        "/api/v1/plugins/services",
        pluginServicesResponseSchema,
        { signal: input.signal },
      );
      return services;
    },
    async chooseService(input) {
      const { services } = await requestParsed(
        "/api/v1/plugins/services",
        pluginServicesResponseSchema,
        jsonInit("PUT", pluginServiceUseRequestSchema.parse(input)),
      );
      return services;
    },
    async checkUpdates(input = {}) {
      const body = pluginUpdateCheckRequestSchema.parse(
        input.pluginId === undefined ? {} : { id: input.pluginId },
      );
      const response = await requestParsed(
        "/api/v1/plugins/updates/check",
        pluginUpdateCheckResponseSchema,
        { ...jsonInit("POST", body), signal: input.signal },
      );
      return response.results;
    },
    async experimental_getSafeMode(input = {}) {
      return requestParsed(
        "/api/v1/plugins/safe-mode",
        pluginSafeModeResponseSchema,
        { signal: input.signal },
      );
    },
    async experimental_setSafeMode(input) {
      const body = pluginSafeModeRequestSchema.parse({
        enabled: input.enabled,
      });
      return requestParsed(
        "/api/v1/plugins/safe-mode",
        pluginSafeModeUpdateResponseSchema,
        jsonInit("PUT", body),
      );
    },
    async experimental_pruneCache(input = {}) {
      const body = pluginCachePruneRequestSchema.parse({
        dryRun: input.dryRun ?? false,
      });
      return requestParsed(
        "/api/v1/plugins/cache/prune",
        pluginCachePruneResponseSchema,
        { ...jsonInit("POST", body), signal: input.signal },
      );
    },
    catalog,
    marketplaces,
    async disable(input) {
      const response = await requestParsed(
        pluginPath(input.pluginId, "/disable"),
        pluginInstallResponseSchema,
        jsonInit("POST", {}),
      );
      return response.plugin;
    },
    async enable(input) {
      const response = await requestParsed(
        pluginPath(input.pluginId, "/enable"),
        pluginInstallResponseSchema,
        jsonInit("POST", {}),
      );
      return response.plugin;
    },
    async getSettings(input) {
      return requestParsed(
        pluginPath(input.pluginId, "/settings"),
        pluginSettingsResponseSchema,
        { signal: input.signal },
      );
    },
    async getSource(input) {
      return requestParsed(
        pluginPath(input.pluginId, "/source"),
        pluginSourceDetailSchema,
        { signal: input.signal },
      );
    },
    async install(input) {
      return installAndWait(
        "/api/v1/plugins/install",
        sourceInstallBody(input),
      );
    },
    startInstall(input) {
      return startInstall("/api/v1/plugins/install", sourceInstallBody(input));
    },
    installJobs,
    async list(input = {}) {
      return requestParsed("/api/v1/plugins", pluginListResponseSchema, {
        signal: input.signal,
      });
    },
    async listUpdateResults(input = {}) {
      const response = await requestParsed(
        "/api/v1/plugins/updates",
        pluginUpdateCheckResponseSchema,
        { signal: input.signal },
      );
      return response.results;
    },
    async reload(input = {}) {
      const query = input.pluginId
        ? `?id=${encodeURIComponent(z.string().min(1).parse(input.pluginId))}`
        : "";
      return requestParsed(
        `/api/v1/plugins/reload${query}`,
        pluginReloadResponseSchema,
        jsonInit("POST", {}),
      );
    },
    async remove(input) {
      return requestParsed(
        pluginPath(input.pluginId),
        pluginRemoveResponseSchema,
        { method: "DELETE" },
      );
    },
    async token(input) {
      const body = pluginTokenRequestSchema.parse({
        rotate: input.rotate ?? false,
      });
      return requestParsed(
        pluginPath(input.pluginId, "/token"),
        pluginTokenResponseSchema,
        jsonInit("POST", body),
      );
    },
    async updateSettings(input) {
      const body = pluginSettingsUpdateRequestSchema.parse({
        values: input.values,
      });
      return requestParsed(
        pluginPath(input.pluginId, "/settings"),
        pluginSettingsResponseSchema,
        jsonInit("PUT", body),
      );
    },
  };
}
