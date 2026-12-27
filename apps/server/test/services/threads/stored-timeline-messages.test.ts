import {
  getLatestThreadSequence,
  getThread,
  insertEvents,
  setExperiments,
} from "@bb/db";
import { turnScope } from "@bb/domain";
import type {
  ThreadMessageResponse,
  TimelineConversationRow,
  TimelineRow,
} from "@bb/server-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../../src/errors.js";
import {
  listStoredConversationOutline,
  readStoredThreadMessage,
} from "../../../src/services/threads/stored-timeline-messages.js";
import { createStoredTimelines } from "../../../src/services/threads/stored-timelines.js";
import type { TimelineRowSource } from "../../../src/services/threads/timeline-row-source.js";
import {
  getThreadMessage,
  toConversationOutlineItem,
  type ThreadMessageSelection,
} from "../../../src/services/threads/timeline.js";
import { withTestHarness } from "../../helpers/test-app.js";
import {
  APP_SURFACE,
  buildUncachedFullTimeline,
  createRng,
  createThreadLog,
  INTERLEAVED_EVENT_LOG,
  MIXED_EVENT_LOG,
} from "./timeline-guard-harness.js";

function answerOf(
  read: () => ThreadMessageResponse,
): ThreadMessageResponse | { message: string; status: number } {
  try {
    return read();
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    return { message: error.message, status: error.status };
  }
}

function conversationRows(
  rows: readonly TimelineRow[],
): TimelineConversationRow[] {
  return rows.flatMap((row) => {
    if (row.kind === "conversation") return [row];
    return row.kind === "turn" ? conversationRows(row.children ?? []) : [];
  });
}

