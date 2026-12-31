import { z } from "zod";
import { emoji } from "../contract";
import type { Api, Binding } from "./api";

const topic = "calpico-chatgpt-messaging";
const push = z.object({
  topic_id: z.literal(topic),
  payload: z.object({
    type: z.string(),
    payload: z.object({
      room_id: z.string(),
      source: z
        .object({ role: z.literal("user"), account_user_id: z.string() })
        .optional(),
      typing: z.boolean().optional(),
      tool_typing: z.boolean().optional(),
      progress: z
        .object({
          revision: z.number().optional(),
          inline: z
            .object({
              emoji: z.unknown().optional(),
              image: z
                .object({ type: z.string(), emoji: z.unknown().optional() })
                .nullish(),
            })
            .nullish(),
        })
        .nullish(),
    }),
  }),
});
type Status = { emoji: string; until: number; finishing?: boolean };
type Subscription = {
  room: string;
  member: string;
  expires: number;
  revision: number;
};
export function createLive(
  refresh: (thread: string) => void,
  wake: (thread: string) => void,
) {
  const watched = new Map<string, Subscription>();
  const active = new Map<string, Status>();
  let socket: WebSocket | undefined;
  let connecting = false;
  let retry = 0;
  let session: AbortSignal | undefined;
  function set(thread: string, value?: Status) {
    const previous = active.get(thread);
    if (value) active.set(thread, value);
    else active.delete(thread);
    if (previous !== value) refresh(thread);
  }
  function receive(data: unknown) {
    if (typeof data !== "string" || data.length > 2_000_000) return;
    let frames: unknown;
    try {
      frames = JSON.parse(data);
    } catch {
      return;
    }
    if (!Array.isArray(frames)) return;
    for (const frame of frames) {
      const parsed = push.safeParse(frame);
      if (!parsed.success) continue;
      const { type, payload } = parsed.data.payload;
      for (const [thread, sub] of watched) {
        if (sub.expires <= Date.now() || sub.room !== payload.room_id) continue;
        if (
          type === "calpico-message-add" ||
          type === "calpico-message-update"
        ) {
          wake(thread);
          continue;
        }
        if (
          type !== "calpico-is-responding-heartbeat" ||
          payload.source?.account_user_id !== sub.member
        )
          continue;
        const revision = payload.progress?.revision;
        if (revision !== undefined) {
          if (revision < sub.revision) continue;
          sub.revision = revision;
        }
        const inline = payload.progress?.inline;
        if (payload.typing === false && !payload.tool_typing && !inline) {
          const current = active.get(thread);
          if (current && !current.finishing && current.until > Date.now()) {
            set(thread, {
              emoji: current.emoji,
              until: Date.now() + 8000,
              finishing: true,
            });
          }
          continue;
        }
        const image = inline?.image;
        const glyph = emoji.safeParse(
          image?.type === "emoji" ? image.emoji : inline?.emoji,
        );
        set(thread, {
          emoji: glyph.success ? glyph.data : "🤔",
          until:
            Date.now() + (inline ? 6000 : payload.tool_typing ? 30000 : 8000),
        });
      }
    }
  }
  function stop() {
    session?.removeEventListener("abort", stop);
    session = undefined;
    watched.clear();
    for (const thread of active.keys()) set(thread);
    const old = socket;
    socket = undefined;
    old?.close();
    retry = 0;
  }
  async function connect(remote: Api) {
    if (socket || connecting || retry > Date.now()) return;
    connecting = true;
    try {
      const url = new URL(await remote.socket());
      if (remote.active.aborted || !watched.size || session?.aborted) return;
      if (
        url.protocol !== "wss:" ||
        url.username ||
        url.password ||
        url.port ||
        !/(^|\.)(chatgpt\.com|openai\.com|webpubsub\.azure\.com)$/i.test(
          url.hostname,
        )
      )
        return;
      const ws = new WebSocket(url.href);
      socket = ws;
      ws.onopen = () => {
        if (ws !== socket) return;
        for (const entry of watched.values()) entry.revision = -1;
        ws.send(
          JSON.stringify([
            {
              id: 1,
              command: {
                type: "connect",
                presence: { type: "presence", state: "foreground" },
              },
            },
            { id: 2, command: { type: "subscribe", topic_id: topic } },
          ]),
        );
      };
      ws.onmessage = (event) => {
        if (ws === socket) receive(event.data);
      };
      ws.onerror = () => ws.close();
      ws.onclose = () => {
        if (socket === ws) {
          socket = undefined;
          retry = Date.now() + 10000;
        }
      };
    } catch {
      retry = Date.now() + 15000;
    } finally {
      connecting = false;
    }
  }
  return {
    watch(thread: string, b: Binding, signal: AbortSignal, remote: Api) {
      if (signal.aborted) return;
      if (session !== signal) {
        if (session) stop();
        session = signal;
        signal.addEventListener("abort", stop, { once: true });
      }
      const old = watched.get(thread);
      watched.set(thread, {
        room: b.room,
        member: b.member,
        revision: old?.revision ?? -1,
        expires: Date.now() + 45000,
      });
      void connect(remote);
      return !old;
    },
    status(thread: string) {
      const state = active.get(thread);
      return state && state.until > Date.now()
        ? { emoji: state.emoji, until: state.until }
        : null;
    },
    delivered(thread: string) {
      set(thread, { emoji: "🤔", until: Date.now() + 90000 });
    },
    replied(thread: string) {
      set(thread);
    },
    forget(thread: string) {
      set(thread);
      watched.delete(thread);
      if (!watched.size) {
        const old = socket;
        socket = undefined;
        old?.close();
      }
    },
    tick() {
      for (const [thread, entry] of watched)
        if (entry.expires <= Date.now()) this.forget(thread);
      for (const [thread, status] of active)
        if (status.until <= Date.now()) set(thread);
    },
    stop,
  };
}
