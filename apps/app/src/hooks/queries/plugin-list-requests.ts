import {
  pluginShellSummaryResponseSchema,
  toPluginShellSummary,
  type InstalledPlugin,
  type PluginShellSummary,
} from "@bb/server-contract";
import { request } from "@bb/app-kit/api";
import { appSurfaceRequestInit } from "@bb/app-kit/app-surface";
import { asHttpError } from "@bb/app-kit/http-error";
import { createPluginsClient } from "./plugin-client";

type FetchLike = typeof fetch;

const PLUGIN_SHELL_SUMMARY_PATH = "/api/v1/plugins/shell-summary";

export async function fetchInstalledPlugins(
  fetchImpl: FetchLike,
  signal?: AbortSignal,
): Promise<InstalledPlugin[]> {
  return (await createPluginsClient(fetchImpl).list({ signal })).plugins;
}

export async function fetchPluginShellSummary(
  fetchImpl: FetchLike,
  signal?: AbortSignal,
): Promise<PluginShellSummary[]> {
  try {
    const body = await request<unknown>(
      fetchImpl.call(
        globalThis,
        PLUGIN_SHELL_SUMMARY_PATH,
        appSurfaceRequestInit({ signal }),
      ),
    );
    return pluginShellSummaryResponseSchema.parse(body).plugins;
  } catch (error) {
    if (asHttpError(error)?.status !== 404) throw error;
  }
  return (await fetchInstalledPlugins(fetchImpl, signal)).map(
    toPluginShellSummary,
  );
}
