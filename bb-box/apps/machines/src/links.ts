/**
 * The daemon's side of Machines, on its open routes (`BB_OPEN_URL`), and one link per computer:
 *
 * - `POST /api/computers/enroll`: a daemon spends a one-time token for a bearer token of its own,
 *   and becomes the machine the token was made for. Every computer comes this way, the server's
 *   own included.
 * - `GET /api/computers/connect` with `Authorization: Bearer <token>`: the WebSocket the daemon
 *   keeps open; asked as plain HTTP, whether this link holds its connection (its liveness check).
 * - `GET /api/daemon-version` and `GET /daemon.js`: the daemon this Machines serves.
 *
 * Each computer's link is the daemon protocol's host side, `LinkCore` (carried as it is): it
 * sends frames on the computer's one socket, matches answers, and asks a job again over the next
 * connection when one drops. A newer connection replaces an older one.
 */
import {
  type HelloFrame,
  parseFrame,
  PING_FRAME,
  PONG_FRAME,
  REVOKED_CLOSE_CODE,
  SUPERSEDED_CLOSE_CODE,
} from "@do-code/protocol";
import { LinkCore } from "@do-code/computers/link";
import type { OpenHandlers } from "@bb-box/app-kit";
import { Context, Effect, Layer } from "effect";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { WebSocket } from "ws";
import { Settings } from "./settings.ts";
import { randomToken, sha256, Store, type StoreShape } from "./store.ts";

/** An enroll token is good for this long. */
export const ENROLL_TTL_MS = 60 * 60_000;
const ENROLL_PREFIX = "bbm_enroll_";
const TOKEN_PREFIX = "bbm_";

export interface LinksShape {
  /** The link to a computer, made when first needed. */
  readonly core: (machineId: string) => LinkCore;
  readonly online: (machineId: string) => boolean;
  /** A new one-time token for the machine; the one before it is no longer good. */
  readonly enrollToken: (machineId: string) => string;
  /** Close its daemon's connection for good, telling it why. */
  readonly revoke: (machineId: string) => void;
  /** Handlers for the open routes `/api` and `/daemon.js`. */
  readonly open: Record<string, OpenHandlers>;
}

type Link = { readonly core: LinkCore; socket: WebSocket | undefined };

const json = (response: ServerResponse, status: number, value: unknown) => {
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(JSON.stringify(value));
};

const bodyOf = (request: IncomingMessage, limit = 64 * 1024) =>
  new Promise<unknown>((resolve) => {
    let size = 0;
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= limit) chunks.push(chunk);
    });
    request.on("end", () => {
      try {
        resolve(size > limit ? undefined : JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        resolve(undefined);
      }
    });
    request.on("error", () => resolve(undefined));
  });

const bearer = (request: IncomingMessage) => {
  const header = request.headers.authorization ?? "";
  return header.startsWith("Bearer ") ? header.slice(7).trim() : "";
};

const text = (value: unknown, limit: number) =>
  typeof value === "string" && value !== "" && value.length <= limit ? value : undefined;

export class Links extends Context.Service<Links, LinksShape>()("machines/Links") {
  static readonly layer = Layer.effect(
    Links,
    Effect.gen(function* () {
      const settings = yield* Settings;
      const store = yield* Store;
      const links = new Map<string, Link>();

      const send = (link: Link, frame: string) => {
        const socket = link.socket;
        if (socket === undefined || socket.readyState !== WebSocket.OPEN) return false;
        socket.send(frame);
        return true;
      };
      const linkOf = (machineId: string): Link => {
        let link = links.get(machineId);
        if (link === undefined) {
          const made: Link = { core: undefined as never, socket: undefined };
          (made as { core: LinkCore }).core = new LinkCore((frame) => send(made, frame));
          link = made;
          links.set(machineId, link);
        }
        return link;
      };
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          for (const link of links.values()) link.socket?.close(1001, "Machines is stopping");
        }),
      );

      /** The machine a daemon's bearer token is, if it is one. */
      const byToken = (token: string) =>
        token.startsWith(TOKEN_PREFIX) && !token.startsWith(ENROLL_PREFIX)
          ? store.get<{ id: string }>("select id from machine where token_hash = ?", sha256(token))
          : undefined;

      const enroll = (input: unknown) => {
        const said = (typeof input === "object" && input !== null ? input : {}) as Record<
          string,
          unknown
        >;
        const token = typeof said["token"] === "string" ? said["token"] : "";
        if (!token.startsWith(ENROLL_PREFIX)) return undefined;
        const linkToken = `${TOKEN_PREFIX}${randomToken()}`;
        // Spent in the same statement that finds it: two daemons with one token, one wins.
        return store.transaction(() => {
          const found = store.get<{ id: string; name: string }>(
            "select id, name from machine where enroll_hash = ? and enroll_expires >= ?",
            sha256(token),
            Date.now(),
          );
          if (found === undefined) return undefined;
          store.run(
            "update machine set enroll_hash = null, enroll_expires = null, token_hash = ?, home = coalesce(?, home) where id = ?",
            sha256(linkToken),
            text(said["home"], 1000) ?? null,
            found.id,
          );
          // A daemon of the machine's from before holds a token that is no longer good.
          linkOf(found.id).socket?.close(SUPERSEDED_CLOSE_CODE, "Enrolled again");
          return { computerId: found.id, name: found.name, token: linkToken };
        });
      };

