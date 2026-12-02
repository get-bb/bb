/**
 * Publish and subscribe (docs/protocol/3-live.md): the recent events of every topic address,
 * kept in memory, and the event connections frames hold.
 *
 * Positions are `<channel>:<n>`. The channel part is new each time the platform starts to hold an
 * address (when it first sees it, and again after forgetting it): a random part for this start of
 * the platform and a count that never repeats within it. So a position from before a restart,
 * from another address, or from before the address was forgotten is gone, never reused; n counts
 * the events of that address.
 */
import { Context, Effect, Layer } from "effect";
import { randomBytes } from "node:crypto";
import type { ServerResponse } from "node:http";

/** What is kept per address: the last 1,000 events, 4 MB, or five minutes, whichever is less. */
export const keptEvents = 1000;
export const keptBytes = 4 * 1024 * 1024;
export const keptMs = 5 * 60 * 1000;
/** How often old events and quiet addresses are forgotten. */
export const sweepMs = 60 * 1000;
/** A keep-alive at least this often. */
export const keepAliveMs = 10_000;
/** A connection whose unsent bytes pass this is closed; the frame reconnects from its position. */
export const maxUnsentBytes = 512 * 1024;
/** A comment line follows the last event of a burst once nothing has been written for this long. */
export const trailerMs = 10;
/** Subscriptions one connection may hold. */
export const maxSubscriptions = 100;
/** A connection told it is closed that has not finished within this long is destroyed. */
export const closeGraceMs = 2000;

interface Kept {
  readonly n: number;
  readonly at: number;
  readonly frame: string;
  readonly bytes: number;
}

interface Channel {
  /** New each time the address starts to be held, never reused: positions name it. */
  readonly id: string;
  n: number;
  kept: Kept[];
  bytes: number;
  readonly subscribers: Set<Live>;
}

export interface EventConnection {
  readonly id: string;
  readonly memberId: string;
  readonly sessionId: string;
  readonly appId: string;
  readonly subscriptions: ReadonlySet<string>;
  /** Ends the connection. With `reason`, its last event is `closed` with that error. */
  readonly close: (reason?: { name: string; message: string }) => void;
}

type Live = EventConnection & {
  readonly subscriptions: Set<string>;
  readonly send: (text: string) => void;
  /** Bytes written and not yet taken by the reader. */
  readonly unsent: () => number;
};

export type Subscribed =
  | { readonly position: string }
  | "PositionGone"
  | "TooMany"
  | "UnknownConnection";

/** A subscribe waiting on the backend's answer (a topic whose keys are asked about). */
export interface Asking {
  /** Set when the backend ended this member's subscriptions to the address meanwhile. */
  readonly ended: boolean;
  /** The answer is in, whatever it was. */
  readonly done: () => void;
}

export interface HubShape {
  readonly publish: (address: string, event: Record<string, unknown>) => string;
  /**
   * Ends the subscriptions to `address` of one member (or of everyone), each with an `ended`
   * event carrying `reason`, and marks any of theirs still being asked about. Answers how many
   * subscriptions it ended.
   */
  readonly end: (
    address: string,
    memberId: string | undefined,
    reason: { name: string; message: string },
  ) => number;
  /** Registers a subscribe about to ask the backend, so that an `end` meanwhile is not missed. */
  readonly asking: (memberId: string, address: string) => Asking;
  /** Opens an event connection on a response whose headers are not sent yet. */
  readonly open: (
    response: ServerResponse,
    owner: { memberId: string; sessionId: string; appId: string },
    headers: Record<string, string>,
  ) => EventConnection;
  readonly connection: (id: string) => EventConnection | undefined;
  readonly subscribe: (connection: EventConnection, address: string, from?: string) => Subscribed;
  readonly unsubscribe: (connection: EventConnection, address: string) => void;
  /** Forgets old events and quiet addresses now (it also happens every minute). */
  readonly sweep: () => void;
  /** How many addresses and kept bytes are held, for tests. */
  readonly held: () => { addresses: number; bytes: number };
}

