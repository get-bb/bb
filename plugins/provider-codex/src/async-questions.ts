import type { Interactions, People, Storage, Threads } from "@get-bb/plugin";
import type { ServerContext } from "@get-bb/plugin/server";
import { PLUGIN_INTERACTION_MAX_TITLE_LENGTH } from "@get-bb/plugin/provider-bridge";
import {
  CODEX_ASYNC_QUESTION_EXTENSION_KIND,
  codexAsyncQuestionStateSchema,
  type CodexAsyncQuestionState,
} from "./extension-kinds.js";
import {
  asyncQuestion,
  formatAsyncQuestionAnswer,
} from "./async-question-form.js";
import { truncateCodePoints } from "./mcp-elicitation-permission.js";

const CODEX_PROVIDER_ID = "codex";
const QUESTION_TIMEOUT_MS = 60 * 60 * 1000;
const EVENT_PAGE_SIZE = 100;

function cursorKey(threadId: string): string {
  return `async-question-cursor:${threadId}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function registerAsyncQuestions(
  ctx: ServerContext<
    readonly [
      typeof Interactions,
      typeof People,
      typeof Storage,
      typeof Threads,
    ]
  >,
): void {
  const threadWork = new Map<string, Promise<void>>();

  function enqueue(threadId: string, work: () => Promise<void>): void {
    const next = (threadWork.get(threadId) ?? Promise.resolve())
      .then(work)
      .catch((error: unknown) => {
        ctx.log.warn(
          `async question handling failed for thread ${threadId}: ${errorMessage(error)}`,
        );
      });
    threadWork.set(threadId, next);
    void next.then(() => {
      if (threadWork.get(threadId) === next) threadWork.delete(threadId);
    });
  }

  async function readNewQuestions(
    threadId: string,
  ): Promise<CodexAsyncQuestionState[]> {
    const storedCursor =
      (await ctx.storage.kv.get<number>(cursorKey(threadId))) ?? 0;
    let cursor = storedCursor;
    const questions: CodexAsyncQuestionState[] = [];
    for (;;) {
      const page = await ctx.threads.events.list(threadId, {
        afterSeq: String(cursor),
        order: "asc",
        limit: String(EVENT_PAGE_SIZE),
        types: ["thread/extensionState/updated"],
      });
      for (const row of page) {
        cursor = Math.max(cursor, row.seq);
        if (
          row.type !== "thread/extensionState/updated" ||
          row.data.kind !== CODEX_ASYNC_QUESTION_EXTENSION_KIND
        )
          continue;
        const state = codexAsyncQuestionStateSchema.safeParse(row.data.payload);
        if (state.success) questions.push(state.data);
      }
      if (page.length < EVENT_PAGE_SIZE) break;
    }
    if (cursor > storedCursor) {
      await ctx.storage.kv.set(cursorKey(threadId), cursor);
    }
    return questions;
  }

  async function ask(
    threadId: string,
    state: CodexAsyncQuestionState,
  ): Promise<void> {
    const result = await ctx.interactions.request(
      asyncQuestion,
      { questions: state.questions },
      {
        threadId,
        title: truncateCodePoints(
          state.questions.length === 1
            ? state.questions[0].title
            : `${state.questions.length} questions`,
          PLUGIN_INTERACTION_MAX_TITLE_LENGTH,
        ),
        timeoutMs: QUESTION_TIMEOUT_MS,
        presentation: {
          label: {
            pending: "Asking a question",
            completed: "Asked a question",
          },
          icon: { glyph: "MessageQuestion" },
        },
        describeSubmission: () => ({ title: "Answered" }),
      },
    );
    if (result.outcome !== "submitted") return;
    const send = () =>
      ctx.threads.send(threadId, [
        {
          type: "text",
          text: formatAsyncQuestionAnswer(state.questions, result.value),
          mentions: [],
        },
      ]);
    await (result.personId === undefined
      ? send()
      : ctx.people.actAs(result.personId, send));
  }

  ctx.on("threads/appended", ({ thread }) => {
    if (thread.providerId !== CODEX_PROVIDER_ID) return;
    enqueue(thread.id, async () => {
      for (const state of await readNewQuestions(thread.id)) {
        void ask(thread.id, state).catch((error: unknown) => {
          ctx.log.warn(
            `async question handling failed for thread ${thread.id}: ${errorMessage(error)}`,
          );
        });
      }
    });
  });

  ctx.on("threads/deleted", ({ thread }) => {
    void ctx.storage.kv.delete(cursorKey(thread.id));
  });
}
