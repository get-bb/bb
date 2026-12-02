/**
 * Publish and subscribe (docs/protocol/3-live.md): the recent events of every topic address,
 * kept in memory, and the event connections frames hold.
 *
 * Positions are `<epoch>:<n>`: the epoch is new on every start, so a position from before a
 * restart is gone, and n counts the events of one address.
 */
import { Context, Effect, Layer } from "effect";
import { randomBytes } from "node:crypto";
import type { ServerResponse } from "node:http";

/** What is kept per address: the last 1,000 events, or five minutes, whichever is less. */
export const keptEvents = 1000;
export const keptMs = 5 * 60 * 1000;
/** A keep-alive at least this often. */
export const keepAliveMs = 10_000;
/** A connection whose unsent bytes pass this is closed; the frame reconnects from its position. */
export const maxUnsentBytes = 512 * 1024;
/** Subscriptions one connection may hold. */
export const maxSubscriptions = 100;

interface Kept {
  readonly n: number;
  readonly at: number;
  readonly frame: string;
}

interface Channel {
  n: number;
  kept: Kept[];
}

export interface EventConnection {
  readonly id: string;
  readonly memberId: string;
  readonly sessionId: string;
  readonly appId: string;
  readonly subscriptions: Set<string>;
  /** Ends the connection. With `reason`, its last event is `closed` with that error. */
  readonly close: (reason?: { name: string; message: string }) => void;
}

export type Subscribed = { readonly position: string } | "PositionGone" | "TooMany";

export interface HubShape {
  readonly publish: (address: string, event: Record<string, unknown>) => string;
  /** Opens an event connection on a response whose headers are not sent yet. */
  readonly open: (
    response: ServerResponse,
    owner: { memberId: string; sessionId: string; appId: string },
    headers: Record<string, string>,
  ) => EventConnection;
  readonly connection: (id: string) => EventConnection | undefined;
  readonly subscribe: (connection: EventConnection, address: string, from?: string) => Subscribed;
  readonly unsubscribe: (connection: EventConnection, address: string) => void;
}

const sse = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;

export class Hub extends Context.Service<Hub, HubShape>()("bb-next/Hub") {
  static readonly layer = Layer.effect(
    Hub,
    Effect.sync(() => {
      const epoch = randomBytes(4).toString("hex");
      const channels = new Map<string, Channel>();
      const connections = new Map<string, EventConnection & { send: (text: string) => void }>();

      const trim = (channel: Channel, now: number) => {
        const tooOld = now - keptMs;
        let drop = Math.max(0, channel.kept.length - keptEvents);
        while (drop < channel.kept.length && channel.kept[drop]!.at < tooOld) drop++;
        if (drop > 0) channel.kept.splice(0, drop);
      };

      const publish = (address: string, event: Record<string, unknown>) => {
        const channel = channels.get(address) ?? { n: 0, kept: [] };
        channels.set(address, channel);
        channel.n++;
        const position = `${epoch}:${channel.n}`;
        const frame = sse({ topic: address, position, event });
        const now = Date.now();
        channel.kept.push({ n: channel.n, at: now, frame });
        trim(channel, now);
        for (const connection of connections.values()) {
          if (connection.subscriptions.has(address)) connection.send(frame);
        }
        return position;
      };

      const open = (
        response: ServerResponse,
        owner: { memberId: string; sessionId: string; appId: string },
        headers: Record<string, string>,
      ) => {
        const id = `c_${randomBytes(8).toString("hex")}`;
        let closed = false;
        const keepAlive = setInterval(() => send(": ping\n\n"), keepAliveMs);
        const close = (reason?: { name: string; message: string }) => {
          if (closed) return;
          closed = true;
          clearInterval(keepAlive);
          connections.delete(id);
          if (reason !== undefined && !response.destroyed) {
            response.end(sse({ type: "closed", error: reason }));
          } else {
            response.destroy();
          }
        };
        const send = (text: string) => {
          if (closed) return;
          response.write(text);
          // A reader that does not keep up is cut off rather than buffered without end.
          if (response.writableLength > maxUnsentBytes) close();
        };
        const connection = { id, ...owner, subscriptions: new Set<string>(), close, send };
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
        const channel = channels.get(address) ?? { n: 0, kept: [] };
        trim(channel, Date.now());
        let replay: Kept[] = [];
        if (from !== undefined) {
          const match = /^([0-9a-f]+):(\d+)$/.exec(from);
          const n = match === null ? NaN : Number(match[2]);
          const oldest = channel.kept[0]?.n ?? channel.n + 1;
          // Gone: from another start, not a position at all, ahead of what exists, or older
          // than what is kept (an event after it has been dropped).
          if (match?.[1] !== epoch || !(n <= channel.n) || n < oldest - 1) return "PositionGone";
          replay = channel.kept.filter((kept) => kept.n > n);
        }
        if (
          !connection.subscriptions.has(address) &&
          connection.subscriptions.size >= maxSubscriptions
        ) {
          return "TooMany";
        }
        connection.subscriptions.add(address);
        const live = connections.get(connection.id);
        for (const kept of replay) live?.send(kept.frame);
        return { position: `${epoch}:${channel.n}` };
      };

      return Hub.of({
        publish,
        open,
        connection: (id) => connections.get(id),
        subscribe,
        unsubscribe: (connection, address) => void connection.subscriptions.delete(address),
      });
    }),
  );
}
