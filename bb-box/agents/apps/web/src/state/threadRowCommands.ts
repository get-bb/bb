// agents: what a person does to a thread from its row (and the same from a thread's view):
// the gateway's `threads.*` operations, called by the page's rows (`ThreadRows.act`), with what
// each will change shown on the row at once. docs/backend-for-front.md, "Threads and their
// shelves", has the table of commands and operations.
import type { RowChange } from "@bb-box/agents-client/threadRows";
import type { ThreadSummary, ThreadViewer } from "@bb-box/agents-protocol";
import type { AtomCommand, AtomCommandResult } from "~/model/state/atomCommand";
import type { ThreadId } from "@bb-box/agents-shared/types";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";

import { threadRowsStore } from "./threadRows";

type ThreadInput = { readonly threadId: ThreadId };
type Planned =
  | {
      readonly op: string;
      readonly input?: Record<string, unknown>;
      readonly change?: RowChange;
    }
  | { readonly reject: string };

const failed = (error: unknown): AtomCommandResult<void, Error> =>
  AsyncResult.failure(
    Cause.fail(error instanceof Error ? error : new Error(String(error))),
  );

function rowCommand<Input extends ThreadInput>(
  label: string,
  plan: (input: Input, now: number) => Planned,
): AtomCommand<Input, void, Error> {
  return {
    label,
    run: async (_registry, input) => {
      const rows = await threadRowsStore();
      if (rows === undefined)
        return failed(new Error("You are signed out. Sign in again."));
      const planned = plan(input, Date.now());
      if ("reject" in planned) return failed(new Error(planned.reject));
      try {
        await rows.act(
          input.threadId,
          planned.op,
          planned.input ?? {},
          planned.change,
        );
        return AsyncResult.success(undefined);
      } catch (error) {
        return failed(error);
      }
    },
  };
}

/** The person's own row of the thread, with these changes. */
const withViewer = (
  summary: ThreadSummary,
  change: Partial<ThreadViewer>,
  thread: Partial<ThreadSummary> = {},
): ThreadSummary => {
  const viewer: ThreadViewer = summary.viewer ?? {
    role: null,
    inboxAt: null,
    pinnedAt: summary.pinnedAt ?? null,
    pinOrderKey: null,
    activeOrderKey: null,
    snoozedUntil: null,
    snoozedAt: null,
    lastSnoozeWakeAt: null,
    settledAt: null,
    unsettledAt: null,
    visitedAt: null,
  };
  return { ...summary, ...thread, viewer: { ...viewer, ...change } };
};

/** A thread that waits on the person, or is at work: settling or snoozing it waits for the server. */
const waitsOrWorks = (summary: ThreadSummary) =>
  (summary.facts?.pending ?? null) !== null ||
  summary.facts?.latestRun?.status === "running" ||
  summary.status === "working" ||
  summary.status === "waiting";
const withoutPending = (summary: ThreadSummary): Partial<ThreadSummary> =>
  summary.facts === undefined
    ? {}
    : { facts: { ...summary.facts, pending: null } };

export const archive = rowCommand("agents:thread:archive", () => ({
  op: "threads.archive",
}));
export const unarchive = rowCommand("agents:thread:unarchive", () => ({
  op: "threads.unarchive",
}));
export const deleteThread = rowCommand("agents:thread:delete", () => ({
  op: "threads.delete",
}));

export const settle = rowCommand("agents:thread:settle", (_input, now) => ({
  op: "threads.settle",
  input: { settled: true },
  change: (summary) =>
    waitsOrWorks(summary)
      ? summary
      : withViewer(
          summary,
          {
            settledAt: summary.viewer?.settledAt ?? now,
            unsettledAt: null,
            activeOrderKey: null,
            pinnedAt: null,
            pinOrderKey: null,
            snoozedAt: null,
            snoozedUntil: null,
          },
          { pinnedAt: null, ...withoutPending(summary) },
        ),
}));

export const unsettle = rowCommand<ThreadInput & { readonly reason: "user" }>(
  "agents:thread:unsettle",
  (_input, now) => ({
    op: "threads.settle",
    input: { settled: false },
    change: (summary) =>
      withViewer(
        summary,
        { settledAt: null, unsettledAt: summary.viewer?.unsettledAt ?? now },
        { settledAt: null, settledBy: null },
      ),
  }),
);