      const attach = (machineId: string, socket: WebSocket) => {
        const link = linkOf(machineId);
        if (link.socket !== undefined && link.socket !== socket) {
          link.socket.close(SUPERSEDED_CLOSE_CODE, "Replaced by a newer connection");
        }
        link.socket = socket;
        // Requests about jobs asked over the connection before are asked again over this one.
        link.core.onOnline((frame) => send(link, frame));
        socket.on("message", (data, binary) => {
          if (binary) return;
          const frame = data.toString();
          if (frame === PING_FRAME) return void socket.send(PONG_FRAME);
          const hello = parseFrame<HelloFrame>(frame);
          if (hello?.t === "hello") {
            const { t: _t, ...info } = hello;
            store.run(
              "update machine set hello = ?, home = ? where id = ?",
              JSON.stringify(info),
              text(info.home, 1000) ?? null,
              machineId,
            );
            return;
          }
          // `job_end`: nothing is watched yet (Do Code looks at its jobs); the rest is answers.
          link.core.onFrame(frame);
        });
        socket.on("close", () => {
          if (link.socket !== socket) return;
          link.socket = undefined;
          link.core.onOffline();
        });
      };

      let served: { version: string; sha256: string; bundle: Buffer } | undefined;
      const daemon = () => {
        if (served !== undefined || !existsSync(settings.daemonBundle)) return served;
        const bundle = readFileSync(settings.daemonBundle);
        const version = execFileSync(process.execPath, [settings.daemonBundle, "--version"], {
          encoding: "utf8",
        }).trim();
        served = { version, sha256: createHash("sha256").update(bundle).digest("hex"), bundle };
        return served;
      };

      const open: Record<string, OpenHandlers> = {
        "/api": {
          http: async (request, response, _caller, path) => {
            if (request.method === "POST" && path === "/computers/enroll") {
              const enrolled = enroll(await bodyOf(request));
              if (enrolled === undefined) {
                return json(response, 403, {
                  error: "That token is not valid, was used, or has expired.",
                });
              }
              return json(response, 200, enrolled);
            }
            if (request.method === "GET" && path === "/computers/connect") {
              // The daemon asks whether this link holds its connection (`liveness.ts`).
              const machine = byToken(bearer(request));
              if (machine === undefined) return json(response, 401, { error: "Unauthorized" });
              return json(response, 200, { online: links.get(machine.id)?.socket !== undefined });
            }
            if (request.method === "GET" && path === "/daemon-version") {
              const found = daemon();
              if (found === undefined)
                return json(response, 404, { error: "No daemon is served here." });
              return json(response, 200, { version: found.version, sha256: found.sha256 });
            }
            return json(response, 404, { error: "Not found" });
          },
          allow: (request, path) =>
            path === "/computers/connect" && byToken(bearer(request)) !== undefined,
          websocket: (socket, _caller, _path, request) => {
            const machine = byToken(bearer(request));
            if (machine === undefined) return void socket.close(REVOKED_CLOSE_CODE, "Unknown");
            attach(machine.id, socket);
          },
        },
        "/daemon.js": {
          http: (request, response, _caller, path) => {
            const found = daemon();
            if (request.method !== "GET" || path !== "" || found === undefined) {
              return json(response, 404, { error: "Not found" });
            }
            response.writeHead(200, {
              "content-type": "text/javascript; charset=utf-8",
              "cache-control": "no-cache",
            });
            response.end(found.bundle);
          },
        },
      };

      return Links.of({
        core: (machineId) => linkOf(machineId).core,
        online: (machineId) => links.get(machineId)?.socket !== undefined,
        enrollToken: (machineId) => {
          const token = `${ENROLL_PREFIX}${randomToken()}`;
          store.run(
            "update machine set enroll_hash = ?, enroll_expires = ? where id = ?",
            sha256(token),
            Date.now() + ENROLL_TTL_MS,
            machineId,
          );
          return token;
        },
        revoke: (machineId) => {
          const link = links.get(machineId);
          links.delete(machineId);
          if (link?.socket === undefined) return;
          link.socket.send(JSON.stringify({ t: "revoked" }));
          link.socket.close(REVOKED_CLOSE_CODE, "This computer was removed");
          link.core.onOffline();
        },
        open,
      });
    }),
  );
}

/** Forget a machine and close its daemon's link for good. */
export const forget = (store: StoreShape, links: LinksShape, id: string) => {
  store.transaction(() => {
    store.run("delete from machine where id = ?", id);
    store.run("delete from request where machine = ?", id);
    store.run("delete from job where machine = ?", id);
  });
  links.revoke(id);
};
