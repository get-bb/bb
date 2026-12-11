import { randomBytes } from "node:crypto";
import type {
  PluginInteractionDescription,
  PluginUi,
} from "@get-bb/plugin-sdk";
import {
  toolApprovalResponseSchema,
  type CardRow,
  type ToolApprovalPayload,
} from "./cards.js";
import type { ApproveCall } from "./engine/gateway.js";
import { digestOf } from "./proposal.js";
import { TOOL_APPROVAL_RENDERER_ID } from "./renderer-ids.js";
import type { ThreadPolicy } from "./thread-policy.js";

const APPROVAL_TIMEOUT_MS = 30 * 60_000;
const LABEL_MAX = 80;
const ARGUMENTS_MAX = 2_000;
const DESCRIPTION_MAX = 300;

function clamp(text: string, max = LABEL_MAX): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function firstLine(text: string | undefined): string | null {
  const line = text?.trim().split(/\r?\n/u)[0]?.trim() ?? "";
  return line === "" ? null : clamp(line, DESCRIPTION_MAX);
}

function argumentsText(args: Record<string, unknown>): string {
  if (Object.keys(args).length === 0) return "None";
  return clamp(JSON.stringify(args, null, 2), ARGUMENTS_MAX);
}

export function createToolApprover(deps: {
  policy: ThreadPolicy;
  ui: Pick<PluginUi, "requestInput">;
  timeoutMs?: number;
}): ApproveCall {
  const { policy, ui } = deps;
  return async ({
    threadId,
    connection,
    tool,
    definition,
    arguments: args,
    signal,
  }) => {
    const rules = policy.askFirst(connection.id);
    if (!rules.connection && !rules.tools.has(tool)) return null;
    if (policy.allowed(threadId, connection.id, tool)) return null;
    const call = `${tool} on ${connection.name}`;
    const annotations = definition?.annotations;
    const rows: CardRow[] = [
      {
        label: "Tool",
        value: tool,
        mono: true,
        detail: firstLine(definition?.description),
      },
      {
        label: "Connection",
        value: connection.name,
        mono: false,
        detail: null,
      },
      {
        label: "Arguments",
        value: argumentsText(args),
        mono: true,
        detail: null,
      },
    ];
    const warnings = [
      ...(annotations?.destructiveHint === true
        ? [
            `${connection.name} marks this tool as one that can delete or overwrite.`,
          ]
        : []),
      ...(annotations?.readOnlyHint === true
        ? [
            `${connection.name} marks this tool as read-only. bb does not check that.`,
          ]
        : []),
    ];
    const payload: ToolApprovalPayload = {
      proposalId: `mcall_${randomBytes(9).toString("base64url")}`,
      digest: digestOf({
        threadId,
        connection: connection.id,
        tool,
        arguments: args,
      }),
      title: clamp(`Let the agent call ${tool}?`),
      rows,
      warnings,
      note: rules.connection
        ? `You asked bb to ask before every call to ${connection.name}.`
        : `You asked bb to ask before every call to ${tool}.`,
    };
    const result = await ui.requestInput(
      {
        threadId,
        rendererId: TOOL_APPROVAL_RENDERER_ID,
        title: payload.title,
        payload,
        timeoutMs: deps.timeoutMs ?? APPROVAL_TIMEOUT_MS,
        presentation: {
          label: {
            pending: clamp(`Waiting for approval to call ${call}`),
            completed: clamp(`Answered: call ${call}`),
          },
        },
        describeSubmission: (value): PluginInteractionDescription => {
          const answer = toolApprovalResponseSchema.safeParse(value);
          const decision = answer.success ? answer.data.decision : "decline";
          return {
            title: clamp(
              decision === "once"
                ? `Allowed once: ${call}`
                : decision === "thread"
                  ? `Allowed in this thread: ${call}`
                  : `Declined: ${call}`,
            ),
            detail: `- Connection: ${connection.name}\n- Tool: ${tool}`,
          };
        },
      },
      { signal },
    );
    if (result.outcome === "cancelled") {
      if (result.reason === "user") {
        return `The person declined the call to ${call}. It was not made. Do not call it again unless they ask you to.`;
      }
      return result.reason === "timeout"
        ? `Nobody answered the approval for ${call} in time. The call was not made.`
        : `The call to ${call} was stopped before the person answered. It was not made.`;
    }
    const answer = toolApprovalResponseSchema.safeParse(result.value);
    if (
      !answer.success ||
      answer.data.proposalId !== payload.proposalId ||
      answer.data.digest !== payload.digest
    ) {
      return `The answer to the approval for ${call} did not belong to it. The call was not made; call again.`;
    }
    if (answer.data.decision === "decline") {
      return `The person declined the call to ${call}. It was not made. Do not call it again unless they ask you to.`;
    }
    if (answer.data.decision === "thread") {
      policy.allow(threadId, connection.id, tool);
    }
    return null;
  };
}
