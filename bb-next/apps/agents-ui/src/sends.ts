import { BbError } from "@bb-next/app-kit/frontend";
import type { Message } from "./api.ts";

export type Pending = {
  id: string;
  createId?: string;
  thread?: string;
  text: string;
  failure?: { message: string; retryable: boolean };
};

export function sendFailure(error: unknown): NonNullable<Pending["failure"]> {
  if (error instanceof BbError && error.name === "Unavailable") {
    return {
      message: "Couldn’t reach the platform. Try again when it reconnects.",
      retryable: true,
    };
  }
  if (error instanceof Error && error.name === "TimeoutError") {
    return { message: "The send timed out. Try again.", retryable: true };
  }
  if (error instanceof BbError && error.status >= 500 && error.status < 600) {
    return { message: "Couldn’t send your message. Try again.", retryable: true };
  }
  return {
    message: "This message wasn’t sent. Write a new message to try again.",
    retryable: false,
  };
}

export const blocksSend = (pending?: Pending) =>
  pending !== undefined && pending.failure?.retryable !== false;

// Request IDs are scoped to the member. A rejected reuse of an ID with different text
// must not be mistaken for acceptance if the earlier message is replayed.
export const acknowledges = (message: Message, pending: Pending, member: string) =>
  message.author.kind === "member" &&
  message.author.id === member &&
  message.thread === pending.thread &&
  message.requestId === pending.id &&
  message.text === pending.text;
