import { contentText } from "@earendil-works/pi-ai";
import {
  CompactionTask,
  GenerationTask,
  ToolTask,
  hook,
  type ConversationId,
  type ToolHookCall,
  type HookRegistration,
} from "@earendil-works/pi-durable";
import { z } from "zod";
import type { AgentHooks, AgentToolCall } from "../contract.js";

function toolCall(call: ToolHookCall): AgentToolCall {
  return {
    name: call.name,
    callId: call.id,
    arguments: structuredClone(call.arguments),
  };
}

const gate = z.strictObject({ block: z.string().min(1) }).optional();
const compact = z
  .discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("decline") }),
    z.strictObject({ kind: z.literal("summary"), summary: z.string().min(1) }),
  ])
  .optional();

export function agentHooks(
  hooks: AgentHooks,
  scoped: <T>(
    id: ConversationId,
    fn: (threadId: string) => T | Promise<T>,
  ) => Promise<T>,
): HookRegistration[] {
  const { beforeTool, afterTool, afterResponse, onRunEnd, beforeCompact } =
    hooks;
  return [
    hook(ToolTask, {
      ...(beforeTool && {
        async beforeTool(call, api) {
          return gate.parse(
            await scoped(api.conversationId, (thread) =>
              beforeTool(thread, toolCall(call)),
            ),
          );
        },
      }),
      ...(afterTool && {
        async afterTool(call, result, api) {
          await scoped(api.conversationId, (thread) =>
            afterTool(thread, toolCall(call), {
              text: contentText(result.output ?? []),
              isError: result.isError ?? false,
            }),
          );
          return undefined;
        },
      }),
    }),
    hook(GenerationTask, {
      ...(afterResponse && {
        async afterResponse(message, api) {
          const { input, output, cacheRead, cacheWrite } = message.usage;
          await scoped(api.conversationId, (thread) =>
            afterResponse(thread, {
              text: contentText(message.content),
              stopReason: message.stopReason,
              usage: { input, output, cacheRead, cacheWrite },
            }),
          );
        },
      }),
      ...(onRunEnd && {
        async onRunEnd(end, api) {
          await scoped(api.conversationId, (thread) =>
            onRunEnd(thread, { kind: end.kind, reason: end.reason }),
          );
        },
      }),
    }),
    hook(CompactionTask, {
      ...(beforeCompact && {
        async beforeCompact(request, api) {
          return compact.parse(
            await scoped(api.conversationId, (thread) =>
              beforeCompact(thread, {
                reason: request.reason,
                instructions: request.instructions,
                messages: request.messages.map((m) => ({
                  role: m.role,
                  text: contentText(m.content),
                })),
              }),
            ),
          );
        },
      }),
    }),
  ];
}
