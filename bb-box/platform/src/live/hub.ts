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
/**
 * A comment line follows the last event of a burst once nothing has been written for each of
 * these: the first soon after it, the others in case the reader took the first with the event.
 */
export const trailersMs = [10, 100, 500];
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

/**
 * Who holds an event connection: a frame (its member and sign-in), or a backend following topics
 * as itself (no member; the `BB_APP_TOKEN` of its start).
 */
export interface ConnectionOwner {
  readonly memberId: string | undefined;
  readonly sessionId: string | undefined;
  readonly appId: string;
  readonly appToken?: string;
}

export interface EventConnection extends ConnectionOwner {
  readonly id: string;
  readonly subscriptions: ReadonlySet<string>;
  /** Ends the connection. With `reason`, its last event is `closed` with that error. */
  readonly close: (reason?: { name: string; message: string }) => void;
}

type Live = EventConnection & {
  readonly subscriptions: Set<string>;
  /** Subscribes still waiting on the backend's answer: each holds a place, as a subscription does. */
  readonly asking: Set<Pending>;
  readonly send: (text: string) => void;
  /** Bytes written and not yet taken by the reader. */
  readonly unsent: () => number;
};

export type Subscribed =
  | { readonly position: string }
  | "PositionGone"
  | "TooMany"
  | "UnknownConnection";

/**
 * A subscribe waiting on the backend's answer (a topic whose keys are asked about). It holds a
 * place on its connection from before the backend is asked until `done`.
 */
export interface Asking {
  /** Aborted when the wait no longer matters: the frame unsubscribed, or the connection closed. */
  readonly signal: AbortSignal;
  /**
   * The backend said yes: subscribes, in one step, unless the backend ended the member's
   * subscriptions to the address meanwhile, the frame unsubscribed, the connection closed, or
   * `stillMay` (the sign-in is still alive) is false.
   */
  readonly finish: (
    stillMay: () => boolean,
    from?: string,
  ) => Subscribed | "Ended" | "Unsubscribed" | "Unauthenticated";
  /** The wait is over, whatever the answer: the place is given back. Safe to call twice. */
  readonly done: () => void;
}

interface Pending {
  readonly memberId: string | undefined;
  readonly address: string;
  readonly live: Live;
  readonly abort: AbortController;
  state: "asking" | "Ended" | "Unsubscribed" | "UnknownConnection";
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
  /**
   * Registers a subscribe about to ask the backend, taking its place on the connection, so that
   * an `end`, an unsubscribe or a close meanwhile is not missed.
   */
  readonly asking: (
    connection: EventConnection,
    address: string,
  ) => Asking | "TooMany" | "UnknownConnection";
  /** Opens an event connection on a response whose headers are not sent yet. */
  readonly open: (
    response: ServerResponse,
    owner: ConnectionOwner,
    headers: Record<string, string>,
  ) => EventConnection;
  readonly connection: (id: string) => EventConnection | undefined;
  /** Sends one event that is no topic's (a backend's state) to each connection `to` picks. */
  readonly tell: (
    to: (connection: EventConnection) => boolean,
    event: Record<string, unknown>,
  ) => void;
  /** Closes each connection `which` picks, its last event `closed` with `reason`. */
  readonly closeWhere: (
    which: (connection: EventConnection) => boolean,
    reason: { name: string; message: string },
  ) => void;
  readonly subscribe: (
    connection: EventConnection,
    address: string,
    from?: string,
  ) => Subscribed;
  readonly unsubscribe: (connection: EventConnection, address: string) => void;
  /** Forgets old events and quiet addresses now (it also happens every minute). */
  readonly sweep: () => void;
  /** How many addresses and kept bytes are held, for tests. */
  readonly held: () => { addresses: number; bytes: number };
}

const sse = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;

