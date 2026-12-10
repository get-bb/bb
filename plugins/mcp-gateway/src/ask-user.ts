import {
  experimental_buildMcpElicitationResult,
  experimental_mcpElicitationResponseSchema,
  experimental_normalizeMcpElicitation,
} from "@get-bb/plugin-sdk/provider-bridge";
import type { PluginUi } from "@get-bb/plugin-sdk";
import type { AskUser } from "./engine/interact.js";
import { answeredByAgent } from "./person.js";
import { ELICITATION_RENDERER_ID } from "./renderer-ids.js";

const ROW_LABEL_MAX_LENGTH = 80;

function clamp(text: string): string {
  return text.length <= ROW_LABEL_MAX_LENGTH
    ? text
    : `${text.slice(0, ROW_LABEL_MAX_LENGTH - 1)}…`;
}

export function createAskUser(
  ui: Pick<PluginUi, "requestInput">,
  options: { timeoutMs: number },
): AskUser {
  return async ({ threadId, connection, params, signal }) => {
    const elicitation = experimental_normalizeMcpElicitation(
      params.mode === "url"
        ? {
            serverName: connection.name,
            message: params.message,
            mode: "url",
            url: params.url,
            elicitationId: params.elicitationId,
          }
        : {
            serverName: connection.name,
            message: params.message,
            mode: "form",
            requestedSchema: params.requestedSchema,
          },
    );
    const result = await ui.requestInput(
      {
        threadId,
        rendererId: ELICITATION_RENDERER_ID,
        title: clamp(`${connection.name} is asking`),
        payload: elicitation,
        timeoutMs: options.timeoutMs,
        experimental_personOnly: true,
        presentation: {
          label: {
            pending: clamp(`${connection.name} is asking`),
            completed: clamp(`Answered ${connection.name}`),
          },
        },
      },
      { signal },
    );
    if (result.outcome === "cancelled") return { action: "cancel" };
    if (answeredByAgent(result, `answer ${connection.name}`) !== null)
      return { action: "cancel" };
    const response = experimental_mcpElicitationResponseSchema.safeParse(
      result.value,
    );
    if (!response.success) return { action: "cancel" };
    try {
      const built = experimental_buildMcpElicitationResult(
        elicitation,
        response.data,
      );
      if (built.action !== "accept") return { action: built.action };
      return built.content === null
        ? { action: "accept" }
        : { action: "accept", content: built.content };
    } catch {
      return { action: "cancel" };
    }
  };
}
