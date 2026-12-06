import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { McpElicitationForm } from "@/components/ui/mcp-elicitation-form";
import { ELICITATION_RENDERER_ID } from "./src/renderer-ids.js";
import { ConnectionsSettings } from "./src/settings.js";

export default definePluginApp((app) => {
  app.slots.pendingInteraction({
    id: ELICITATION_RENDERER_ID,
    component: McpElicitationForm,
  });
  app.slots.settingsSection({
    id: "connections",
    title: "Connections",
    description:
      "Connect an MCP server once. Every agent in bb can use its tools.",
    component: ConnectionsSettings,
  });
});
