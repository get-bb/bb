// The composer's commands (`@do-code/client/threadCommands`): what each says to the gateway, held
// to snapshots taken while they were equal to what the front's Do Code commands (`planCommand`,
// `planLaunch`) said for the same; see docs/backend-for-front.md, "Messages, queue, steer, stop".
import type { MessageFile, MessageImage, ThreadSummary } from "@do-code/protocol";
import { describe, expect, it } from "vitest";
import {
  configuring,
  configuringMode,
  creating,
  launching,
  queue,
  sending,
  type Call,
  type Refusal,
} from "../src/threadCommands.ts";

const T = "thr_1";
const image: MessageImage = { mimeType: "image/png", data: "iVBORw0KGgo=" };
const file = {
  id: "upl_1",
  name: "notes.txt",
  mimeType: "text/plain",
  size: 12,
} as unknown as MessageFile;
const now = (model: string, thinking: string) =>
  ({ model, thinking }) as Pick<ThreadSummary, "model" | "thinking">;
type Case = { name: string; ours: () => Call[] | Call | Refusal };

const message = { threadId: T, messageId: "msg_1", text: "hello", requestId: "req_1" };

const cases: Case[] = [
  {
    name: "a message with no model chosen is one send",
    ours: () => sending({ ...message, delivery: "auto" }),
  },
  {
    name: "a message for the thread's own model asks no change",
    ours: () =>
      sending(
        { ...message, delivery: "auto", model: { model: "echo/echo-1", thinking: "high" } },
        now("echo/echo-1", "high"),
      ),
  },
  {
    name: "a message for the thread's model and no thinking said asks no change",
    ours: () =>
      sending(
        { ...message, delivery: "auto", model: { model: "echo/echo-1" } },
        now("echo/echo-1", "low"),
      ),
  },
  {
    name: "a message for another thinking configures the thread first",
    ours: () =>
      sending(
        { ...message, delivery: "auto", model: { model: "echo/echo-1", thinking: "high" } },
        now("echo/echo-1", "low"),
      ),
  },
  {
    name: "a message for another model configures the thread first",
    ours: () =>
      sending(
        { ...message, delivery: "auto", model: { model: "acme/thinker" } },
        now("echo/echo-1", "low"),
      ),
  },
  {
    name: "a message to a thread whose row is not held configures it",
    ours: () =>
      sending({
        ...message,
        delivery: "auto",
        model: { model: "echo/echo-1", thinking: "medium" },
      }),
  },
  {
    name: "a steer",
    ours: () => sending({ ...message, delivery: "steer" }),
  },
  {
    name: "a queued message",
    ours: () => sending({ ...message, delivery: "queue" }),
  },
  {
    name: "a message with pictures and files",
    ours: () => sending({ ...message, delivery: "auto", images: [image], files: [file] }),
  },
  {
    name: "a message with empty lists of pictures and files names none",
    ours: () => sending({ ...message, delivery: "auto", images: [], files: [] }),
  },
  {
    name: "Implement: a message that carries out a plan",
    ours: () => sending({ ...message, delivery: "auto", planId: "plan_1" }),
  },
  {
    name: "a message of blanks is refused",
    ours: () => sending({ ...message, text: "  ", delivery: "auto" }),
  },
  {
    name: "a new thread for Implement in a new thread",
    ours: () =>
      creating({
        threadId: "thr_new",
        requestId: "req_1",
        model: { model: "acme/thinker", thinking: "high" },
        interactionMode: "default",
      }),
  },
  {
    name: "a launch: the thread, then its first message",
    ours: () =>
      launching({
        threadId: "thr_new",
        requestId: "req_1",
        model: { model: "echo/echo-1", thinking: "low" },
        interactionMode: "plan",
        first: { messageId: "msg_1", text: "hello" },
      }),
  },
  {
    name: "a launch with pictures, files and where its sender would have it work",
    ours: () =>
      launching({
        threadId: "thr_new",
        requestId: "req_1",
        model: { model: "echo/echo-1" },
        interactionMode: "default",
        first: {
          messageId: "msg_1",
          text: "look",
          images: [image],
          files: [file],
          where: { repository: "acme/app" },
        },
      }),
  },
  {
    name: "a launch whose first message is blank is refused",
    ours: () =>
      launching({
        threadId: "thr_new",
        requestId: "req_1",
        model: { model: "echo/echo-1" },
        first: { messageId: "msg_1", text: " " },
      }),
  },
  {
    name: "a model and thinking chosen for the thread",
    ours: () => configuring(T, { model: "acme/thinker", thinking: "xhigh" }),
  },
  {
    name: "a model chosen with no thinking",
    ours: () => configuring(T, { model: "acme/thinker" }),
  },
  {
    name: "the thread made to plan",
    ours: () => configuringMode(T, "plan"),
  },
  {
    name: "a queued message's words changed",
    ours: () => queue.edit(T, "msg_q", "better words"),
  },
  {
    name: "a queued message's words emptied is refused",
    ours: () => queue.edit(T, "msg_q", " "),
  },
  {
    name: "a queued message taken out",
    ours: () => queue.remove(T, "msg_q"),
  },
  {
    name: "a queued message moved before another",
    ours: () => queue.reorder(T, "msg_q", "msg_r"),
  },
  {
    name: "a queued message moved last",
    ours: () => queue.reorder(T, "msg_q", null),
  },
  {
    name: "a queued message sent now",
    ours: () => queue.promote(T, "msg_q"),
  },
  {
    name: "a held queue let go",
    ours: () => queue.resume(T),
  },
];

describe("the composer's commands", () => {
  it.each(cases.map((one) => [one.name, one] as const))("%s", (_name, one) => {
    expect(one.ours()).toMatchSnapshot();
  });
});
