import type {
  ServerBridge,
  ServerBridgeHost,
  ServerBridgeTurnStartParams,
} from "@get-bb/plugin";

import { DotsError, reason, type Api, type Binding } from "./api";
import type { Rooms } from "./store";

type Access = { owner: string; idle: boolean };
export type Dependencies = {
  rooms: Rooms;
  access: (thread: string) => Promise<Access>;
  original: (
    p: ServerBridgeTurnStartParams,
    owner: string,
  ) => Promise<{ text: string; request: string } | null>;
  api: (signal: AbortSignal) => Promise<Api>;
  claim: (thread: string, owner: string) => Promise<void>;
  report: (thread: string, error: string | null) => void;
  refresh: (thread: string) => void;
  feedback: (thread: string) => void;
  delivered: (thread: string) => void;
  replied: (thread: string) => void;
};
export const defaultModel = {
  id: "dots-auto",
  displayName: "Dots",
  description: "Managed by the linked Dot.",
  supportedReasoningEfforts: [
    { reasoningEffort: "medium", description: "Managed by your Dot" },
  ],
  defaultReasoningEffort: "medium",
  isDefault: true,
} as const;
function match(b: Binding, model?: string, room?: string) {
  if ((model && model !== defaultModel.id) || (room && room !== b.room))
    throw new DotsError("This thread is linked to a different Dot.");
}

