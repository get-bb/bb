/**
 * The daemon's side of Machines, on its open routes (`BB_OPEN_URL`), and one link per computer:
 *
 * - `POST /api/computers/enroll`: a daemon spends a one-time token for a bearer token of its own,
 *   and becomes the machine the token was made for. Every computer comes this way, the server's
 *   own included.
 * - `GET /api/computers/connect` with `Authorization: Bearer <token>`: the WebSocket the daemon
 *   keeps open; asked as plain HTTP, whether this link holds its connection (its liveness check).
 * - `POST /api/computers/pair/start` and `POST /api/computers/pair/poll`: a daemon a person runs
 *   on a computer of theirs asks to be paired, is given a code to show and the page to confirm
 *   it on, and waits; once a member confirms (`pairing.confirm`), its poll collects its bearer
 *   token, once. Nothing it does here matters until a member confirms.
 * - `GET /api/daemon-version`, `GET /daemon.js` and `GET /install.sh`: the daemon this Machines
 *   serves, and the script that fetches and starts it (`curl -fsSL <open>/install.sh | sh`).
 *
 * Each computer's link is the daemon protocol's host side, `LinkCore` (carried as it is): it
 * sends frames on the computer's one socket, matches answers, and asks a job again over the next
 * connection when one drops. A newer connection replaces an older one.
 */
import {
  decodeDaemonFrame,
  PING_FRAME,
  PONG_FRAME,
  REVOKED_CLOSE_CODE,
  SUPERSEDED_CLOSE_CODE,
} from "@bb-box/agents-protocol";
import {
  DAEMONS_FOLDER,
  daemonFolderName,
} from "@bb-box/agents-computers/folder";
import { LinkCore } from "@bb-box/agents-computers/link";
import type { OpenHandlers } from "@bb-box/app-kit";
import { addressKey, remoteAddress } from "@bb-box/app-kit/address";
import { Context, Effect, Layer } from "effect";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { WebSocket } from "ws";
import { publish } from "@bb-box/app-kit";
import { machinesApi } from "./api.ts";
import { Settings } from "./settings.ts";
import { randomToken, sha256, Store } from "./store.ts";
import { tell } from "./told.ts";

/** An enroll token is good for this long. */
export const ENROLL_TTL_MS = 60 * 60_000;
/** A connection replaced by a newer one, or closed for what it sent, is cut after this long. */
const SUPERSEDED_GRACE_MS = 1000;
/** A connection that sends this many frames that do not fit the protocol is closed. */
const MAX_BAD_FRAMES = 20;
/** WebSocket's close code for a peer that broke the rules. */
const POLICY_CLOSE_CODE = 1008;
/** How long a daemon has to answer one of the stops written down for its computer. */
const STOP_ASK_MS = 15_000;
/** Answers to the stops are waited for at most this long before the computer is used again. */
const STOPS_WITHIN_MS = 20_000;
/** A pairing code is good for this long. */
export const PAIRING_TTL_MS = 10 * 60_000;
/** At most this many computers wait to be paired at once. */
const MAX_PENDING_PAIRINGS = 200;
/** At most this many of them asked from one address (`addressKey`)... */
const MAX_PENDING_PER_ADDRESS = 5;
/** ...which may ask at most this many times an hour. */
const MAX_STARTS_PER_ADDRESS_HOUR = 20;
const HOUR_MS = 60 * 60_000;
/** Letters and digits that are not mistaken for one another when read off a terminal. */
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const ENROLL_PREFIX = "bbm_enroll_";
export const TOKEN_PREFIX = "bbm_";

