import { touchConnectionGrant, type DbConnection } from "@bb/db";
import type { ServerLogger } from "../../types.js";
import type {
  ConnectionGrantInfo,
  OAuthServer,
  VerifiedConnectionToken,
} from "./oauth-server.js";
import {
  CONNECTION_PROTOCOL_CLOSE_CODE,
  CONNECTION_REVOKED_CLOSE_CODE,
  PEER_UNKNOWN_METHOD,
  PeerRequestError,
  createConnectionPeer,
  httpRequestParamsSchema,
  type ConnectionPeer,
  type HttpRequestParams,
  type HttpResponseResult,
  type PeerHello,
} from "./peer.js";

const IDLE_CLOSE_MS = 75_000;

export interface ConnectionAccessGrant {
  grantId: string;
  userId: string;
  scopes: readonly string[];
}

export type ConnectionDispatcher = (
  grant: ConnectionAccessGrant,
  request: HttpRequestParams,
) => Promise<HttpResponseResult>;

export interface IncomingSocket {
  send(text: string): void;
  close(code: number, reason: string): void;
}

export interface IncomingConnectionInfo extends ConnectionGrantInfo {
  connected: boolean;
  remoteLabel: string | null;
  remoteVersion: string | null;
}

interface LiveIncoming {
  grantId: string;
  peer: ConnectionPeer;
  socket: IncomingSocket;
  hello: PeerHello | null;
  idleTimer: NodeJS.Timeout | null;
}

export interface IncomingConnections {
  accept(
    grant: VerifiedConnectionToken,
    socket: IncomingSocket,
  ): {
    onMessage(raw: string): void;
    onClose(): void;
  };
  list(): IncomingConnectionInfo[];
  setDispatcher(dispatcher: ConnectionDispatcher): void;
  closeAll(reason: string): void;
}

export function createIncomingConnections(args: {
  db: DbConnection;
  logger: ServerLogger;
  oauth: OAuthServer;
  self: () => Omit<PeerHello, "t" | "interface">;
  routes: () => Promise<string[]>;
}): IncomingConnections {
  const live = new Map<string, Set<LiveIncoming>>();
  let dispatcher: ConnectionDispatcher | null = null;

  const end = (entry: LiveIncoming, code: number, reason: string): void => {
    if (entry.idleTimer !== null) clearTimeout(entry.idleTimer);
    entry.peer.close(reason);
    entry.socket.close(code, reason);
  };

  args.oauth.onGrantRevoked((grantId) => {
    const entries = live.get(grantId);
    live.delete(grantId);
    for (const entry of entries ?? []) {
      entry.peer.notify("revoked", {
        reason: "The workspace you connected to revoked this connection.",
      });
      end(entry, CONNECTION_REVOKED_CLOSE_CODE, "connection revoked");
    }
  });

  return {
    setDispatcher(next) {
      dispatcher = next;
    },

    accept(grant, socket) {
      const access: ConnectionAccessGrant = {
        grantId: grant.id,
        userId: grant.userId,
        scopes: grant.scopes,
      };
      const entry: LiveIncoming = {
        grantId: grant.id,
        socket,
        hello: null,
        idleTimer: null,
        peer: createConnectionPeer(socket, {
          onHello(hello) {
            entry.hello = hello;
            touchConnectionGrant(args.db, {
              id: grant.id,
              lastUsedAt: Date.now(),
              remoteServerId: hello.serverId,
            });
            args.logger.info(
              { grantId: grant.id, remoteServerId: hello.serverId },
              "Workspace connection opened",
            );
          },
          async onRequest(method, params) {
            switch (method) {
              case "ping":
                return { at: Date.now() };
              case "http": {
                if (args.oauth.getGrant(grant.id) === null) {
                  throw new PeerRequestError(
                    "connection_revoked",
                    "This connection was revoked",
                  );
                }
                const parsed = httpRequestParamsSchema.safeParse(params);
                if (!parsed.success) {
                  throw new PeerRequestError(
                    "invalid_request",
                    "Malformed http request",
                  );
                }
                if (dispatcher === null) {
                  throw new PeerRequestError(
                    "not_ready",
                    "This workspace is still starting",
                  );
                }
                return dispatcher(access, parsed.data);
              }
              default:
                throw new PeerRequestError(
                  PEER_UNKNOWN_METHOD,
                  `Unknown method ${method}`,
                );
            }
          },
          onNote(method) {
            if (method === "revoked") {
              args.oauth.revokeGrant(grant.id);
            }
          },
          onProtocolError(message) {
            end(entry, CONNECTION_PROTOCOL_CLOSE_CODE, message);
          },
        }),
      };
      const armIdle = (): void => {
        if (entry.idleTimer !== null) clearTimeout(entry.idleTimer);
        entry.idleTimer = setTimeout(
          () => end(entry, 1001, "idle"),
          IDLE_CLOSE_MS,
        );
        entry.idleTimer.unref();
      };
      armIdle();
      let entries = live.get(grant.id);
      if (entries === undefined) {
        entries = new Set();
        live.set(grant.id, entries);
      }
      entries.add(entry);
      entry.peer.hello(args.self());
      args
        .routes()
        .then((urls) => entry.peer.notify("routes", { urls }))
        .catch((error: unknown) => {
          args.logger.warn(
            { err: error, grantId: grant.id },
            "Could not tell a connected workspace this bb's routes",
          );
        });
      return {
        onMessage(raw) {
          armIdle();
          entry.peer.receive(raw);
        },
        onClose() {
          if (entry.idleTimer !== null) clearTimeout(entry.idleTimer);
          entry.peer.close("socket closed");
          const current = live.get(grant.id);
          current?.delete(entry);
          if (current?.size === 0) live.delete(grant.id);
        },
      };
    },

    list() {
      return args.oauth.listGrants().map((grant) => {
        const entry = [...(live.get(grant.id) ?? [])].at(-1);
        return {
          ...grant,
          connected: entry !== undefined,
          remoteLabel: entry?.hello?.label ?? null,
          remoteVersion: entry?.hello?.version ?? null,
        };
      });
    },

    closeAll(reason) {
      for (const entries of live.values()) {
        for (const entry of entries) end(entry, 1001, reason);
      }
      live.clear();
    },
  };
}
