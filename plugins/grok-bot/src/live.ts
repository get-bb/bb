import { z } from "zod";
import type { Activity } from "../contract";
import type { Api, Binding } from "./api";

const maxFrame = 8 * 1024 * 1024;
const about = z.object({ agentId: z.string() });
const doing = z.object({
  kind: z.string().default(""),
  tool: z.string().default(""),
  detail: z.string().default(""),
});
const running = about.extend({
  isRunning: z.boolean().default(false),
  isComposingMessage: z.boolean().default(false),
  activity: doing.nullish().catch(null),
});
const thinking = "Thinking";
export function describe(state: z.infer<typeof running>) {
  const { activity } = state;
  const said =
    activity?.tool === "SetStatus"
      ? activity.detail
          .replace(/\s+/g, " ")
          .trim()
          .replace(/^is\s+/i, "")
      : "";
  if (said) {
    const label = said.charAt(0).toLocaleUpperCase() + said.slice(1);
    return label.length > 60 ? label.slice(0, 59).trimEnd() + "…" : label;
  }
  if (state.isComposingMessage) return "Typing";
  return activity?.kind === "tool" ? "Working" : thinking;
}
const frame = z.object({
  rows: about.optional(),
  cleared: about.optional(),
  cursorTooOld: about.optional(),
  agentState: z
    .object({
      live: z.array(running).default([]),
    })
    .optional(),
  turnFailed: about.extend({ summary: z.string().default("") }).optional(),
});
export type Frame = z.infer<typeof frame>;

export async function* frames(body: ReadableStream<Uint8Array>) {
  let buffer = Buffer.alloc(0);
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer = Buffer.concat([buffer, value]);
      while (buffer.length >= 5) {
        const size = buffer.readUInt32BE(1);
        if (size > maxFrame) throw new Error("Frame too large");
        if (buffer.length < size + 5) break;
        const flags = buffer[0];
        const text = buffer.subarray(5, size + 5).toString("utf8");
        buffer = buffer.subarray(size + 5);
        if (flags & 2) return;
        if (flags & 1) throw new Error("Compressed frame");
        const parsed = frame.safeParse(JSON.parse(text));
        if (parsed.success) yield parsed.data;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export type Target = { thread: string; binding: Binding; cursor: string };
export function createLive(deps: {
  api: () => Promise<Api>;
  targets: () => Target[];
  changed: (thread: string) => void;
  wake: (thread: string) => void;
}) {
  const working = new Map<
    string,
    { until: number; running: boolean; label: string }
  >();
  const failures = new Map<string, string>();
  let stream: { key: string; stop: AbortController } | undefined;
  let retry = 0;
  let failed = 0;

  function set(
    thread: string,
    running: boolean,
    until: number,
    label = thinking,
  ) {
    working.set(thread, { running, until, label });
    deps.changed(thread);
  }
  function clear(thread: string) {
    if (working.delete(thread)) deps.changed(thread);
  }
  function receive(targets: Target[], data: Frame) {
    const thread = (bot: string) =>
      targets.find((t) => t.binding.bot.id === bot)?.thread;
    for (const change of [data.rows, data.cleared, data.cursorTooOld]) {
      const id = change && thread(change.agentId);
      if (id) deps.wake(id);
    }
    for (const state of data.agentState?.live ?? []) {
      const id = thread(state.agentId);
      if (!id) continue;
      if (state.isRunning || state.isComposingMessage)
        set(id, true, Date.now() + 10 * 60_000, describe(state));
      else if (working.get(id)?.running) {
        clear(id);
        deps.wake(id);
      }
    }
    const lost = data.turnFailed && thread(data.turnFailed.agentId);
    if (lost) {
      failures.set(
        lost,
        data.turnFailed?.summary.trim().slice(0, 500) ||
          "Grok Bot could not finish this reply.",
      );
      working.delete(lost);
      deps.changed(lost);
    }
  }
  function stop() {
    stream?.stop.abort();
    stream = undefined;
    retry = 0;
    failed = 0;
    for (const id of [...working.keys()]) clear(id);
    failures.clear();
  }
  async function run(targets: Target[], own: { stop: AbortController }) {
    try {
      const remote = await deps.api();
      const body = await remote.watch(targets, own.stop.signal);
      for await (const data of frames(body)) {
        if (own.stop.signal.aborted) return;
        failed = 0;
        receive(targets, data);
      }
    } catch {
      failed++;
    } finally {
      if (stream === own) {
        stream = undefined;
        retry = Date.now() + Math.min(5000 * 2 ** failed, 300_000);
        for (const [id, state] of working) if (state.running) clear(id);
      }
    }
  }
  return {
    tick() {
      for (const [id, state] of working)
        if (state.until <= Date.now()) clear(id);
      const targets = deps.targets();
      const key = targets
        .map((t) => t.thread)
        .sort()
        .join();
      if (stream && stream.key !== key) {
        stream.stop.abort();
        stream = undefined;
        retry = 0;
      }
      if (!targets.length || stream || retry > Date.now()) return;
      const own = { key, stop: new AbortController() };
      stream = own;
      void run(targets, own);
    },
    status(thread: string): Activity | null {
      const message = failures.get(thread);
      if (message) return { kind: "failed", message };
      const state = working.get(thread);
      return state && state.until > Date.now()
        ? { kind: "working", label: state.label, until: state.until }
        : null;
    },
    delivered(thread: string) {
      failures.delete(thread);
      set(thread, working.get(thread)?.running ?? false, Date.now() + 90_000);
    },
    replied(thread: string) {
      const cleared = failures.delete(thread);
      if (!working.get(thread)?.running) clear(thread);
      if (cleared) deps.changed(thread);
    },
    forget(thread: string) {
      failures.delete(thread);
      clear(thread);
    },
    stop,
  };
}
