import type { ComponentType } from "react";
import type {
  ExperimentalPanelController,
  ExperimentalPanelTabProps,
  ExperimentalTabReference,
  ExperimentalThreadActionTabProps,
  ExperimentalThreadTabActionContext,
  ExperimentalThreadTabProps,
  JsonValue,
  PluginAppSlots,
} from "../app.js";

const fixedNavTab = {
  id: "details",
  context: { kind: "nav-panel", panelId: "tasks" },
  availability: "fixed",
} satisfies ExperimentalTabReference;

const fixedThreadTab = {
  id: "summary",
  context: { kind: "thread" },
  availability: "fixed",
} satisfies ExperimentalTabReference;

const actionTab = {
  id: "chat",
  context: { kind: "thread" },
  availability: "action",
} satisfies ExperimentalTabReference;

const anyPanelTab = {
  id: "anywhere",
  context: { kind: "panel" },
  availability: "action",
} satisfies ExperimentalTabReference;

declare const PanelComponent: ComponentType<
  ExperimentalPanelTabProps & { params: JsonValue | null }
>;
declare const PanelTrailing: ComponentType<ExperimentalPanelTabProps>;
declare const panel: ExperimentalPanelController;
declare const Component: ComponentType<ExperimentalThreadTabProps>;
declare const slots: PluginAppSlots;
declare const tabActionContext: ExperimentalThreadTabActionContext;
declare const ActionComponent: ComponentType<ExperimentalThreadActionTabProps>;
if (false) {
  const environment: ExperimentalThreadTabProps["environment"] =
    tabActionContext.environment;
  // oxlint-disable-next-line typescript/no-meaningless-void-operator -- marks an intentionally unused binding
  void environment;
  slots.experimental_tab({
    id: "side",
    title: "Side",
    icon: "Chat",
    context: { kind: "thread" },
    availability: "action",
    component: ActionComponent,
    run(context: ExperimentalThreadTabActionContext) {
      // oxlint-disable-next-line typescript/no-meaningless-void-operator -- marks an intentionally unused binding
      void context.environment?.id;
    },
    usePresentation: ({ threadId, params }) => ({
      title: `${threadId}: ${JSON.stringify(params)}`,
      status: null,
      icon: "Chat",
    }),
    async onClose({ threadId, params }) {
      // oxlint-disable-next-line typescript/no-meaningless-void-operator -- marks an intentionally unused binding
      void [threadId, params];
    },
  });
  slots.experimental_tab({
    id: "anywhere",
    title: "Anywhere",
    icon: "Chat",
    context: { kind: "panel" },
    availability: "action",
    component: PanelComponent,
    launcher: { command: "open-anywhere", trailing: PanelTrailing },
    useVisible: ({ surface }) => surface.location !== null,
    run: ({ surface, panel: opened }) => {
      const threadId = surface.kind === "thread" ? surface.threadId : null;
      opened.openTab({ tab: anyPanelTab, params: { threadId } });
    },
    onClose: ({ surface, params }) => {
      // oxlint-disable-next-line typescript/no-meaningless-void-operator -- marks an intentionally unused binding
      void [surface.kind, params];
    },
  });
  slots.experimental_tab({
    id: "anywhere",
    title: "Anywhere",
    icon: "Chat",
    context: { kind: "panel" },
    availability: "fixed",
    // @ts-expect-error A tab for every side panel cannot be fixed.
    component: PanelTrailing,
  });
  panel.openTab({ tab: actionTab, key: "one", params: null });
  // @ts-expect-error Fixed tabs have one instance, so no key.
  panel.openTab({ tab: fixedThreadTab, key: "one" });
  panel.openTab({ tab: fixedNavTab, target: { recordId: "issue-42" } });
  panel.openTab({ tab: fixedThreadTab, target: ["any", "json"] });
  panel.toggleTab({ tab: fixedThreadTab });
  panel.openTab({ tab: actionTab, params: { threadId: "t" }, title: "Chat" });
  panel.toggleTab({ tab: actionTab, params: null });
  panel.close();
  // @ts-expect-error Fixed tabs take a session target, not persisted params.
  panel.openTab({ tab: fixedNavTab, params: { recordId: "issue-42" } });
  // @ts-expect-error Fixed tabs have a registered title.
  panel.openTab({ tab: fixedThreadTab, title: "Summary" });
  // @ts-expect-error Action tabs take persisted params, not a target.
  panel.toggleTab({ tab: actionTab, target: { recordId: "issue-42" } });
  slots.experimental_tab({
    id: "summary",
    title: "Summary",
    icon: "Info",
    context: { kind: "thread" },
    availability: "fixed",
    component: Component,
    experimental_target: {
      validate: (value: JsonValue): value is string =>
        typeof value === "string",
    },
  });
  // @ts-expect-error Only fixed tabs declare a target validator.
  slots.experimental_tab({
    id: "chat",
    title: "Chat",
    icon: "Chat",
    context: { kind: "thread" },
    availability: "action",
    component: Component,
    experimental_target: {
      validate: (value: JsonValue): value is string =>
        typeof value === "string",
    },
  });
}