/** A name the agent can say: lowercase letters, digits and hyphens. */
export const slug = (value: string): string =>
  value
    .toLowerCase()
    .replace(/\.local$/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "computer";

/** A code like `K7QM-2XRA`, for a person to read off a terminal. */
const pairingCode = () => {
  const letters = [...randomBytes(8)]
    .map((byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length])
    .join("");
  return `${letters.slice(0, 4)}-${letters.slice(4)}`;
};

/**
 * Stop what is written down to stop on a computer: one member's work, or everyone's
 * (`member` undefined). `ask` sends a frame on the computer's connection and answers with what
 * the daemon answers, or rejects; it works before the computer is online to anyone else.
 */
export type Stopper = (
  machineId: string,
  member: string | undefined,
  why: string,
  ask: (frame: Record<string, unknown>) => Promise<unknown>,
) => Promise<void>;

export interface LinksShape {
  /** The link to a computer, made when first needed. */
  readonly core: (machineId: string) => LinkCore;
  /**
   * Connected, its daemon has said hello over this connection (so what the list says of it, its
   * jobs' folder and what it can do, is this daemon's), and every stop written down for it done
   * (or given up on for now).
   */
  readonly online: (machineId: string) => boolean;
  /** Resolves once the stops written down for it, as of now, are done or given up on for now. */
  readonly stopped: (machineId: string) => Promise<void>;
  /** Do the stops written down for it now, where it is connected. */
  readonly doStops: (machineId: string) => Promise<void>;
  /** How a written-down stop is done: set once, by `Work`. */
  readonly setStopper: (stopper: Stopper) => void;
  /**
   * Whether the machine is online, as soon as its daemon has said hello over a connection, or
   * once `ms` have passed without it.
   */
  readonly whenOnline: (machineId: string, ms: number) => Promise<boolean>;
  /** A new one-time token for the machine; the one before it is no longer good. */
  readonly enrollToken: (machineId: string) => string;
  /** Close its daemon's connection for good, telling it why. */
  readonly revoke: (machineId: string) => void;
  /**
   * Tell its daemon to look for a newer one now. Whether it was told: one that is not
   * connected, or does not keep itself up to date, is not.
   */
  readonly tellToUpdate: (machineId: string) => boolean;
  /** The version of the daemon this Machines serves, where it serves one. */
  readonly servedVersion: () => string | undefined;
  /** Handlers for the open routes `/api` and `/daemon.js`. */
  readonly open: Record<string, OpenHandlers>;
}

type Link = {
  readonly core: LinkCore;
  socket: WebSocket | undefined;
  /** False from a connection's start until the stops written down for it are done. */
  ready: boolean;
  /** Whether the daemon has said hello over this connection. */
  said: boolean;
  /** The stops being done, one after another. */
  stops: Promise<void>;
};

const json = (response: ServerResponse, status: number, value: unknown) => {
  response.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
  });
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
        resolve(
          size > limit
            ? undefined
            : JSON.parse(Buffer.concat(chunks).toString("utf8")),
        );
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
  typeof value === "string" && value !== "" && value.length <= limit
    ? value
    : undefined;

