import type { AgentRuntimePluginRouteProxy } from "@bb/agent-runtime";
import {
  createPluginRouteAllowlist,
  hostKeySignedTarget,
  signedMachineProxyTarget,
  startMachineAuthProxy,
  type MachineAuthProxy,
  type MachineAuthProxyTarget,
} from "./machine-auth-proxy.js";

export interface MachineProxyRoutes {
  active(): MachineAuthProxyTarget;
  candidates(): readonly MachineAuthProxyTarget[];
}

export interface MachineProxies {
  serverUrl: string | null;
  pluginRouteProxy: AgentRuntimePluginRouteProxy | null;
  close(): Promise<void>;
}

export async function startMachineProxies(args: {
  hostKey: string;
  routes: MachineProxyRoutes;
  serverHeaders: Record<string, string> | undefined;
  sharesServerDataDir: boolean;
}): Promise<MachineProxies> {
  const started: MachineAuthProxy[] = [];
  const close = async (): Promise<void> => {
    await Promise.all(started.splice(0).map((proxy) => proxy.close()));
  };
  const target = () =>
    signedMachineProxyTarget({
      hostKey: args.hostKey,
      target: args.routes.active(),
      sharesServerDataDir: args.sharesServerDataDir,
    });
  try {
    const full =
      args.serverHeaders !== undefined ||
      args.routes.candidates().length > 1 ||
      Object.keys(target().headers).length > 0
        ? await startMachineAuthProxy({ target })
        : null;
    if (full !== null) started.push(full);
    let pluginRouteProxy: AgentRuntimePluginRouteProxy | null = null;
    if (args.sharesServerDataDir) {
      const allowlist = createPluginRouteAllowlist();
      const scoped = await startMachineAuthProxy({
        target: () => hostKeySignedTarget(args.hostKey, args.routes.active()),
        allowPath: allowlist.allows,
      });
      started.push(scoped);
      pluginRouteProxy = { url: scoped.serverUrl, admit: allowlist.admit };
    }
    return { serverUrl: full?.serverUrl ?? null, pluginRouteProxy, close };
  } catch (error) {
    await close().catch(() => undefined);
    throw error;
  }
}
