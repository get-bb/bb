import {
  definePluginApp,
  experimental_THREAD_INFO_SECTION_GROUPS,
} from "@get-bb/plugin-sdk/app";
import { McpElicitationForm } from "@/components/ui/mcp-elicitation-form";
import { McpAppRow, ownsGatewayTool } from "./src/apps/app-row.js";
import {
  ApprovalCard,
  SecretCard,
  ToolApprovalCard,
} from "./src/approval-cards.js";
import {
  APPROVAL_RENDERER_ID,
  ELICITATION_RENDERER_ID,
  SECRET_RENDERER_ID,
  SIGN_IN_RENDERER_ID,
  TOOL_APPROVAL_RENDERER_ID,
  TOOL_CHANGE_RENDERER_ID,
} from "./src/renderer-ids.js";
import { ConnectionsSettings } from "./src/settings.js";
import { SignInCard } from "./src/sign-in-card-view.js";
import { ToolChangeCard } from "./src/tool-change-card-view.js";
import {
  ThreadConnectionsChip,
  ThreadConnectionsDetails,
  ThreadConnectionsInfoSection,
  ThreadConnectionsSection,
  useThreadConnectionsVisible,
} from "./src/thread-connections.js";

export default definePluginApp((app) => {
  app.slots.pendingInteraction({
    id: ELICITATION_RENDERER_ID,
    component: McpElicitationForm,
  });
  app.slots.pendingInteraction({
    id: SIGN_IN_RENDERER_ID,
    component: SignInCard,
  });
  app.slots.pendingInteraction({
    id: APPROVAL_RENDERER_ID,
    component: ApprovalCard,
  });
  app.slots.pendingInteraction({
    id: SECRET_RENDERER_ID,
    component: SecretCard,
  });
  app.slots.pendingInteraction({
    id: TOOL_APPROVAL_RENDERER_ID,
    component: ToolApprovalCard,
  });
  app.slots.experimental_timelineRenderer({
    kind: "tool",
    ownsTool: ownsGatewayTool,
    component: McpAppRow,
  });
  app.slots.pendingInteraction({
    id: TOOL_CHANGE_RENDERER_ID,
    component: ToolChangeCard,
  });
  app.slots.settingsSection({
    id: "connections",
    title: "Connections",
    description:
      "Connect an MCP server once. Every agent in bb can use its tools.",
    component: ConnectionsSettings,
  });
  app.slots.experimental_threadContextItem({
    id: "thread-connections",
    title: "MCP connections",
    group: experimental_THREAD_INFO_SECTION_GROUPS.related,
    order: 30,
    banner: {
      summary: ThreadConnectionsChip,
      details: ThreadConnectionsDetails,
      useVisible: useThreadConnectionsVisible,
    },
    card: { section: ThreadConnectionsSection },
  });
  app.slots.experimental_threadInfoSection({
    id: "thread-connections",
    group: experimental_THREAD_INFO_SECTION_GROUPS.related,
    order: 30,
    component: ThreadConnectionsInfoSection,
  });
});
