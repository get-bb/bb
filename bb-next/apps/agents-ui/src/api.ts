import type { AgentsApi } from "@bb-next/agents/api";
import type { EventOf, OutputOf } from "@bb-next/app-kit";
import { BbError, type Client } from "@bb-next/app-kit/frontend";

export const apiName = "app.bb.agents";
export const pageSize = 50;
export type Agents = Client<AgentsApi>;
export type Thread = OutputOf<AgentsApi, "threads.get">;
export type Message = OutputOf<AgentsApi, "messages.send">["message"];
export type ThreadEvent = EventOf<AgentsApi, "thread">;

export const titleOf = (thread: Thread) => thread.title || "Untitled thread";
export const requestId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

export const isUnavailable = (error: unknown) =>
  error instanceof BbError && error.name === "Unavailable" && error.from === "platform";

export function explain(error: unknown, fallback: string) {
  if (!(error instanceof BbError)) return fallback;
  if (error.name === "Unauthenticated") return "You are signed out.";
  if (error.name === "UnknownThread") return "This thread couldn’t be found.";
  return error.message;
}