export function createBridge(host: ServerBridgeHost, deps: Dependencies) {
  const { rooms, access, api, refresh } = deps;
  const life = new AbortController();
  const sending = new Map<string, AbortController>();
  const reading = new Map<string, AbortController>();
  const due = new Map<string, number>();
  const pending = new Set<string>();
  const review = new Map<string, number>();
  const fastUntil = new Map<string, number>();
  async function guarded<T>(action: () => Promise<T>) {
    try {
      return await action();
    } catch (e) {
      throw new Error(reason(e));
    }
  }
  async function start(threadId: string, model?: string, resume?: string) {
    const { owner } = await access(threadId);
    if (!rooms.get(threadId, owner) && !resume)
      await deps.claim(threadId, owner);
    const saved = rooms.get(threadId, owner);
    if (!saved)
      throw new DotsError("Choose a Dot in Settings → Plugins → Dots first.");
    match(saved.binding, model, resume);
    return { providerThreadId: saved.binding.room };
  }
  async function poll(thread: string) {
    if (
      sending.has(thread) ||
      reading.has(thread) ||
      life.signal.aborted ||
      (due.get(thread) ?? 0) > Date.now()
    )
      return;
    const read = new AbortController();
    reading.set(thread, read);
    try {
      const { owner, idle } = await access(thread);
      if (!idle) {
        due.set(thread, Date.now() + 3000);
        return;
      }
      const saved = rooms.get(thread, owner);
      if (!saved) return;
      const { binding: b, cursor } = saved;
      const remote = await api(AbortSignal.any([life.signal, read.signal]));
      await remote.verify();
      await remote.check(b);
      const page =
        saved.syncing || cursor === null
          ? await remote.archive(b)
          : await remote.history(b, cursor);
      remote.active.throwIfAborted();
      const messages = page.items.filter(
        (m) =>
          !rooms.seen(thread, m.id) &&
          !(m.mine && m.request && rooms.sent(thread, m.request)),
      );
      for (let pos = 0; pos < messages.length; pos += 40) {
        const latest = await access(thread);
        remote.active.throwIfAborted();
        if (
          latest.owner !== owner ||
          sending.has(thread) ||
          rooms.get(thread, owner)?.cursor !== cursor ||
          !latest.idle
        )
          return;
        const batch = messages.slice(pos, pos + 40);
        const output: Parameters<ServerBridgeHost["emit"]>[1][number][] = [
          { kind: "turn.open" },
        ];
        for (const m of batch) {
          if (m.mine) {
            output.push({ kind: "input.provider", text: m.text });
          } else {
            const key = { providerItemId: "dot:" + m.id };
            output.push(
              {
                kind: "item.open",
                key,
                item: { type: "agentMessage", text: "" },
              },
              {
                kind: "item.textClose",
                key,
                channel: "agentMessage",
                text: m.text,
              },
            );
          }
        }
        output.push({ kind: "turn.boundary", status: "completed" });
        host.emit(thread, output);
        rooms.record(
          thread,
          batch.map((m) => m.id),
        );
      }
      const last = messages.at(-1);
      if (last && !saved.syncing) {
        if (!last.mine) deps.replied(thread);
        else if (!last.call && Date.now() - last.at < 90000) {
          fastUntil.set(thread, Date.now() + 90000);
          deps.delivered(thread);
        }
      }
      let changed = rooms.updateMetadata(thread, page.items);
      let summarizing = page.items.some((m) => m.call?.pending);
      if (messages.some((m) => m.call?.pending))
        fastUntil.set(thread, Date.now() + 90000);
      if (saved.syncing || cursor === null) {
        rooms.loaded(thread);
        review.set(thread, Date.now() + 60000);
      } else if ((review.get(thread) ?? 0) <= Date.now() || messages.length) {
        const latest = await (
          saved.loaded ? remote.history(b) : remote.archive(b)
        ).catch(() => null);
        remote.active.throwIfAborted();
        if (latest) {
          changed = rooms.updateMetadata(thread, latest.items) || changed;
          summarizing = latest.items.some((m) => m.call?.pending);
          if (!saved.loaded) rooms.loaded(thread);
          review.set(thread, Date.now() + 60000);
        }
      }
      if (summarizing) review.delete(thread);
      if (changed) deps.feedback(thread);
      if (saved.syncing || cursor !== page.cursor) {
        rooms.advance(thread, page.cursor);
        if (page.more && page.cursor !== cursor)
          fastUntil.set(thread, Date.now() + 90000);
        refresh(thread);
      }
      deps.report(thread, null);
    } catch (error) {
      if (read.signal.aborted || life.signal.aborted) return;
      deps.report(thread, reason(error));
      due.set(thread, Date.now() + 120000);
    } finally {
      reading.delete(thread);
      if (pending.delete(thread)) {
        due.delete(thread);
        review.delete(thread);
      } else if (
        !read.signal.aborted &&
        !sending.has(thread) &&
        !life.signal.aborted &&
        (due.get(thread) ?? 0) <= Date.now()
      )
        due.set(
          thread,
          Date.now() +
            ((fastUntil.get(thread) ?? 0) > Date.now() ? 3000 : 60000),
        );
    }
  }
  const bridge: ServerBridge = {
    threadStart: (p) => guarded(() => start(p.threadId, p.options.model)),
    threadResume: (p) =>
      guarded(() => start(p.threadId, p.options.model, p.providerThreadId)),
    async turnStart(p) {
      const thread = p.threadId;
      if (sending.has(thread))
        throw new Error("A message is already being delivered.");
      const send = new AbortController();
      sending.set(thread, send);
      try {
        await guarded(async () => {
          const { owner } = await access(thread);
          const saved = rooms.get(thread, owner);
          const b = saved?.binding;
          if (!b) throw new DotsError("No Dot is linked.");
          match(b, p.options.model, p.providerThreadId);
          const source = await deps.original(p, owner);
          function accepted() {
            host.emit(thread, [
              { kind: "input.accepted", clientRequestId: p.clientRequestId },
              { kind: "turn.open" },
              { kind: "turn.boundary", status: "completed" },
            ]);
            due.delete(thread);
          }
          if (!source) {
            accepted();
            return;
          }
          if (saved.syncing)
            throw new DotsError(
              "History is still syncing. Retry when it finishes.",
            );
          const { text, request } = source;
          const remote = await api(AbortSignal.any([life.signal, send.signal]));
          await remote.verify();
          await remote.check(b);
          await access(thread);
          remote.active.throwIfAborted();
          const token = rooms.token(thread, request);
          try {
            const id = await remote.send(b, text, token);
            rooms.record(thread, [id]);
          } catch (e) {
            if (remote.active.aborted || e instanceof DotsError) throw e;
            const found = await remote.history(b).catch(() => null);
            const recovered = found?.items.find(
              (m) => m.mine && m.request === token,
            );
            if (!recovered)
              throw new DotsError(
                "Delivery uncertain. Check recent messages before retrying.",
              );
            rooms.record(thread, [recovered.id]);
          }
          remote.active.throwIfAborted();
          accepted();
          review.delete(thread);
          deps.delivered(thread);
          fastUntil.set(thread, Date.now() + 90_000);
          refresh(thread);
        });
      } finally {
        sending.delete(thread);
      }
    },
    async threadStop({ threadId }) {
      sending.get(threadId)?.abort();
      return {};
    },
    dispose() {
      life.abort();
    },
  };
  return {
    bridge,
    poll,
    wake(thread: string, afterCall = false) {
      if (afterCall) fastUntil.set(thread, Date.now() + 90000);
      if (reading.has(thread)) pending.add(thread);
      review.delete(thread);
      due.delete(thread);
    },
    forget(thread: string) {
      pending.delete(thread);
      reading.get(thread)?.abort();
      sending.get(thread)?.abort();
      due.delete(thread);
      review.delete(thread);
      fastUntil.delete(thread);
    },
  };
}
