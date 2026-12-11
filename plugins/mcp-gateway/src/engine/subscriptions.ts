import { ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/client";
import type { Upstream } from "./upstream.js";

export interface Watcher {
  deliver(uri: string): void;
}

interface Held {
  connectionId: string;
  uri: string;
  opening: Promise<() => Promise<void>>;
  watchers: Set<Watcher>;
}

export function coversUri(subscribed: string, updated: string): boolean {
  if (updated === subscribed) return true;
  if (!updated.startsWith(subscribed)) return false;
  return (
    subscribed.endsWith("/") ||
    updated[subscribed.length] === "/" ||
    updated[subscribed.length] === "#" ||
    updated[subscribed.length] === "?"
  );
}

export class ResourceSubscriptions {
  readonly #held = new Map<string, Held>();
  readonly #log: (event: string, detail?: Record<string, unknown>) => void;

  constructor(log: (event: string, detail?: Record<string, unknown>) => void) {
    this.#log = log;
  }

  get size(): number {
    return this.#held.size;
  }

  async watch(
    upstream: Upstream,
    uri: string,
    watcher: Watcher,
  ): Promise<() => void> {
    const connectionId = upstream.target.id;
    const key = connectionId + "\n" + uri;
    let held = this.#held.get(key);
    if (held === undefined) {
      held = {
        connectionId,
        uri,
        opening: subscribeUpstream(upstream, uri, () =>
          this.updated(connectionId, uri),
        ),
        watchers: new Set(),
      };
      this.#held.set(key, held);
    }
    const entry = held;
    entry.watchers.add(watcher);
    try {
      await entry.opening;
    } catch (error) {
      entry.watchers.delete(watcher);
      if (this.#held.get(key) === entry) this.#held.delete(key);
      throw error;
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      entry.watchers.delete(watcher);
      if (entry.watchers.size > 0 || this.#held.get(key) !== entry) return;
      this.#held.delete(key);
      void entry.opening
        .then((close) => close())
        .catch((error: unknown) =>
          this.#log("upstream-unsubscribe-failed", {
            slug: upstream.target.slug,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
    };
  }

  updated(connectionId: string, uri: string): void {
    for (const held of this.#held.values()) {
      if (held.connectionId !== connectionId || !coversUri(held.uri, uri))
        continue;
      for (const watcher of held.watchers) watcher.deliver(uri);
    }
  }

  forget(connectionId: string): void {
    for (const [key, held] of this.#held) {
      if (held.connectionId === connectionId) this.#held.delete(key);
    }
  }
}

async function subscribeUpstream(
  upstream: Upstream,
  uri: string,
  renewed: () => void,
): Promise<() => Promise<void>> {
  const client = await upstream.client();
  const { info } = upstream;
  if (info?.capabilities.resources?.subscribe !== true) {
    throw new ProtocolError(
      ProtocolErrorCode.MethodNotFound,
      `${upstream.target.name} does not offer resource subscriptions`,
    );
  }
  if (info.era === "legacy") {
    await upstream.notificationsReady();
    await client.subscribeResource({ uri });
    return async () => {
      await client.unsubscribeResource({ uri });
    };
  }
  return upstream.listenKept({ resourceSubscriptions: [uri] }, renewed, client);
}
