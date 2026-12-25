import { THREAD_INFO_SECTION_GROUPS } from "@get-bb/plugin/experimental-ui";
import { Interactions, Navigate, Shell, ThreadsView } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/app";
import { McpElicitationForm } from "@/components/ui/mcp-elicitation-form";
import { McpAppRow, ownsGatewayTool } from "./src/apps/app-row.js";
import { ApprovalCard, SecretCard } from "./src/approval-cards.js";
import {
  approvalCard,
  elicitationCard,
  secretCard,
  signInCard,
} from "./src/renderer-ids.js";
import { McpGateway } from "./src/contract.js";
import { ConnectionsSettings } from "./src/settings.js";
import { SignInCard } from "./src/sign-in-card-view.js";
import {
  ThreadConnectionsInfoSection,
  ThreadConnectionsSection,
} from "./src/thread-connections.js";

export default definePlugin({
  inject: [Interactions, McpGateway, Navigate, Shell, ThreadsView],
  apply(ctx) {
    ctx.interactions.render(elicitationCard, { component: McpElicitationForm });
    ctx.interactions.render(signInCard, { component: SignInCard });
    ctx.interactions.render(approvalCard, { component: ApprovalCard });
    ctx.interactions.render(secretCard, { component: SecretCard });
    ctx.threadsView.timelineRenderer.add({
      kind: "tool",
      ownsTool: ownsGatewayTool,
      component: McpAppRow,
    });
    ctx.shell.settingsSection.add({
      id: "connections",
      title: "Connections",
      description:
        "Connect an MCP server once. Every agent in bb can use its tools.",
      component: ConnectionsSettings,
    });
    ctx.threadsView.contextItem.add({
      id: "thread-connections",
      title: "MCP connections",
      group: THREAD_INFO_SECTION_GROUPS.related,
      order: 30,
      card: { section: ThreadConnectionsSection },
    });
    ctx.threadsView.infoSection.add({
      id: "thread-connections",
      group: THREAD_INFO_SECTION_GROUPS.related,
      order: 30,
      component: ThreadConnectionsInfoSection,
    });
  },
});