export class Links extends Context.Service<Links, LinksShape>()(
  "machines/Links",
) {
  static readonly layer = Layer.effect(
    Links,
    Effect.gen(function* () {
      const settings = yield* Settings;
      const store = yield* Store;
      const links = new Map<string, Link>();
      /** Whoever waits for a machine's daemon to say hello. */
      const helloWaiters = new Map<string, Set<() => void>>();
      /** This start of Machines: a daemon told another start ends the commands it ran for it. */
      const boot = randomToken();
      /** Frames sent by `ask`, by their id, waiting for the daemon's answer. */
      const asked = new Map<
        string,
        (frame: { t: string; value?: unknown; message?: string }) => void
      >();
      let askCount = 0;
      let stopper: Stopper | undefined;

      const send = (link: Link, frame: string) => {
        const socket = link.socket;
        if (socket === undefined || socket.readyState !== WebSocket.OPEN)
          return false;
        socket.send(frame);
        return true;
      };
      const linkOf = (machineId: string): Link => {
        let link = links.get(machineId);
        if (link === undefined) {
          const made: Link = {
            core: undefined as never,
            socket: undefined,
            ready: false,
            said: false,
            stops: Promise.resolve(),
          };
          (made as { core: LinkCore }).core = new LinkCore((frame) =>
            send(made, frame),
          );
          link = made;
          links.set(machineId, link);
        }
        return link;
      };
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          for (const link of links.values())
            link.socket?.close(1001, "Machines is stopping");
        }),
      );

      /**
       * The machine a daemon's bearer token is, if it is one. The server's own computer, where it
       * is turned off (`BB_MACHINES_SERVER_COMPUTER=0`), is none: nothing connects as it.
       */
      const byToken = (token: string) => {
        const found =
          token.startsWith(TOKEN_PREFIX) && !token.startsWith(ENROLL_PREFIX)
            ? store.get<{ id: string }>(
                "select id from machine where token_hash = ?",
                sha256(token),
              )
            : undefined;
        if (
          found !== undefined &&
          !settings.serverComputer &&
          found.id === store.meta("server")
        )
          return undefined;
        return found;
      };

      const enroll = (input: unknown) => {
        const said = (
          typeof input === "object" && input !== null ? input : {}
        ) as Record<string, unknown>;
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
          // Nor does anything enroll as it then, with a token made while it was on.
          if (!settings.serverComputer && found.id === store.meta("server"))
            return undefined;
          store.run(
            "update machine set enroll_hash = null, enroll_expires = null, token_hash = ?, home = coalesce(?, home), read_only = max(read_only, ?) where id = ?",
            sha256(linkToken),
            text(said["home"], 1000) ?? null,
            // A daemon started `--read-only` is read-only on record too.
            said["readOnly"] === true ? 1 : 0,
            found.id,
          );
          // A daemon of the machine's from before holds a token that is no longer good.
          linkOf(found.id).socket?.close(
            SUPERSEDED_CLOSE_CODE,
            "Enrolled again",
          );
          return { computerId: found.id, name: found.name, token: linkToken };
        });
      };

      /**
       * A frame that does not fit the protocol: dropped, the first of a connection's said in the
       * log, and a connection that sends `MAX_BAD_FRAMES` of them is closed.
       */
      const refuseFrame = (
        machineId: string,
        socket: WebSocket,
        count: number,
      ) => {
        if (count === 1) {
          console.error(
            `A frame from ${machineId} does not fit the protocol: it is dropped.`,
          );
        }
        if (count === MAX_BAD_FRAMES) {
          console.error(
            `${machineId} sent ${count} frames that do not fit: its connection is closed.`,
          );
          socket.close(
            POLICY_CLOSE_CODE,
            "Too many frames that do not fit the protocol",
          );
          setTimeout(() => socket.terminate(), SUPERSEDED_GRACE_MS).unref();
        }
      };

      /** Ask the daemon to watch every job still watched on it, a scope at a time. */
      const rewatch = (machineId: string, core: LinkCore) => {
        const rows = store.all<{ on_machine: string; job: string }>(
          "select on_machine, job from watch where machine = ? order by at",
          machineId,
        );
        const byScope = new Map<string, string[]>();
        for (const row of rows)
          byScope.set(row.on_machine, [
            ...(byScope.get(row.on_machine) ?? []),
            row.job,
          ]);
        for (const [scope, jobs] of byScope) {
          for (let at = 0; at < jobs.length; at += 100) {
            void core
              .job({ op: "watch", scope, jobs: jobs.slice(at, at + 100) })
              .catch(() => {});
          }
        }
      };
      /** A watched job ended: the app that watched it is told, once, on its key of `jobs`. */
      const ended = async (
        machineId: string,
        end: { scope: string; job: string; value: unknown },
      ) => {
        const row = store.get<{ app: string; scope: string }>(
          "select app, scope from watch where machine = ? and on_machine = ? and job = ?",
          machineId,
          end.scope,
          end.job,
        );
        if (row === undefined) return;
        const value = (end.value ?? {}) as {
          state?: string;
          exitCode?: number;
          timedOut?: boolean;
          ranMs?: number;
        };
        try {
          await publish(machinesApi, "jobs", row.app, {
            type: "ended",
            machine: machineId,
            scope: row.scope,
            job: end.job,
            state: value.state ?? "exited",
            ...(typeof value.exitCode === "number"
              ? { exitCode: value.exitCode }
              : {}),
            ...(typeof value.timedOut === "boolean"
              ? { timedOut: value.timedOut }
              : {}),
            ...(typeof value.ranMs === "number" ? { ranMs: value.ranMs } : {}),
          });
        } catch {
          // Not told now: the app looks at its jobs now and then all the same.
          return;
        }
        store.run(
          "delete from watch where machine = ? and on_machine = ? and job = ?",
          machineId,
          end.scope,
          end.job,
        );
      };

      /** Send a frame on the computer's connection, and answer with what its daemon answers. */
      const ask = (link: Link, frame: Record<string, unknown>) =>
        new Promise<unknown>((resolve, reject) => {
          const id = `stop-${++askCount}`;
          const timer = setTimeout(() => {
            asked.delete(id);
            reject(new Error("The computer did not answer."));
          }, STOP_ASK_MS);
          timer.unref();
          asked.set(id, (answer) => {
            clearTimeout(timer);
            asked.delete(id);
            if (answer.t === "err") reject(new Error(answer.message));
            else resolve(answer.value);
          });
          if (!send(link, JSON.stringify({ ...frame, id }))) {
            clearTimeout(timer);
            asked.delete(id);
            reject(new Error("The computer is offline."));
          }
        });

      /**
       * Do every stop written down for the computer, one row after another, each removed once
       * done. One that fails stays for the next connection. Waited for at most
       * `STOPS_WITHIN_MS`: a daemon that does not answer does not keep its computer from use.
       */
      const runStops = (machineId: string, link: Link) => {
        const run = async () => {
          const rows = store.all<{
            rowid: number;
            member: string;
            why: string;
          }>(
            "select rowid, member, why from stop where machine = ? order by at",
            machineId,
          );
          for (const row of rows) {
            if (link.socket === undefined || stopper === undefined) return;
            try {
              await stopper(
                machineId,
                row.member === "" ? undefined : row.member,
                row.why,
                (frame) => ask(link, frame),
              );
              store.run("delete from stop where rowid = ?", row.rowid);
            } catch (error) {
              console.error(
                `A stop on ${machineId} is left for its next connection: ${String(error)}`,
              );
            }
          }
        };
        const done = link.stops.then(run, run);
        link.stops = done.catch(() => {});
        return Promise.race([
          link.stops,
          new Promise<void>((resolve) =>
            setTimeout(resolve, STOPS_WITHIN_MS).unref(),
          ),
        ]);
      };

      const attach = (machineId: string, socket: WebSocket) => {
        const link = linkOf(machineId);
        const before = link.socket;
        if (before !== undefined && before !== socket) {
          before.close(SUPERSEDED_CLOSE_CODE, "Replaced by a newer connection");
          // Nothing it says counts from now (below); one that does not finish closing is cut.
          setTimeout(() => before.terminate(), SUPERSEDED_GRACE_MS).unref();
        }
        link.socket = socket;
        link.ready = false;
        link.said = false;
        // Which start of Machines this is: one that is not the start the daemon last heard
        // from has nobody for the commands and terminals it runs, and the daemon ends them.
        socket.send(JSON.stringify({ t: "host", boot }));
        // What was written down to stop comes before anything else is asked of it.
        const ready = runStops(machineId, link).then(() => {
          if (link.socket !== socket) return;
          link.ready = true;
          tell(store, machineId);
          // Requests about jobs asked over the connection before are asked again over this one.
          link.core.onOnline((frame) => send(link, frame));
          if (link.said)
            for (const wake of helloWaiters.get(machineId) ?? []) wake();
        });
        let refused = 0;
        socket.on("message", (data, binary) => {
          // Only the computer's current connection speaks for it.
          if (link.socket !== socket) return;
          try {
            if (binary) return void refuseFrame(machineId, socket, ++refused);
            const raw = data.toString();
            if (raw === PING_FRAME) return void socket.send(PONG_FRAME);
            const frame = decodeDaemonFrame(raw);
            if (frame === null)
              return void refuseFrame(machineId, socket, ++refused);
            if (frame.t === "hello") {
              const { t: _t, ...info } = frame;
              store.run(
                "update machine set hello = ?, home = ? where id = ?",
                JSON.stringify(info),
                text(info.home, 1000) ?? null,
                machineId,
              );
              link.said = true;
              tell(store, machineId);
              void ready.then(() => {
                if (link.socket !== socket) return;
                // A daemon that started again forgot what it watched; a new one never knew.
                if (info.jobEnds === true) rewatch(machineId, link.core);
                for (const wake of helloWaiters.get(machineId) ?? []) wake();
              });
              return;
            }
            if ("id" in frame && typeof frame.id === "string") {
              const answer = asked.get(frame.id);
              if (answer !== undefined) return void answer(frame as never);
            }
            if (frame.t === "job_end") {
              return void ended(machineId, frame).catch((error: unknown) =>
                console.error(
                  `A job's end on ${machineId} was not passed on: ${String(error)}`,
                ),
              );
            }
            link.core.onFrame(raw);
          } catch (error) {
            console.error(
              `A frame from ${machineId} could not be taken: ${String(error)}`,
            );
          }
        });
        socket.on("close", () => {
          if (link.socket !== socket) return;
          link.socket = undefined;
          link.ready = false;
          link.said = false;
          link.core.onOffline();
          tell(store, machineId);
        });
      };

      /**
       * When each address (`addressKey`) asked to pair in the last hour. Kept in memory, like a
       * member's wrong codes: a restart of Machines forgets it, which no caller can cause.
       */
      const startsByAddress = new Map<string, number[]>();
      const startsWithinHour = (key: string, now: number) => {
        if (startsByAddress.size > 1000) {
          for (const [one, times] of startsByAddress) {
            if (times.every((at) => at <= now - HOUR_MS))
              startsByAddress.delete(one);
          }
        }
        const recent = (startsByAddress.get(key) ?? []).filter(
          (at) => at > now - HOUR_MS,
        );
        if (recent.length === 0) startsByAddress.delete(key);
        else startsByAddress.set(key, recent);
        return recent;
      };

      /**
       * A computer asks to be paired: a code for the person, a secret for its daemon. One address
       * has at most 5 waiting and starts at most 20 an hour, so that nobody can take the 200
       * places of everyone; `address` is who connected, as the platform tells an open route.
       */
      const pairStart = (input: unknown, address: string) => {
        const said = (
          typeof input === "object" && input !== null ? input : {}
        ) as Record<string, unknown>;
        const hostname = text(said["hostname"], 200);
        const platform = text(said["platform"], 40);
        const home = text(said["home"], 1000);
        if (
          hostname === undefined ||
          platform === undefined ||
          home === undefined
        ) {
          return {
            status: 400,
            body: { error: "hostname, platform and home are required" },
          };
        }
        const now = Date.now();
        store.run("delete from pairing where expires_at < ?", now);
        const started = startsWithinHour(address, now);
        const waitingHere =
          store.get<{ n: number }>(
            "select count(*) as n from pairing where address = ? and machine is null and refused = 0",
            address,
          )?.n ?? 0;
        if (started.length >= MAX_STARTS_PER_ADDRESS_HOUR) {
          return {
            status: 429,
            body: {
              name: "TooMany",
              error:
                "This address has asked to pair too many computers just now. Pair the ones waiting, or try again in an hour.",
            },
          };
        }
        if (waitingHere >= MAX_PENDING_PER_ADDRESS) {
          return {
            status: 429,
            body: {
              name: "TooMany",
              error: `${MAX_PENDING_PER_ADDRESS} computers from this address are waiting to be paired. Pair one or cancel one on the page its code opens, or wait up to ten minutes for one to run out, then try again.`,
            },
          };
        }
        const waiting =
          store.get<{ n: number }>("select count(*) as n from pairing")?.n ?? 0;
        if (waiting >= MAX_PENDING_PAIRINGS) {
          return {
            status: 503,
            body: {
              error:
                "Too many computers are waiting to be paired. Try again in a few minutes.",
            },
          };
        }
        const code = pairingCode();
        const pollToken = randomToken();
        startsByAddress.set(address, [...started, now]);
        store.run(
          `insert into pairing (code, poll_hash, name, platform, hostname, home, read_only, expires_at, address)
             values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          code,
          sha256(pollToken),
          slug(text(said["name"], 80) ?? hostname),
          platform,
          hostname,
          home,
          said["readOnly"] === true ? 1 : 0,
          now + PAIRING_TTL_MS,
          address,
        );
        return {
          status: 200,
          body: {
            code,
            pollToken,
            // Machines' own word for where to confirm, never the daemon's.
            verifyUrl: `${settings.pairPage}?code=${code}`,
            expiresAt: now + PAIRING_TTL_MS,
          },
        };
      };

      /** Whether a member confirmed, or cancelled: then its token, handed over once. */
      const pairPoll = (input: unknown) => {
        const said = (
          typeof input === "object" && input !== null ? input : {}
        ) as Record<string, unknown>;
        const pollToken =
          typeof said["pollToken"] === "string" ? said["pollToken"] : "";
        return store.transaction(() => {
          const row = store.get<{
            code: string;
            expires_at: number;
            machine: string | null;
            refused: number;
          }>(
            "select code, expires_at, machine, refused from pairing where poll_hash = ?",
            sha256(pollToken),
          );
          if (row === undefined || row.expires_at < Date.now())
            return { status: "expired" };
          if (row.refused === 1) {
            store.run("delete from pairing where code = ?", row.code);
            return { status: "refused" };
          }
          if (row.machine === null) return { status: "pending" };
          store.run("delete from pairing where code = ?", row.code);
          const machine = store.get<{ id: string; name: string }>(
            "select id, name from machine where id = ? and token_hash is null",
            row.machine,
          );
          // Removed meanwhile: there is nothing to collect.
          if (machine === undefined) return { status: "expired" };
          const token = `${TOKEN_PREFIX}${randomToken()}`;
          store.run(
            "update machine set token_hash = ? where id = ?",
            sha256(token),
            machine.id,
          );
          return {
            status: "approved",
            computerId: machine.id,
            name: machine.name,
            token,
          };
        });
      };

      /** The daemon this Machines serves: read once, at start, its version asked within 10 s. */
      const served = (():
        | { version: string; sha256: string; bundle: Buffer }
        | undefined => {
        if (!existsSync(settings.daemonBundle)) return undefined;
        try {
          const bundle = readFileSync(settings.daemonBundle);
          const version = execFileSync(
            process.execPath,
            [settings.daemonBundle, "--version"],
            {
              encoding: "utf8",
              timeout: 10_000,
              stdio: ["ignore", "pipe", "ignore"],
            },
          ).trim();
          return {
            version,
            sha256: createHash("sha256").update(bundle).digest("hex"),
            bundle,
          };
        } catch (error) {
          console.error(
            `The daemon at ${settings.daemonBundle} did not say its version, so none is served: ${(error as Error).message}`,
          );
          return undefined;
        }
      })();
      const daemon = () => served;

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
            if (request.method === "POST" && path === "/computers/pair/start") {
              const started = pairStart(
                await bodyOf(request),
                addressKey(remoteAddress(request) ?? "unknown"),
              );
              return json(response, started.status, started.body);
            }
            if (request.method === "POST" && path === "/computers/pair/poll") {
              return json(response, 200, pairPoll(await bodyOf(request)));
            }
            if (request.method === "GET" && path === "/computers/connect") {
              // The daemon asks whether this link holds its connection (`liveness.ts`).
              const machine = byToken(bearer(request));
              if (machine === undefined)
                return json(response, 401, { error: "Unauthorized" });
              return json(response, 200, {
                online: links.get(machine.id)?.socket !== undefined,
              });
            }
            if (request.method === "GET" && path === "/daemon-version") {
              const found = daemon();
              if (found === undefined)
                return json(response, 404, {
                  error: "No daemon is served here.",
                });
              return json(response, 200, {
                version: found.version,
                sha256: found.sha256,
              });
            }
            return json(response, 404, { error: "Not found" });
          },
          allow: (request, path) =>
            path === "/computers/connect" &&
            byToken(bearer(request)) !== undefined,
          websocket: (socket, _caller, _path, request) => {
            const machine = byToken(bearer(request));
            if (machine === undefined)
              return void socket.close(REVOKED_CLOSE_CODE, "Unknown");
            attach(machine.id, socket);
          },
        },
        "/install.sh": {
          http: (request, response, _caller, path) => {
            if (request.method !== "GET" || path !== "") {
              return json(response, 404, { error: "Not found" });
            }
            const server = settings.openUrl;
            // This server's own folder, as the daemon finds it from the same address: nothing
            // of Agents' own daemon (~/.agents) is read or written.
            const folder = `$HOME/${DAEMONS_FOLDER.join("/")}/${daemonFolderName(server)}`;
            response.writeHead(200, {
              "content-type": "text/x-shellscript; charset=utf-8",
              "cache-control": "no-cache",
            });
            response.end(`#!/bin/sh
# Pairs this computer with ${server}.
set -eu
command -v node >/dev/null 2>&1 || { echo "Node.js 20 or newer is required: https://nodejs.org" >&2; exit 1; }
DIR="\${BB_BOX_DAEMON_DIR:-${folder}}"
mkdir -p "$DIR"
curl -fsSL "${server}/daemon.js" -o "$DIR/daemon.cjs.new"
chmod 755 "$DIR/daemon.cjs.new"
mv "$DIR/daemon.cjs.new" "$DIR/daemon.cjs"
echo "Installed the program to $DIR/daemon.cjs"
echo "To keep it running in the background later: BB_BOX_DAEMON_DIR=\\"$DIR\\" node \\"$DIR/daemon.cjs\\" ${server} --install-service"
BB_BOX_DAEMON_DIR="$DIR" exec node "$DIR/daemon.cjs" "${server}" "$@"
`);
          },
        },
        "/daemon.js": {
          http: (request, response, _caller, path) => {
            const found = daemon();
            if (
              request.method !== "GET" ||
              path !== "" ||
              found === undefined
            ) {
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
        online: (machineId) => {
          const link = links.get(machineId);
          return link?.socket !== undefined && link.ready && link.said;
        },
        stopped: async (machineId) => {
          const link = links.get(machineId);
          if (link === undefined || link.ready) return;
          await Promise.race([
            link.stops,
            new Promise<void>((resolve) =>
              setTimeout(resolve, STOPS_WITHIN_MS).unref(),
            ),
          ]);
        },
        doStops: async (machineId) => {
          const link = links.get(machineId);
          if (link?.socket === undefined) return;
          await runStops(machineId, link);
        },
        setStopper: (given) => {
          stopper = given;
        },
        whenOnline: (machineId, ms) => {
          const link = links.get(machineId);
          if (link?.socket !== undefined && link.ready && link.said)
            return Promise.resolve(true);
          return new Promise<boolean>((resolve) => {
            const all = helloWaiters.get(machineId) ?? new Set();
            helloWaiters.set(machineId, all);
            const done = (online: boolean) => {
              clearTimeout(timer);
              all.delete(wake);
              if (all.size === 0) helloWaiters.delete(machineId);
              resolve(online);
            };
            const wake = () => done(true);
            const timer = setTimeout(() => done(false), Math.max(0, ms));
            all.add(wake);
          });
        },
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
        servedVersion: () => daemon()?.version,
        tellToUpdate: (machineId) => {
          const link = links.get(machineId);
          const said = store.get<{ hello: string | null }>(
            "select hello from machine where id = ?",
            machineId,
          );
          const updates =
            said?.hello != null &&
            (JSON.parse(said.hello) as { updates?: boolean }).updates === true;
          return (
            link !== undefined &&
            updates &&
            send(link, JSON.stringify({ t: "update" }))
          );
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
