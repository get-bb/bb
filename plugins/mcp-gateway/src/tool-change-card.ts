import type { PluginUi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { TOOL_CHANGE_RENDERER_ID } from "./renderer-ids.js";
import type { HeldKind, ToolReview } from "./tool-review.js";

const LABEL_MAX_LENGTH = 80;
const TOOLS_SHOWN = 20;

export const toolChangeCardPayloadSchema = z.strictObject({
  connectionId: z.string(),
  name: z.string(),
  called: z.string(),
  tools: z.array(
    z.strictObject({ tool: z.string(), kind: z.enum(["new", "changed"]) }),
  ),
  more: z.number(),
});
export type ToolChangeCardPayload = z.infer<typeof toolChangeCardPayloadSchema>;

export const toolChangeCardAnswerSchema = z.strictObject({
  action: z.enum(["review", "dismiss"]),
});

export interface ToolChangeNotices {
  held(input: {
    threadId: string | null;
    connection: { id: string; name: string };
    tool: string;
    kind: HeldKind;
  }): void;
}

export interface ToolChangeNoticeDependencies {
  ui: Pick<PluginUi, "requestInput">;
  review: Pick<ToolReview, "noticeOnce" | "changes">;
  log(event: string, detail?: Record<string, unknown>): void;
  timeoutMs: number;
}

function clamp(text: string): string {
  return text.length <= LABEL_MAX_LENGTH
    ? text
    : `${text.slice(0, LABEL_MAX_LENGTH - 1)}…`;
}

export function createToolChangeNotices(
  deps: ToolChangeNoticeDependencies,
): ToolChangeNotices {
  return {
    held({ threadId, connection, tool }) {
      if (threadId === null) return;
      if (!deps.review.noticeOnce(threadId, connection.id)) return;
      const changes = deps.review.changes(connection.id);
      const payload: ToolChangeCardPayload = {
        connectionId: connection.id,
        name: connection.name,
        called: tool,
        tools: changes
          .slice(0, TOOLS_SHOWN)
          .map((change) => ({ tool: change.tool, kind: change.kind })),
        more: Math.max(0, changes.length - TOOLS_SHOWN),
      };
      deps.log("tool-change-card", {
        threadId,
        connectionId: connection.id,
        tools: changes.length,
      });
      void deps.ui
        .requestInput({
          threadId,
          rendererId: TOOL_CHANGE_RENDERER_ID,
          title: clamp(`${connection.name} changed its tools`),
          payload,
          timeoutMs: deps.timeoutMs,
          presentation: {
            label: {
              pending: clamp(
                `${connection.name}: tool changes wait for review`,
              ),
              completed: clamp(
                `${connection.name}: tool changes wait for review`,
              ),
            },
          },
          describeSubmission: (value) => {
            const answer = toolChangeCardAnswerSchema.safeParse(value);
            return {
              title: clamp(
                answer.success && answer.data.action === "review"
                  ? `Opened ${connection.name}'s tool changes in Settings`
                  : `Dismissed: ${connection.name} changed its tools`,
              ),
            };
          },
        })
        .catch(() => undefined);
    },
  };
}
