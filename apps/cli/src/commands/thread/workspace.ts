import { BbHttpError } from "@bb/sdk";
import {
  workspaceConnectionProxyPath,
  type WorkspaceConnection,
} from "@bb/server-contract";
import { createCliBbSdk } from "../../client.js";

export const WORKSPACE_OPTION_HELP =
  "Run against a connected workspace (name or id from `bb connection list`)";

export interface ThreadWorkspaceTarget {
  url: string;
  connection: WorkspaceConnection | null;
}

function proxyUrl(serverUrl: string, connectionId: string): string {
  return new URL(
    workspaceConnectionProxyPath(connectionId),
    serverUrl,
  ).toString();
}

export async function resolveWorkspaceTarget(
  serverUrl: string,
  workspace: string | undefined,
): Promise<ThreadWorkspaceTarget> {
  if (workspace === undefined) return { url: serverUrl, connection: null };
  const connection = await createCliBbSdk(
    serverUrl,
  ).experimental_connections.get({ id: workspace });
  return { url: proxyUrl(serverUrl, connection.id), connection };
}

function isThreadNotFound(error: unknown): boolean {
  return (
    error instanceof BbHttpError &&
    error.status === 404 &&
    error.code === "thread_not_found"
  );
}

export async function withThreadWorkspace<T>(args: {
  serverUrl: string;
  threadId: string;
  workspace: string | undefined;
  run: (target: ThreadWorkspaceTarget) => Promise<T>;
}): Promise<T> {
  if (args.workspace !== undefined) {
    return args.run(
      await resolveWorkspaceTarget(args.serverUrl, args.workspace),
    );
  }
  try {
    return await args.run({ url: args.serverUrl, connection: null });
  } catch (error) {
    if (!isThreadNotFound(error)) throw error;
    const located = await createCliBbSdk(args.serverUrl)
      .experimental_connections.locateThread({ threadId: args.threadId })
      .catch(() => ({ connection: null }));
    if (located.connection === null) throw error;
    return args.run({
      url: proxyUrl(args.serverUrl, located.connection.id),
      connection: located.connection,
    });
  }
}

export function describeWorkspace(connection: WorkspaceConnection): string {
  return `Workspace: ${connection.name} (${connection.url})`;
}