describe("messages of a kept timeline", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    { seed: 501, shape: MIXED_EVENT_LOG },
    { seed: 502, shape: { ...INTERLEAVED_EVENT_LOG, steerWeight: 4 } },
    { seed: 503, shape: MIXED_EVENT_LOG },
    { seed: 504, shape: { ...INTERLEAVED_EVENT_LOG, steerWeight: 4 } },
  ])(
    "seed $seed: lookups and the outline answer what a rebuild answers",
    async ({ seed, shape }) => {
      await withTestHarness({}, async (harness) => {
        setExperiments(harness.db, { storedTimeline: true });
        const rng = createRng(seed);
        const log = createThreadLog({
          harness,
          providerId: "codex",
          rng,
          shape,
        });
        const options = {
          completedTurnDisplay: "collapse",
          includeClearedContextHistory: false,
          maxSeq: Number.MAX_SAFE_INTEGER,
          providerDisplayName: "Codex",
        } as const;
        let found = 0;
        let missing = 0;
        let steersFound = 0;
        for (let round = 0; round < 30; round += 1) {
          if (rng() < 0.3) log.finishOpenWork();
          else for (let step = 0; step < 8; step += 1) log.step();
          if (rng() < 0.1) log.editLatestMessage();
          const thread = getThread(harness.db, log.threadId);
          if (thread === null) throw new Error("the thread went missing");
          const { storedTimelines } = harness.deps;
          const followed = storedTimelines.read(thread);
          if (followed === null) throw new Error("no kept timeline");
          const sources: TimelineRowSource[] = [followed];
          if (thread.status === "idle") {
            await storedTimelines.whenIdle();
            const saved = createStoredTimelines(harness.deps).read(thread);
            if (saved === null) throw new Error("nothing saved");
            sources.push(saved);
          }
          const shown = buildUncachedFullTimeline(
            harness,
            thread.id,
            APP_SURFACE,
          );
          const outline = [...shown.rows, ...shown.pendingSteers].flatMap(
            (row) => toConversationOutlineItem(row) ?? [],
          );
          const nested = buildUncachedFullTimeline(harness, thread.id, {
            ...APP_SURFACE,
            deferContent: false,
            includeNestedRows: true,
          });
          const messages = conversationRows([
            ...nested.rows,
            ...nested.pendingSteers,
          ]);
          const steers = followed.liveStatus.pendingSteers.map(
            ({ messageSeq }) => messageSeq,
          );
          const wanted = [
            ...outline
              .map(({ messageSeq }) => messageSeq)
              .filter(() => rng() < 0.4),
            ...steers,
            Math.ceil(rng() * followed.maxSequence),
            followed.maxSequence + 1,
          ];
          for (const source of sources) {
            expect(listStoredConversationOutline(source)).toEqual(outline);
            for (const seq of wanted) {
              const selection: ThreadMessageSelection = {
                seq,
                before: Math.floor(rng() * 4),
                after: Math.floor(rng() * 4),
              };
              const answer = answerOf(() =>
                readStoredThreadMessage(source, thread.id, selection),
              );
              const rebuilt = answerOf(() =>
                getThreadMessage(harness.db, thread, {
                  ...options,
                  ...selection,
                }),
              );
              if ("status" in answer) {
                missing += 1;
                expect(answer).toEqual(rebuilt);
              } else {
                found += 1;
                expect(rebuilt).toMatchObject({ message: answer.message });
                const index = messages.findIndex(
                  ({ messageSeq }) => messageSeq === seq,
                );
                expect(answer).toEqual({
                  message: messages[index],
                  before: messages.slice(
                    Math.max(0, index - selection.before),
                    index,
                  ),
                  after: messages.slice(index + 1, index + 1 + selection.after),
                });
              }
              if (steers.includes(seq)) steersFound += 1;
            }
          }
        }
        expect(found).toBeGreaterThan(20);
        expect(missing).toBeGreaterThan(5);
        expect(steersFound).toBeGreaterThan(0);
      });
    },
    60_000,
  );

  it("serves both routes from kept rows", async () => {
    await withTestHarness({}, async (harness) => {
      setExperiments(harness.db, { storedTimeline: true });
      const log = createThreadLog({
        harness,
        providerId: "codex",
        rng: createRng(505),
        shape: MIXED_EVENT_LOG,
      });
      for (let step = 0; step < 40; step += 1) log.step();
      log.finishOpenWork();
      const get = async (path: string): Promise<unknown> => {
        const response = await harness.app.request(
          `/api/v1/threads/${log.threadId}/${path}`,
        );
        return { body: await response.json(), status: response.status };
      };
      const providerInputSequence =
        getLatestThreadSequence(harness.db, { threadId: log.threadId }) + 1;
      insertEvents(harness.db, harness.hub, [
        {
          data: JSON.stringify({
            item: {
              content: [{ text: "From the provider", type: "text" }],
              id: "provider-input-1",
              type: "userMessage",
            },
          }),
          itemId: "provider-input-1",
          itemKind: "userMessage",
          parentToolCallId: null,
          providerThreadId: "provider-1",
          scope: turnScope("turn-1"),
          sequence: providerInputSequence,
          threadId: log.threadId,
          type: "item/completed",
        },
      ]);
      expect(await get("timeline")).toMatchObject({
        body: {
          rows: expect.arrayContaining([
            expect.objectContaining({ text: "From the provider" }),
          ]),
        },
      });
      const paths = ["messages/1?after=3", "messages/2"];
      const providerInput = `messages/${providerInputSequence}`;
      const rebuilt = async () => {
        setExperiments(harness.db, { storedTimeline: false });
        const answers = await Promise.all([...paths, providerInput].map(get));
        setExperiments(harness.db, { storedTimeline: true });
        return answers;
      };
      const kept = await Promise.all(paths.map(get));
      const outline = await get("conversation-outline");
      expect(await get(providerInput)).toMatchObject({ status: 404 });
      expect(outline).toMatchObject({
        body: { items: expect.arrayContaining([expect.anything()]) },
      });
      expect(JSON.stringify(outline)).not.toContain("From the provider");
      expect(await rebuilt()).toMatchObject([...kept, { status: 404 }]);

      await get(providerInput);
      await harness.deps.storedTimelines.whenIdle();
      harness.db.$client
        .prepare("DELETE FROM events WHERE thread_id = ? AND sequence < 3")
        .run(log.threadId);
      expect(await Promise.all(paths.map(get))).toEqual(kept);
      expect(await get("conversation-outline")).toEqual(outline);
      expect((await rebuilt()).slice(0, 2)).not.toEqual(kept);
    });
  });
});
