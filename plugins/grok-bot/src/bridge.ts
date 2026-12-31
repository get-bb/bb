import type {
  ServerBridge,
  ServerBridgeHost,
  ServerBridgeTurnStartParams,
} from "@get-bb/plugin";
import type { Api, Binding } from "./api";
import { GrokBotError, reason } from "./errors";
import type { Rooms } from "./store";

type Access = { owner: string; idle: boolean };
export type Dependencies = {
  rooms: Rooms;
  access: (thread: string) => Promise<Access>;
  original: (
    p: ServerBridgeTurnStartParams,
  ) => Promise<{ text: string; request: string } | null>;
  api: (signal: AbortSignal) => Promise<Api>;
  claim: (thread: string, owner: string) => Promise<void>;
  report: (thread: string, error: string | null) => void;
  refresh: (thread: string) => void;
  delivered: (thread: string) => void;
  replied: (thread: string) => void;
};
export const defaultModel = {
  id: "grok-bot-auto",
  displayName: "Grok Bot",
  description: "Managed by the linked bot.",
  supportedReasoningEfforts: [
    { reasoningEffort: "medium", description: "Managed by your bot" },
  ],
  defaultReasoningEffort: "medium",
  isDefault: true,
} as const;

function match(b: Binding, model?: string, bot?: string) {
  if ((model && model !== defaultModel.id) || (bot && bot !== b.bot.id))
    throw new GrokBotError("This thread is linked to a different bot.");
}

export function createBridge(host: ServerBridgeHost, deps: Dependencies) {
  const { rooms, access, api } = deps;
  const life = new AbortController();
  const sending = new Map<string, AbortController>();
  const reading = new Map<string, AbortController>();
  const due = new Map<string, number>();
  const pending = new Set<string>();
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
      throw new GrokBotError(
        "Choose a bot in Settings → Plugins → Grok Bot first.",
      );
    match(saved.binding, model, resume);
    return { providerThreadId: saved.binding.bot.id };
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
      const page =
        saved.syncing || cursor === null
          ? await remote.archive(b)
          : await remote.changes(b, cursor);
      for (const m of page.items)
        if (m.nonce && rooms.sent(thread, m.nonce))
          rooms.adopt(thread, m.nonce, m.id);
      const messages = page.items.filter(
        (m) =>
          !rooms.seen(thread, m.id) &&
          !(m.nonce && rooms.sent(thread, m.nonce)),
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
            continue;
          }
          const key = { providerItemId: "grok-bot:" + m.id };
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
        else if (Date.now() - last.at < 90_000) {
          fastUntil.set(thread, Date.now() + 90_000);
          deps.delivered(thread);
        }
      }
      const changed = rooms.updateMetadata(thread, page.items);
      if (saved.syncing || cursor !== page.cursor) {
        rooms.advance(thread, page.cursor);
        if (page.more) pending.add(thread);
      }
      if (changed || messages.length || saved.syncing) deps.refresh(thread);
      deps.report(thread, null);
    } catch (error) {
      if (read.signal.aborted || life.signal.aborted) return;
      deps.report(thread, reason(error));
      due.set(thread, Date.now() + 120_000);
    } finally {
      reading.delete(thread);
      if (pending.delete(thread)) due.delete(thread);
      else if (
        !read.signal.aborted &&
        !sending.has(thread) &&
        !life.signal.aborted &&
        (due.get(thread) ?? 0) <= Date.now()
      )
        due.set(
          thread,
          Date.now() +
            ((fastUntil.get(thread) ?? 0) > Date.now() ? 3000 : 60_000),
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
          if (!saved) throw new GrokBotError("No bot is linked.");
          const b = saved.binding;
          match(b, p.options.model, p.providerThreadId);
          const source = await deps.original(p);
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
            throw new GrokBotError(
              "History is still syncing. Retry when it finishes.",
            );
          const remote = await api(AbortSignal.any([life.signal, send.signal]));
          await access(thread);
          remote.active.throwIfAborted();
          const token = rooms.token(thread, source.request);
          try {
            await remote.send(b, source.text, token);
          } catch (e) {
            if (remote.active.aborted || e instanceof GrokBotError) throw e;
            if (!(await remote.delivered(b, token).catch(() => false)))
              throw new GrokBotError(
                "Delivery uncertain. Retrying is safe: Grok Bot ignores duplicates.",
              );
          }
          remote.active.throwIfAborted();
          rooms.recordSent(thread, token);
          accepted();
          deps.delivered(thread);
          fastUntil.set(thread, Date.now() + 90_000);
          deps.refresh(thread);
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
    wake(thread: string) {
      if (reading.has(thread)) pending.add(thread);
      due.delete(thread);
    },
    forget(thread: string) {
      pending.delete(thread);
      reading.get(thread)?.abort();
      sending.get(thread)?.abort();
      due.delete(thread);
      fastUntil.delete(thread);
    },
  };
}