export const snooze = rowCommand<
  ThreadInput & { readonly snoozedUntil: string }
>("agents:thread:snooze", (input, now) => {
  const until = Date.parse(input.snoozedUntil);
  if (Number.isNaN(until))
    return { reject: "That is not a time to snooze until." };
  return {
    op: "threads.snooze",
    input: { until },
    change: (summary) =>
      (summary.facts?.pending ?? null) !== null || !(until > now)
        ? summary
        : withViewer(
            summary,
            { snoozedUntil: until, snoozedAt: now },
            withoutPending(summary),
          ),
  };
});

export const unsnooze = rowCommand<ThreadInput & { readonly reason: "user" }>(
  "agents:thread:unsnooze",
  () => ({
    op: "threads.snooze",
    input: { until: null },
    change: (summary) =>
      withViewer(summary, { snoozedUntil: null, snoozedAt: null }),
  }),
);

export const setAutoSettle = rowCommand<
  ThreadInput & { readonly enabled: boolean }
>("agents:thread:set-auto-settle", (input, now) => ({
  op: "threads.setAutoSettle",
  input: { enabled: input.enabled },
  change: (summary) => ({
    ...summary,
    autoSettleDisabledAt: input.enabled
      ? null
      : (summary.autoSettleDisabledAt ?? now),
  }),
}));

export const pin = rowCommand<ThreadInput & { readonly orderKey?: string }>(
  "agents:thread:pin",
  (input, now) => ({
    op: "threads.pin",
    input: {
      pinned: true,
      ...(input.orderKey === undefined ? {} : { orderKey: input.orderKey }),
    },
    change: (summary) => {
      const pinnedAt = summary.viewer?.pinnedAt ?? summary.pinnedAt ?? null;
      // A pin brings a thread back from settled and from snoozed.
      const settled =
        summary.settledAt !== null ||
        (summary.viewer?.settledAt ?? null) !== null;
      return withViewer(
        summary,
        {
          pinnedAt: pinnedAt ?? now,
          pinOrderKey:
            pinnedAt === null
              ? (input.orderKey ?? null)
              : (summary.viewer?.pinOrderKey ?? null),
          ...(settled ? { settledAt: null, unsettledAt: now } : {}),
          snoozedUntil: null,
          snoozedAt: null,
        },
        {
          pinnedAt: pinnedAt ?? now,
          ...(settled ? { settledAt: null, settledBy: null } : {}),
        },
      );
    },
  }),
);

export const unpin = rowCommand("agents:thread:unpin", () => ({
  op: "threads.pin",
  input: { pinned: false },
  change: (summary) =>
    withViewer(
      summary,
      { pinnedAt: null, pinOrderKey: null },
      { pinnedAt: null },
    ),
}));

export const reorderPin = rowCommand<
  ThreadInput & { readonly orderKey: string }
>("agents:thread:reorder-pin", (input) => ({
  op: "threads.reorder",
  input: { shelf: "pinned", orderKey: input.orderKey },
  change: (summary) => withViewer(summary, { pinOrderKey: input.orderKey }),
}));

export const reorderActive = rowCommand<
  ThreadInput & { readonly orderKey: string }
>("agents:thread:reorder-active", (input) => ({
  op: "threads.reorder",
  input: { shelf: "active", orderKey: input.orderKey },
  change: (summary) => withViewer(summary, { activeOrderKey: input.orderKey }),
}));

/** Seen as of a time; the server never moves a look back. */
export const visit = rowCommand<ThreadInput & { readonly visitedAt: string }>(
  "agents:thread:visit",
  (input) => {
    const at = Date.parse(input.visitedAt);
    if (Number.isNaN(at)) return { reject: "That is not a time." };
    return { op: "threads.visit", input: { at } };
  },
);

/** A new title, or ("Regenerate title") one a small model writes again from what was said. */
export const rename = rowCommand<
  ThreadInput & { readonly title?: string; readonly regenerateTitle?: boolean }
>("agents:thread:rename", (input) =>
  input.regenerateTitle === true
    ? { op: "threads.update", input: { retitle: true } }
    : input.title === undefined
      ? { reject: "Only a thread's title can be changed here." }
      : { op: "threads.update", input: { title: input.title } },
);
