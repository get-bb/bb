import {
  createHostDaemonLocalClient,
  DEFAULT_HOST_DAEMON_LOCAL_BIND_HOST,
  workspaceOpenTargetsResponseSchema,
  type StatusResponse,
  type WorkspaceOpenTarget,
} from "@bb/host-daemon-contract/local";

let client: ReturnType<typeof createHostDaemonLocalClient> | null = null;
let clientPort: number | null = null;

export interface HostDaemonStatusSnapshot extends StatusResponse {}

export function getHostDaemonClient(port: number) {
  if (!client || clientPort !== port) {
    client = createHostDaemonLocalClient(
      `http://${DEFAULT_HOST_DAEMON_LOCAL_BIND_HOST}:${port}`,
    );
    clientPort = port;
  }
  return client;
}

export async function fetchHostStatus(
  port: number,
): Promise<HostDaemonStatusSnapshot | null> {
  try {
    const daemon = getHostDaemonClient(port);
    const res = await daemon.status.$get();
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export async function fetchWorkspaceOpenTargets(
  port: number,
  options: { path?: string } = {},
): Promise<WorkspaceOpenTarget[]> {
  const daemon = getHostDaemonClient(port);
  const res = await daemon["workspace-open-targets"].$get({
    query: options.path === undefined ? {} : { path: options.path },
  });
  const status = Number(res.status);
  if (status === 404) {
    return [];
  }
  if (!res.ok) {
    throw new Error(`Open-in-app target discovery failed: HTTP ${status}`);
  }
  const body = await res.json();
  return workspaceOpenTargetsResponseSchema.parse(body).targets;
}
