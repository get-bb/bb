import { Composer, Navigate, Shell, ThreadsView } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/app";
import {
  lazy,
  THREAD_INFO_SECTION_GROUPS,
} from "@get-bb/plugin/experimental-ui";
import type { NavPanelProps } from "@get-bb/plugin/ui";
import { composerCustomization as automationMenu } from "./composer";
import { PANEL_PATH, parseSubPath, useAutomation } from "./automation-route.js";
import { Automations } from "./src/contract.js";

const loadPanel = () => import("./panel.js");

const AutomationsPanel = lazy(() =>
  loadPanel().then((module) => ({ default: module.AutomationsPanel })),
);

const AutomationsThreadInfoSection = lazy(() =>
  loadPanel().then((module) => ({
    default: module.AutomationsThreadInfoSection,
  })),
);

function useAutomationsPageTitle({ subPath }: NavPanelProps) {
  const parsed = parseSubPath(subPath);
  const { automation } = useAutomation(parsed?.route ?? null);
  return parsed
    ? {
        breadcrumbs: [
          { label: "Installed", to: "/plugins/automations/automations" },
          { label: automation?.name ?? parsed.route.automationId },
        ],
      }
    : { title: subPath === "browse" ? "Browse" : "Installed" };
}

export default definePlugin({
  inject: [Automations, Composer, Navigate, Shell, ThreadsView],
  apply(ctx) {
    ctx.composer.customization.add(automationMenu);
    ctx.shell.navPanel.add({
      id: "automations",
      title: "Automations",
      icon: "Repeat",
      path: PANEL_PATH,
      component: AutomationsPanel,
      usePageTitle: useAutomationsPageTitle,
    });
    ctx.threadsView.infoSection.add({
      id: "automations",
      group: THREAD_INFO_SECTION_GROUPS.related,
      order: 0,
      component: AutomationsThreadInfoSection,
    });
  },
});
