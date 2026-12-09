import type { PluginService } from "../plugins/plugin-service.js";
import type { ConnectionApprovedNotice } from "./oauth-server.js";
import { stripBidiControls } from "./secure-url.js";

const PUSH_NOTIFICATIONS_SOURCE = "builtin:push-notifications";
const SEND_METHOD = "notifications.send";
const SCOPE_PHRASES: Record<string, string> = {
  "threads:read": "read your threads",
  "threads:tell": "send messages to your threads",
};

export async function sendConnectionApprovedNotice(
  plugins: Pick<PluginService, "list" | "getRpcHandler" | "invokeRpcHandler">,
  notice: ConnectionApprovedNotice,
): Promise<void> {
  const plugin = plugins
    .list()
    .find((candidate) => candidate.source === PUSH_NOTIFICATIONS_SOURCE);
  if (plugin === undefined) return;
  const handler = plugins.getRpcHandler(plugin.id, SEND_METHOD);
  if (handler.outcome !== "found") return;
  const abilities = notice.scopes.map((scope) => SCOPE_PHRASES[scope] ?? scope);
  const result = await plugins.invokeRpcHandler(
    handler.owner,
    SEND_METHOD,
    handler.value,
    {
      title: "New workspace connection",
      body: `${stripBidiControls(notice.clientName)} can now ${abilities.join(" and ")}. Revoke it with bb connection revoke.`,
    },
    { kind: "client" },
    { id: notice.userId },
    null,
  );
  if (!result.ok) throw new Error(result.error.message);
}
