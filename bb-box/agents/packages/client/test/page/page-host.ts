// A host for the whole page (`createPage`): one private thread that says a
// secret, the two topics as handlers the test can drive, and every call it was sent.
import type { ChatMessage } from "@bb-box/agents-protocol";
import { Unreached } from "../../src/page/calls.ts";
import type { PageHost, TopicHandlers } from "../../src/page/host.ts";
import { emptyState, summaryOf, text, THREAD } from "./harness.ts";

export const SECRET = "the secret words of a private thread";

export function pageHost() {
  const sent: { op: string; input: Record<string, unknown> }[] = [];
  const topics = new Map<string, TopicHandlers>();
  let away = false;
  type LinkState = "connecting" | "live" | "reconnecting" | "signed-out";
  const linkListeners = new Set<(state: LinkState) => void>();
  let link: LinkState = "live";
  const backendListeners = new Set<(state: "running" | "stopped") => void>();
  let backendState: "running" | "stopped" = "running";
  const summary = summaryOf({ private: true });
  const said: ChatMessage = {
    id: "m1",
    clientId: "m1",
    role: "user",
    parts: [text(SECRET)],
    status: "done",
    createdAt: summary.createdAt,
  } as ChatMessage;
  const host: PageHost = {
    me: { id: "user_1", name: "Ada", email: "ada@example.com" },
    async call(op, input) {
      sent.push({ op, input: input as Record<string, unknown> });
      if (away) throw new Unreached(op, "Agents' server cannot be reached.");
      switch (op) {
        case "threads.list":
          return { threads: [summary] };
        case "threads.get":
          return summary;
        case "threads.state":
          return {
            ...emptyState(),
            messages: [said],
            at: { generation: "g1", seq: 1 },
          };
        default:
          return {};
      }
    },
    async subscribe(topic, key, handlers) {
      topics.set(`${topic}:${key}`, handlers);
      return () => void topics.delete(`${topic}:${key}`);
    },
    onBackend(listener) {
      backendListeners.add(listener);
      listener(backendState);
      return () => void backendListeners.delete(listener);
    },
    onState(listener) {
      linkListeners.add(listener);
      listener(link);
      return () => void linkListeners.delete(listener);
    },
  };
  return {
    host,
    sent,
    /** Calls of `op` sent so far. */
    sentOf: (op: string) => sent.filter((call) => call.op === op),
    topic: (topic: "member" | "thread", key = THREAD) =>
      topics.get(`${topic}:${key}`),
    away: (now: boolean) => void (away = now),
    /** The platform's word on the backend (app-kit's `onBackend`): it stopped, or runs again. */
    backend: (state: "running" | "stopped") => {
      backendState = state;
      away = state === "stopped";
      for (const listener of [...backendListeners]) listener(state);
    },
    /** The frame's link to the platform (app-kit's event connection) is now `state`. */
    link: (state: LinkState) => {
      link = state;
      for (const listener of [...linkListeners]) listener(state);
    },
  };
}
