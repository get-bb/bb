import type {
  PluginAgentToolResult,
  PluginInteractionCancelReason,
} from "@get-bb/plugin-sdk";
import {
  ASK_USER_QUESTION_RENDERER_ID,
  interactionResponseSchema,
  toolInputSchema,
} from "./contracts.js";
import { TOOL_DESCRIPTION, buildTimeoutMessage } from "./tool-definition.js";
import {
  assertInteractionPayloadFits,
  buildInteractionPayload,
  buildInteractionTitle,
  buildToolResult,
  describeAnswers,
  validateToolInput,
} from "./translate.js";

import {
  agents,
  settings,
  definePlugin,
  legacy,
} from "@get-bb/plugin-sdk/next";
export const TOOL_NAME = "AskUserQuestion";

const QUESTION_TIMEOUT_OPTIONS = new Map([
  ["30 minutes", 30 * 60 * 1000],
  ["1 hour", 60 * 60 * 1000],
  ["4 hours", 4 * 60 * 60 * 1000],
  ["8 hours", 8 * 60 * 60 * 1000],
  ["24 hours", 24 * 60 * 60 * 1000],
  ["3 days", 3 * 24 * 60 * 60 * 1000],
  ["7 days", 7 * 24 * 60 * 60 * 1000],
]);

function questionTimeoutMs(value: string): number {
  const timeoutMs = QUESTION_TIMEOUT_OPTIONS.get(value);
  if (timeoutMs === undefined) {
    throw new Error(`Unsupported question timeout: ${value}`);
  }
  return timeoutMs;
}

function cancelledMessage(
  reason: PluginInteractionCancelReason,
  askedAt: number,
): string {
  switch (reason) {
    case "user":
      return "The user dismissed the question without answering. Proceed with your best judgement, or ask again in your reply.";
    case "timeout":
      return buildTimeoutMessage(Date.now() - askedAt);
    case "request-aborted":
    case "thread-stopped":
    case "thread-deleted":
    case "plugin-disposed":
    case "server-restarted":
      return `The question closed before the user answered (${reason}); the user has not responded. Ask again in your reply if you still need the answer.`;
  }
}

function errorResult(message: string): PluginAgentToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

export default definePlugin({
  inject: { agents, settings, legacy },
  apply(ctx) {
    const settings = ctx.settings.define({
      questionTimeout: {
        type: "select",
        label: "Question timeout",
        description:
          "How long a question card stays open waiting for your answer.",
        options: [...QUESTION_TIMEOUT_OPTIONS.keys()],
        default: "30 minutes",
      },
    });

    ctx.agents.tool({
      name: TOOL_NAME,
      description: TOOL_DESCRIPTION,
      alwaysListed: true,
      presentation: {
        label: { pending: "Asking a question", completed: "Asked a question" },
        icon: { glyph: "MessageQuestion" },
        suppress: true,
      },
      input: toolInputSchema,
      async execute(input, call) {
        const invalid = validateToolInput(input);
        if (invalid !== null) return errorResult(invalid);

        const payload = buildInteractionPayload(input);
        try {
          assertInteractionPayloadFits(payload);
        } catch (error) {
          return errorResult(
            error instanceof Error ? error.message : String(error),
          );
        }

        const { questionTimeout } = await settings.get();
        const askedAt = Date.now();
        let result;
        try {
          result = await ctx.legacy.ui.requestInput(
            {
              threadId: call.threadId,
              rendererId: ASK_USER_QUESTION_RENDERER_ID,
              title: buildInteractionTitle(payload),
              payload,
              timeoutMs: questionTimeoutMs(questionTimeout),
              presentation: {
                label: { pending: "Asking a question", completed: "Asked" },
                icon: { glyph: "MessageQuestion" },
              },
              describeSubmission: (value) => {
                const parsed = interactionResponseSchema.safeParse(value);
                if (!parsed.success) return {};
                return describeAnswers(
                  payload,
                  buildToolResult(payload, parsed.data),
                );
              },
            },
            { signal: call.signal },
          );
        } catch (error) {
          return errorResult(
            `The question could not be shown (${error instanceof Error ? error.message : String(error)}). Continue with your best judgement.`,
          );
        }

        if (result.outcome === "cancelled") {
          const reason =
            result.reason === "request-aborted" && ctx.signal.aborted
              ? "plugin-disposed"
              : result.reason;
          return errorResult(cancelledMessage(reason, askedAt));
        }

        const parsed = interactionResponseSchema.safeParse(result.value);
        if (!parsed.success) {
          return errorResult(
            "The answer could not be read. Ask the question again in your reply instead.",
          );
        }
        const toolResult = buildToolResult(payload, parsed.data);
        if (Object.keys(toolResult.answers).length === 0) {
          return errorResult(
            "The user submitted no answers. Proceed with your best judgement, or ask again in your reply.",
          );
        }
        return JSON.stringify(toolResult);
      },
    });

    ctx.agents.configure((context) => {
      if (context.provider.capabilities.supportsNativeUserQuestion) {
        return { tools: [], skills: [] };
      }
      return {
        tools: [TOOL_NAME],
        skills: [],
      };
    });
  },
});
