import { BbError } from "@bb-next/app-kit/frontend";
import { explain, isUnavailable, type Message } from "./api.ts";

export type Pending = {
  id: string;
  createId?: string;
  thread?: string;
  text: string;
  failure?: { message: string; retryable: boolean };
};

export const sendFailure = (error: unknown): NonNullable<Pending["failure"]> =>
  error instanceof BbError && error.name === "RequestIdReused"
    ? { message: "This message wasn’t sent. Write a new message to try again.", retryable: false }
    : isUnavailable(error)
      ? { message: "Couldn’t reach the platform. Try again when it reconnects.", retryable: true }
      : { message: explain(error, "Couldn’t send your message."), retryable: true };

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
