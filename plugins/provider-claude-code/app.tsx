import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { McpElicitationForm } from "@/components/ui/mcp-elicitation-form";

export default definePluginApp((app) => {
  app.slots.pendingInteraction({
    id: "mcp-elicitation",
    component: McpElicitationForm,
  });
});
