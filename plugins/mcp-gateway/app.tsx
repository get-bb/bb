import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { McpElicitationForm } from "@/components/ui/mcp-elicitation-form";
import { ELICITATION_RENDERER_ID } from "./src/renderer-ids.js";

export default definePluginApp((app) => {
  app.slots.pendingInteraction({
    id: ELICITATION_RENDERER_ID,
    component: McpElicitationForm,
  });
});
