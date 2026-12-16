import type { ComponentType } from "react";
import { jsonValueSchema } from "@bb/domain";
import type { Contribution } from "@bb/plugin-runtime";
import type { PluginAppBuilder, PluginNavPanelProps } from "@get-bb/plugin-sdk";
import {
  Pages,
  NewThreadPanels,
  BrowserToolbar,
  readPage,
  readNewPanel,
  readToolbar,
  type PageProps,
  type NewThreadProps,
  type ToolbarProps,
} from "@get-bb/plugin/app-panels";

export const panelContracts = [Pages, NewThreadPanels, BrowserToolbar];
export const panelOwners = {
  page: Pages.id,
  newPanel: NewThreadPanels.id,
  toolbarItem: BrowserToolbar.id,
};
type Panel = keyof typeof panelOwners;
export function isPanel(name: string): name is Panel {
  return Object.hasOwn(panelOwners, name);
}
export function panelOptions(name: Panel, value: unknown) {
  switch (name) {
    case "page":
      return readPage(value);
    case "newPanel":
      return readNewPanel(value);
    case "toolbarItem":
      return readToolbar(value);
  }
}
export function registerPanel(
  app: PluginAppBuilder,
  name: Panel,
  { component, id, options }: Contribution,
) {
  switch (name) {
    case "page": {
      const Page = component as ComponentType<PageProps>;
      const {
        title,
        path,
        icon,
        sidebar,
        header,
        headerTitle,
        hideFromNavigation,
      } = readPage(options);
      const part = (part: PageProps["part"]) =>
        function PagePart({
          subPath,
          experimental_search: search,
        }: PluginNavPanelProps) {
          return <Page part={part} subPath={subPath} search={search} />;
        };
      app.slots.navPanel({
        id,
        title,
        icon,
        path,
        component: part("page"),
        headerContent: header ? part("header") : undefined,
        experimental_headerTitle: headerTitle ? part("headerTitle") : undefined,
        experimental_sidebar: sidebar ? part("sidebar") : undefined,
        experimental_hideFromNavigation: hideFromNavigation,
      });
      return;
    }
    case "newPanel": {
      const View = component as ComponentType<NewThreadProps>;
      app.slots.experimental_newThreadPanelAction({
        id,
        ...readNewPanel(options),
        component: ({ projectId, params }) => (
          <View projectId={projectId} params={jsonValueSchema.parse(params)} />
        ),
      });
      return;
    }
    case "toolbarItem": {
      const Action = component as ComponentType<ToolbarProps>;
      app.slots.experimental_browserToolbarAction({
        id,
        ...readToolbar(options),
        component: ({ threadId, tabId, url, isCompactViewport }) => (
          <Action
            threadId={threadId}
            tabId={tabId}
            url={url}
            isCompactViewport={isCompactViewport}
          />
        ),
      });
    }
  }
}