export class Hub extends Context.Service<Hub, HubShape>()("bb-box/Hub") {
  static readonly layer = Layer.effect(
    Hub,
    Effect.gen(function* () {
      const epoch = randomBytes(4).toString("hex");
      let made = 0;
      const channels = new Map<string, Channel>();
      const connections = new Map<string, Live>();
      /** Subscribes waiting on a backend, by address. */
      const pending = new Map<string, Set<Pending>>();
      /** Ends the waits that match, each with `state`. */
      const settle = (
        address: string,
        match: (item: Pending) => boolean,
        state: Pending["state"],
      ) => {
        for (const item of pending.get(address) ?? []) {
          if (item.state !== "asking" || !match(item)) continue;
          item.state = state;
          // The backend's answer no longer counts, whatever it would be: it is not waited for.
          item.abort.abort();
        }
      };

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
        owner: ConnectionOwner,
        headers: Record<string, string>,
      ) => {
        const id = `c_${randomBytes(8).toString("hex")}`;
        let closed = false;
        const keepAlive = setInterval(() => write(": ping\n\n"), keepAliveMs);
        /** When the last event was written, the timer that follows it with a trailer, and how
         * many of `trailersMs` have gone out since. */
        let lastEventAt = 0;
        let trailer: NodeJS.Timeout | undefined;
        let trailed = 0;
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
          for (const item of connection.asking) {
            settle(
              item.address,
              (other) => other === item,
              "UnknownConnection",
            );
          }
          if (reason === undefined || response.destroyed)
            return void response.destroy();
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
        // Some readers (Playwright's WebKit) hand the page nothing of a read until another
        // read brings more bytes. So a short comment line follows the last event of a burst,
        // once nothing more has been written for 10 ms: it must arrive in a read of its own to
        // push the event through. A reader slow to read (a busy machine) takes the event and
        // that line in one read, and would hold both until the keep-alive: so another follows
        // at 100 ms of quiet, and another at 500. Three per burst, not per event.
        const trail = () => {
          const quiet = Date.now() - lastEventAt;
          const due = trailersMs[trailed]!;
          if (quiet < due) {
            trailer = setTimeout(trail, due - quiet);
            return;
          }
          write(":\n\n");
          trailed++;
          // A timer that ran late (a busy machine) may find the next mark passed too: that
          // trailer goes out next, in a write of its own, not with a negative delay.
          trailer =
            trailed < trailersMs.length
              ? setTimeout(trail, Math.max(0, trailersMs[trailed]! - quiet))
              : undefined;
        };
        const send = (text: string) => {
          if (!write(text)) return;
          lastEventAt = Date.now();
          trailed = 0;
          trailer ??= setTimeout(trail, trailersMs[0]);
        };
        const connection: Live = {
          id,
          ...owner,
          subscriptions: new Set<string>(),
          asking: new Set<Pending>(),
          close,
          send,
          unsent: () => response.writableLength,
        };
        connections.set(id, connection);
        response.writeHead(200, {
          ...headers,
          "content-type": "text/event-stream",
        });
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
        if (
          !live.subscriptions.has(address) &&
          live.subscriptions.size + live.asking.size >= maxSubscriptions
        ) {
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
          if (
            match?.[1] !== channel.id ||
            !(n <= channel.n) ||
            n < oldest - 1
          ) {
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
        settle(
          address,
          (item) => memberId === undefined || item.memberId === memberId,
          "Ended",
        );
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

      const asking = (
        connection: EventConnection,
        address: string,
      ): Asking | "TooMany" | "UnknownConnection" => {
        const live = connections.get(connection.id);
        if (live === undefined) return "UnknownConnection";
        if (live.subscriptions.size + live.asking.size >= maxSubscriptions)
          return "TooMany";
        const item: Pending = {
          memberId: live.memberId,
          address,
          live,
          abort: new AbortController(),
          state: "asking",
        };
        live.asking.add(item);
        let waiting = pending.get(address);
        if (waiting === undefined) pending.set(address, (waiting = new Set()));
        waiting.add(item);
        const done = () => {
          live.asking.delete(item);
          waiting.delete(item);
          if (waiting.size === 0 && pending.get(address) === waiting)
            pending.delete(address);
        };
        return {
          signal: item.abort.signal,
          finish: (stillMay, from) => {
            const state = item.state;
            done();
            if (state !== "asking") return state;
            if (!stillMay()) return "Unauthenticated";
            return subscribe(live, address, from);
          },
          done,
        };
      };

      return Hub.of({
        publish,
        end,
        asking,
        open,
        connection: (id) => connections.get(id),
        tell: (to, event) => {
          const frame = sse(event);
          for (const live of connections.values())
            if (to(live)) live.send(frame);
        },
        closeWhere: (which, reason) => {
          // A copy: closing one takes it out of the map.
          for (const live of Array.from(connections.values()))
            if (which(live)) live.close(reason);
        },
        subscribe,
        unsubscribe: (connection, address) => {
          const live = connections.get(connection.id);
          if (live === undefined) return;
          settle(address, (item) => item.live === live, "Unsubscribed");
          live.subscriptions.delete(address);
          channels.get(address)?.subscribers.delete(live);
        },
        sweep,
        held: () => ({
          addresses: channels.size,
          bytes: [...channels.values()].reduce(
            (sum, channel) => sum + channel.bytes,
            0,
          ),
        }),
      });
    }),
  );
}