const sse = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;

export class Hub extends Context.Service<Hub, HubShape>()("bb-next/Hub") {
  static readonly layer = Layer.effect(
    Hub,
    Effect.gen(function* () {
      const epoch = randomBytes(4).toString("hex");
      let made = 0;
      const channels = new Map<string, Channel>();
      const connections = new Map<string, Live>();
      const pending = new Set<{ memberId: string; address: string; ended: boolean }>();

      const channelOf = (address: string) => {
        let channel = channels.get(address);
        if (channel === undefined) {
          channel = {
            id: `${epoch}${(made++).toString(16).padStart(8, "0")}`,
            n: 0,
            kept: [],
            bytes: 0,
            subscribers: new Set(),
          };
          channels.set(address, channel);
        }
        return channel;
      };

      /** Drops what is too old, and the oldest past 1,000 events or 4 MB. */
      const trim = (channel: Channel, now: number) => {
        const tooOld = now - keptMs;
        let drop = 0;
        let bytes = channel.bytes;
        while (
          drop < channel.kept.length &&
          (channel.kept.length - drop > keptEvents ||
            bytes > keptBytes ||
            channel.kept[drop]!.at < tooOld)
        ) {
          bytes -= channel.kept[drop]!.bytes;
          drop++;
        }
        if (drop > 0) {
          channel.kept.splice(0, drop);
          channel.bytes = bytes;
        }
      };

      const sweep = () => {
        const now = Date.now();
        for (const [address, channel] of channels) {
          trim(channel, now);
          if (channel.kept.length === 0 && channel.subscribers.size === 0) {
            channels.delete(address);
          }
        }
      };

      const timer = yield* Effect.acquireRelease(
        Effect.sync(() => setInterval(sweep, sweepMs)),
        (timer) => Effect.sync(() => clearInterval(timer)),
      );
      timer.unref();

      const publish = (address: string, event: Record<string, unknown>) => {
        const channel = channelOf(address);
        channel.n++;
        const position = `${channel.id}:${channel.n}`;
        const frame = sse({ topic: address, position, event });
        const now = Date.now();
        const bytes = Buffer.byteLength(frame);
        channel.kept.push({ n: channel.n, at: now, frame, bytes });
        channel.bytes += bytes;
        trim(channel, now);
        for (const connection of channel.subscribers) connection.send(frame);
        return position;
      };

      const open = (
        response: ServerResponse,
        owner: { memberId: string; sessionId: string; appId: string },
        headers: Record<string, string>,
      ) => {
        const id = `c_${randomBytes(8).toString("hex")}`;
        let closed = false;
        const keepAlive = setInterval(() => write(": ping\n\n"), keepAliveMs);
        /** When the last event was written, and the timer that follows it with a trailer. */
        let lastEventAt = 0;
        let trailer: NodeJS.Timeout | undefined;
        const close = (reason?: { name: string; message: string }) => {
          if (closed) return;
          closed = true;
          clearInterval(keepAlive);
          clearTimeout(trailer);
          connections.delete(id);
          for (const address of connection.subscriptions) {
            channels.get(address)?.subscribers.delete(connection);
          }
          connection.subscriptions.clear();
          if (reason === undefined || response.destroyed) return void response.destroy();
          response.end(sse({ type: "closed", error: reason }));
          // A reader that does not take the last event does not keep the connection.
          const grace = setTimeout(() => response.destroy(), closeGraceMs);
          grace.unref();
          response.once("close", () => clearTimeout(grace));
        };
        const write = (text: string) => {
          if (closed) return false;
          response.write(text);
          // A reader that does not keep up is cut off rather than buffered without end.
          if (response.writableLength > maxUnsentBytes) close();
          return !closed;
        };
        // Some readers (Playwright's WebKit) hand the page only the start of what arrives and
        // hold the rest until more bytes arrive. So a short comment line follows the last event
        // of a burst, once nothing more has been written for `trailerMs`: it must arrive on its
        // own to push the rest through, and so must not go out with the event. One per burst,
        // not one per event.
        const trail = () => {
          const quiet = Date.now() - lastEventAt;
          if (quiet < trailerMs) {
            trailer = setTimeout(trail, trailerMs - quiet);
            return;
          }
          trailer = undefined;
          write(":\n\n");
        };
        const send = (text: string) => {
          if (!write(text)) return;
          lastEventAt = Date.now();
          trailer ??= setTimeout(trail, trailerMs);
        };
        const connection: Live = {
          id,
          ...owner,
          subscriptions: new Set<string>(),
          close,
          send,
          unsent: () => response.writableLength,
        };
        connections.set(id, connection);
        response.writeHead(200, { ...headers, "content-type": "text/event-stream" });
        response.flushHeaders();
        response.socket?.setNoDelay(true);
        send(sse({ type: "open", connection: id }));
        response.on("close", () => close());
        return connection;
      };

      const subscribe = (
        connection: EventConnection,
        address: string,
        from?: string,
      ): Subscribed => {
        const live = connections.get(connection.id);
        if (live === undefined) return "UnknownConnection";
        if (!live.subscriptions.has(address) && live.subscriptions.size >= maxSubscriptions) {
          return "TooMany";
        }
        let replay: Kept[] = [];
        if (from !== undefined) {
          const channel = channels.get(address);
          if (channel === undefined) return "PositionGone";
          trim(channel, Date.now());
          const match = /^([0-9a-f]+):(\d+)$/.exec(from);
          const n = match === null ? NaN : Number(match[2]);
          const oldest = channel.kept[0]?.n ?? channel.n + 1;
          // Gone unless every event after the position is still kept: it must be a position
          // of this address since it was last seen (not another address's, not from before a
          // restart), not ahead of it, and no later event may have been dropped. The event at
          // the position itself need not be kept.
          if (match?.[1] !== channel.id || !(n <= channel.n) || n < oldest - 1) {
            return "PositionGone";
          }
          replay = channel.kept.filter((kept) => kept.n > n);
          // The replay is written in one go, and a reader cannot take any of it meanwhile: one
          // that would pass what a connection may hold unsent would only close the connection,
          // and the frame would come back from the same position for ever. Gone instead, before
          // anything is written, so that the frame reads again.
          const bytes = replay.reduce((sum, kept) => sum + kept.bytes, 0);
          if (live.unsent() + bytes > maxUnsentBytes) return "PositionGone";
        }
        const channel = channelOf(address);
        live.subscriptions.add(address);
        channel.subscribers.add(live);
        for (const kept of replay) live.send(kept.frame);
        return { position: `${channel.id}:${channel.n}` };
      };

      const end = (
        address: string,
        memberId: string | undefined,
        reason: { name: string; message: string },
      ) => {
        for (const item of pending) {
          if (item.address === address && (memberId === undefined || item.memberId === memberId)) {
            item.ended = true;
          }
        }
        const channel = channels.get(address);
        if (channel === undefined) return 0;
        let ended = 0;
        for (const live of channel.subscribers) {
          if (memberId !== undefined && live.memberId !== memberId) continue;
          channel.subscribers.delete(live);
          live.subscriptions.delete(address);
          live.send(sse({ type: "ended", topic: address, error: reason }));
          ended++;
        }
        return ended;
      };

      const asking = (memberId: string, address: string): Asking => {
        const item = { memberId, address, ended: false };
        pending.add(item);
        return {
          get ended() {
            return item.ended;
          },
          done: () => void pending.delete(item),
        };
      };

      return Hub.of({
        publish,
        end,
        asking,
        open,
        connection: (id) => connections.get(id),
        subscribe,
        unsubscribe: (connection, address) => {
          const live = connections.get(connection.id);
          if (live === undefined) return;
          live.subscriptions.delete(address);
          channels.get(address)?.subscribers.delete(live);
        },
        sweep,
        held: () => ({
          addresses: channels.size,
          bytes: [...channels.values()].reduce((sum, channel) => sum + channel.bytes, 0),
        }),
      });
    }),
  );
}
