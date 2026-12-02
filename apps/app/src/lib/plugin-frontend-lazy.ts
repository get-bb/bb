import { requestToaster } from "@/components/ui/app-toast-runtime";
import {
  markPluginFrontendBootStarted,
  markPluginFrontendLoadingDeadlineReached,
  markPluginFrontendsSettled,
  setPluginFrontendLoadFailed,
} from "./plugin-frontend-boot-state";

type PluginFrontendModule = typeof import("./plugin-frontend");

export const PLUGIN_FRONTEND_LOADING_DEADLINE_MS = 3_000;

export function createRetryingModuleLoader<T>(
  load: () => Promise<T>,
): () => Promise<T> {
  let pending: Promise<T> | null = null;
  return () => {
    pending ??= load().catch((error: unknown) => {
      pending = null;
      throw error;
    });
    return pending;
  };
}

const loadPluginFrontend = createRetryingModuleLoader<PluginFrontendModule>(
  () => import("./plugin-frontend"),
);

export function preloadPluginFrontend(): void {
  void loadPluginFrontend().catch(() => {});
}

let bootRequested = false;
let reconcileRequestedBeforeBoot = false;

export async function bootPluginFrontends(): Promise<void> {
  if (!bootRequested) {
    setTimeout(
      markPluginFrontendLoadingDeadlineReached,
      PLUGIN_FRONTEND_LOADING_DEADLINE_MS,
    );
  }
  bootRequested = true;
  markPluginFrontendBootStarted();
  requestToaster();
  try {
    const pluginFrontend = await loadPluginFrontend();
    await pluginFrontend.bootPluginFrontends();
    if (reconcileRequestedBeforeBoot) {
      reconcileRequestedBeforeBoot = false;
      pluginFrontend.schedulePluginFrontendReconcile();
    }
  } catch (error) {
    setPluginFrontendLoadFailed(true);
    console.warn(
      `plugin runtime load failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    markPluginFrontendsSettled();
  }
}

export function schedulePluginFrontendReconcile(): void {
  if (!bootRequested) {
    reconcileRequestedBeforeBoot = true;
    return;
  }
  void (async () => {
    try {
      const pluginFrontend = await loadPluginFrontend();
      await pluginFrontend.bootPluginFrontends();
      pluginFrontend.schedulePluginFrontendReconcile();
    } catch {}
  })();
}
