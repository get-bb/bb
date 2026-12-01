import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { PLUGIN_INTERACTION_MAX_TITLE_LENGTH } from "@get-bb/plugin-sdk/provider-bridge";
import {
  CODEX_ASYNC_QUESTION_EXTENSION_KIND,
  codexAsyncQuestionStateSchema,
  type CodexAsyncQuestionState,
} from "./extension-kinds.js";
import {
  CODEX_ASYNC_QUESTION_RENDERER_ID,
  asyncQuestionResponseSchema,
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

export function registerAsyncQuestions(bb: BbPluginApi): void {
  const threadWork = new Map<string, Promise<void>>();

  function enqueue(threadId: string, work: () => Promise<void>): void {
    const next = (threadWork.get(threadId) ?? Promise.resolve())
      .then(work)
      .catch((error: unknown) => {
        bb.log.warn(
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
      (await bb.storage.kv.get<number>(cursorKey(threadId))) ?? 0;
    let cursor = storedCursor;
    const questions: CodexAsyncQuestionState[] = [];
    for (;;) {
      const page = await bb.sdk.threads.events.list({
        threadId,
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
      await bb.storage.kv.set(cursorKey(threadId), cursor);
    }
    return questions;
  }

  async function ask(
    threadId: string,
    state: CodexAsyncQuestionState,
  ): Promise<void> {
    const result = await bb.ui.requestInput({
      threadId,
      rendererId: CODEX_ASYNC_QUESTION_RENDERER_ID,
      title: truncateCodePoints(
        state.questions.length === 1
          ? state.questions[0].title
          : `${state.questions.length} questions`,
        PLUGIN_INTERACTION_MAX_TITLE_LENGTH,
      ),
      payload: { questions: state.questions },
      timeoutMs: QUESTION_TIMEOUT_MS,
      presentation: {
        label: { pending: "Asking a question", completed: "Asked a question" },
        icon: { glyph: "MessageQuestion" },
      },
      describeSubmission: () => ({ title: "Answered" }),
    });
    if (result.outcome !== "submitted") return;
    const response = asyncQuestionResponseSchema.parse(result.value);
    await bb.sdk.threads.send({
      threadId,
      mode: "auto",
      input: [
        {
          type: "text",
          text: formatAsyncQuestionAnswer(state.questions, response),
          mentions: [],
        },
      ],
    });
  }

  bb.events.on("experimental_thread.events", ({ thread }) => {
    if (thread.providerId !== CODEX_PROVIDER_ID) return;
    enqueue(thread.id, async () => {
      for (const state of await readNewQuestions(thread.id)) {
        void ask(thread.id, state).catch((error: unknown) => {
          bb.log.warn(
            `async question handling failed for thread ${thread.id}: ${errorMessage(error)}`,
          );
        });
      }
    });
  });

  bb.events.on("thread.deleted", ({ thread }) => {
    void bb.storage.kv.delete(cursorKey(thread.id));
  });
}
