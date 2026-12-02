/**
 * Do Code's own: what installed plugins publish beside their workspace (`bb.ui.publish`), as
 * it reaches this tab. A team's workspace tells it over the socket the people store already
 * keeps (`people/store.ts` hands each event here); a person's own workspace has no socket of
 * that store's, so one is opened here, once something listens, for that alone.
 */

export type PluginPublished = {
  readonly workspaceId: string;
  readonly pluginId: string;
  readonly topic: string;
  readonly data: unknown;
};

const listeners = new Set<(published: PluginPublished) => void>();

/** An event a workspace's socket brought: the ones plugins published are told on. */
export function tellPluginEvent(workspaceId: string, event: { name: string; payload?: unknown }) {
  if (event.name !== "installed.published") return;
  const payload = event.payload as Partial<PluginPublished> | null | undefined;
  if (typeof payload?.pluginId !== "string" || typeof payload.topic !== "string") return;
  const published: PluginPublished = {
    workspaceId: typeof payload.workspaceId === "string" ? payload.workspaceId : workspaceId,
    pluginId: payload.pluginId,
    topic: payload.topic,
    data: payload.data ?? null,
  };
  for (const listener of listeners) listener(published);
}

let own: { close(): void } | undefined;

/** Follow the person's own workspace for what its plugins publish, while anything listens. */
function followOwn() {
  let closed = false;
  let socket: WebSocket | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let ping: ReturnType<typeof setInterval> | undefined;
  let delay = 1_000;
  const dial = async () => {
    if (closed) return;
    const me = await fetch("/api/v1/users/me", { credentials: "include" })
      .then((response) => (response.ok ? (response.json() as Promise<{ id?: string; user?: { id: string } }>) : null))
      .catch(() => null);
    const userId = me?.user?.id ?? me?.id;
    if (closed) return;
    if (userId === undefined) {
      retry = setTimeout(() => void dial(), (delay = Math.min(delay * 2, 30_000)));
      return;
    }
    const workspaceId = `personal:${userId}`;
    const url = `${location.origin.replace(/^http/, "ws")}/api/v1/workspaces/${encodeURIComponent(workspaceId)}/socket`;
    const current = new WebSocket(url);
    socket = current;
    current.addEventListener("open", () => {
      delay = 1_000;
      ping = setInterval(() => current.readyState === WebSocket.OPEN && current.send('{"t":"ping"}'), 25_000);
    });
    current.addEventListener("message", (message) => {
      if (typeof message.data !== "string") return;
      try {
        const event = JSON.parse(message.data) as { type?: string; name?: string; payload?: unknown };
        if (event.type === "event" && typeof event.name === "string") {
          tellPluginEvent(workspaceId, { name: event.name, payload: event.payload });
        }
      } catch {
        // Not one of ours.
      }
    });
    const ended = () => {
      if (socket !== current) return;
      socket = undefined;
      clearInterval(ping);
      if (closed) return;
      retry = setTimeout(() => void dial(), delay);
      delay = Math.min(delay * 2, 30_000);
    };
    current.addEventListener("close", ended);
    current.addEventListener("error", ended);
  };
  void dial();
  return {
    close() {
      closed = true;
      clearTimeout(retry);
      clearInterval(ping);
      socket?.close();
    },
  };
}

/** Hear what plugins publish. Returns the way to stop. */
export function onPluginPublished(listener: (published: PluginPublished) => void): () => void {
  listeners.add(listener);
  own ??= followOwn();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      own?.close();
      own = undefined;
    }
  };
}
