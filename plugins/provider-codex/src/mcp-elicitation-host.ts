import { resolveNativeApplicationIconDataUrl } from "./native-application-icon.js";
import type { DecodedInteractiveRequest } from "@get-bb/plugin-sdk/provider-bridge";
import { parseCodexMcpElicitation } from "./mcp-elicitation.js";
import { CODEX_MCP_ELICITATION_KIND } from "./mcp-elicitation-permission.js";

export async function resolveCodexMcpElicitationAppIcon(
  request: DecodedInteractiveRequest,
): Promise<DecodedInteractiveRequest> {
  if (request.payload.kind !== CODEX_MCP_ELICITATION_KIND) return request;
  const elicitation = parseCodexMcpElicitation(request.payload.data);
  if (elicitation.kind !== "computer_use") return request;
  const iconDataUrl = await resolveNativeApplicationIconDataUrl(
    elicitation.app.id,
  ).catch(() => null);
  return {
    ...request,
    payload: {
      ...request.payload,
      data: {
        ...elicitation,
        app: { ...elicitation.app, iconDataUrl },
      },
    },
  };
}
