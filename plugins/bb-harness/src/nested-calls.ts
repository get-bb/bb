import {
  hook,
  LiveDoc,
  NestedCallDoc,
  ToolTask,
  type ConversationId,
  type Harness,
  type HookRegistration,
  type ToolExecutionResult,
} from "@earendil-works/pi-durable";
import { PI_CONTEXT } from "./harness.js";
import { withoutPictureData } from "./read-pictures.js";
import { SCRIPT_JOB_TOOL_NAME } from "./script-jobs.js";
import type { ToolResultView } from "./translate.js";

export interface NestedCallRecord {
  callId: string;
  name: string;
  arguments: Record<string, unknown>;
  result: ToolResultView;
}

export interface NestedCallsOfConversation {
  result(callId: string): NestedCallRecord | undefined;
  childrenOf(parentCallId: string): NestedCallRecord[];
  forget(parentCallId: string): void;
}

export interface NestedCalls {
  hooks: readonly HookRegistration[];
  of(conversationId: ConversationId): NestedCallsOfConversation;
  clear(conversationId: ConversationId): void;
  preload(harness: Harness, conversationId: ConversationId): Promise<void>;
}

function textOfOutput(output: ToolExecutionResult["output"]): string {
  return (output ?? [])
    .map((block) => (block.type === "text" ? block.text : ""))
    .join("");
}

function textOfValue(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  return value === undefined ? "" : JSON.stringify(value, null, 2);
}

export function nestedKeyOf(callId: string): string {
  return callId.slice(callId.lastIndexOf("/") + 1);
}

export function parentCallIdOf(callId: string): string | undefined {
  const at = callId.lastIndexOf("/");
  return at === -1 ? undefined : callId.slice(0, at);
}

export function createNestedCalls(): NestedCalls {
  const records = new Map<ConversationId, Map<string, NestedCallRecord>>();

  function recordsOf(
    conversationId: ConversationId,
  ): Map<string, NestedCallRecord> {
    let found = records.get(conversationId);
    if (found === undefined) {
      found = new Map();
      records.set(conversationId, found);
    }
    return found;
  }

  return {
    hooks: [
      hook(ToolTask, {
        afterTool(call, result, api) {
          if (call.parent === undefined || call.name === SCRIPT_JOB_TOOL_NAME) {
            return undefined;
          }
          const diagnostics = result.diagnostics ?? [];
          const text = textOfOutput(result.output);
          recordsOf(api.conversationId).set(call.id, {
            callId: call.id,
            name: call.name,
            arguments: call.arguments,
            result: {
              text:
                text.length > 0
                  ? text
                  : diagnostics
                      .filter((diagnostic) => diagnostic.severity === "error")
                      .map((diagnostic) => diagnostic.message)
                      .join("\n"),
              isError: result.isError === true,
              details: withoutPictureData(result.details ?? null),
              durationMs: undefined,
              codes: diagnostics.flatMap((diagnostic) =>
                diagnostic.code === undefined ? [] : [diagnostic.code],
              ),
            },
          });
          return undefined;
        },
      }),
    ],

    of(conversationId) {
      return {
        result: (callId) => records.get(conversationId)?.get(callId),
        childrenOf: (parentCallId) =>
          [...(records.get(conversationId)?.values() ?? [])].filter(
            (record) => parentCallIdOf(record.callId) === parentCallId,
          ),
        forget: (parentCallId) => {
          const found = records.get(conversationId);
          if (found === undefined) {
            return;
          }
          for (const callId of found.keys()) {
            if (callId.startsWith(`${parentCallId}/`)) {
              found.delete(callId);
            }
          }
        },
      };
    },

    clear(conversationId) {
      records.delete(conversationId);
    },

    async preload(harness, conversationId) {
      const live = await harness.snapshot(LiveDoc, conversationId, PI_CONTEXT);
      const known = recordsOf(conversationId);
      for (const slot of live?.nestedTools ?? []) {
        if (slot.status !== "done" || known.has(slot.callId)) {
          continue;
        }
        const stored = await harness.snapshot(
          NestedCallDoc,
          slot.parentTaskId,
          nestedKeyOf(slot.callId),
          PI_CONTEXT,
        );
        const result = stored?.result;
        if (result === undefined) {
          continue;
        }
        const errors = result.diagnostics
          .filter((diagnostic) => diagnostic.severity === "error")
          .map((diagnostic) => diagnostic.message)
          .join("\n");
        known.set(slot.callId, {
          callId: slot.callId,
          name: slot.name,
          arguments: slot.arguments ?? {},
          result: {
            text:
              result.isError && errors.length > 0
                ? errors
                : textOfValue(result.structuredOutput),
            isError: result.isError,
            details: withoutPictureData(result.details ?? null),
            durationMs: result.durationMs,
            codes: result.diagnostics.flatMap((diagnostic) =>
              diagnostic.code === undefined ? [] : [diagnostic.code],
            ),
          },
        });
      }
    },
  };
}
