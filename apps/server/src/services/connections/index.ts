import { hostname } from "node:os";
import { getExperiments, getOrCreateServerId, type DbConnection } from "@bb/db";
import type { ServerLogger } from "../../types.js";
import {
  createIncomingConnections,
  type IncomingConnections,
} from "./incoming.js";
import { createConnectionLocalState } from "./local-state.js";
import {
  createOAuthServer,
  type ConnectionApprovedNotice,
  type OAuthServer,
} from "./oauth-server.js";
import {
  createOutgoingConnections,
  type OutgoingConnections,
} from "./outgoing.js";

export interface WorkspaceConnectionsService {
  oauth: OAuthServer;
  incoming: IncomingConnections;
  outgoing: OutgoingConnections;
  serverId(): string;
  enabled(): boolean;
  experimentsChanged(): void;
  start(): void;
  stop(): void;
}

export function createWorkspaceConnectionsService(args: {
  appVersion: string;
  authSecret: () => Promise<string>;
  dataDir: string;
  db: DbConnection;
  logger: ServerLogger;
  serverPort: number;
  routes: () => Promise<string[]>;
  notifyApproved: (notice: ConnectionApprovedNotice) => Promise<void>;
}): WorkspaceConnectionsService {
  const self = () => ({
    serverId: getOrCreateServerId(args.db),
    label: `bb on ${hostname()} (port ${args.serverPort})`,
    version: args.appVersion,
  });
  const oauth = createOAuthServer({
    db: args.db,
    secret: args.authSecret,
    serverId: () => getOrCreateServerId(args.db),
  });
  oauth.onConnectionApproved((notice) => {
    args.logger.info(
      { clientId: notice.clientId, scopes: notice.scopes },
      "Workspace connection approved",
    );
    args.notifyApproved(notice).catch((error: unknown) => {
      args.logger.warn(
        { err: error, clientId: notice.clientId },
        "Could not send the new-connection notice",
      );
    });
  });
  const incoming = createIncomingConnections({
    db: args.db,
    logger: args.logger,
    oauth,
    self,
    routes: args.routes,
  });
  const outgoing = createOutgoingConnections({
    db: args.db,
    logger: args.logger,
    localState: createConnectionLocalState(args.dataDir),
    self,
  });
  let sweepTimer: NodeJS.Timeout | null = null;
  let started = false;
  let serving = false;
  const enabled = () => getExperiments(args.db).workspaceConnections;
  const sync = (): void => {
    const want = started && enabled();
    if (want === serving) return;
    serving = want;
    if (want) {
      args.logger.info("Workspace connections are on");
      outgoing.start();
      return;
    }
    outgoing.stop();
    incoming.closeAll(
      started ? "workspace connections turned off" : "server shutting down",
    );
  };
  return {
    oauth,
    incoming,
    outgoing,
    serverId: () => getOrCreateServerId(args.db),
    enabled,
    experimentsChanged: sync,
    start() {
      started = true;
      sweepTimer = setInterval(() => oauth.sweep(), 60_000);
      sweepTimer.unref();
      sync();
    },
    stop() {
      if (sweepTimer !== null) clearInterval(sweepTimer);
      sweepTimer = null;
      started = false;
      sync();
    },
  };
}
