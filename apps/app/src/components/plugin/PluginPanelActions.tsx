import {
  findPluginActionTab,
  pluginPanelSurface,
  PluginTabScope,
  type PluginActionTabSlot,
  type PluginTabContext,
} from "./PluginTabs";
import { pluginCommandId, type PluginCommandId } from "@bb/domain";
import type {
  ExperimentalPluginActionContext,
  ExperimentalTabContext,
} from "@get-bb/plugin-sdk";
import { useMemo, type ReactNode, type RefObject } from "react";
import { EmptyStatePanel } from "@bb/shared-ui/empty-state";
import {
  usePluginFrontendSettled,
  usePluginSlotKind,
  type PluginNewThreadPanelActionSlot,
  isAnyPanelTab,
  isThreadTab,
  isNavTab,
} from "@/lib/plugin-slots";
import {
  createPluginPanelFixedPanelTab,
  type PluginPanelFixedPanelTab,
} from "@/lib/fixed-panel-tabs-state";
import {
  parsePersistedPluginPanelParams,
  serializePluginPanelParams,
} from "@/lib/plugin-json-value";
import {
  fileOpenerIdFromActionId,
  parseFileOpenerParams,
} from "./file-opener-tabs";
import { PluginSlotMount } from "./PluginSlotMount";
import { PluginReplacementSlot } from "./PluginReplacementSlot";
import { resolveReplacement } from "@/lib/plugin-slot-resolvers";

import {
  getAnyPanelTabOwnerId,
  getThreadFixedTabOwnerId,
  type AppFixedTabDestination,
} from "@/lib/app-fixed-tab-navigation";
import { createRetiredOpenPanel } from "@/lib/plugin-panel-controller";
import type { ResolvedAppNavigationHostCapabilities } from "@/lib/app-navigation-host";
import { useBindPluginActionContext } from "@/lib/plugin-action-context-provider";
export interface OpenPluginPanelArgs {
  pluginId: string;
  actionId: string;
  title: string;
  paramsJson: string | null;
  key?: string;
}

export type OpenPluginPanelHandler = (args: OpenPluginPanelArgs) => void;

export interface PluginPanelActionEntry {
  id: string;
  pluginId: string;
  icon: string | null;
  title: string;
  tooltip?: string;
  command?: PluginCommandId;
  trailing?: ReactNode;
  onSelect: () => void;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface PanelActionDestinationArgs {
  action: {
    pluginId: string;
    id: string;
    title: string;
    params?: import("@get-bb/plugin-sdk").JsonValue;
    context?: ExperimentalTabContext;
  };
  openPluginPanel: OpenPluginPanelHandler;
}

export function createPanelActionDestination({
  action,
  openPluginPanel,
}: PanelActionDestinationArgs): AppFixedTabDestination {
  const serializeParams = (
    params: import("@get-bb/plugin-sdk").JsonValue | undefined,
  ) =>
    serializePluginPanelParams(params === undefined ? action.params : params);
  return {
    tab: {
      ownerId:
        action.context?.kind === "panel"
          ? getAnyPanelTabOwnerId(action.pluginId)
          : getThreadFixedTabOwnerId(action.pluginId),
      tabId: action.id,
    },
    availability: "action",
    panelTabId(params, key) {
      try {
        return createPluginPanelFixedPanelTab({
          actionId: action.id,
          key: key ?? null,
          paramsJson: serializeParams(params),
          pluginId: action.pluginId,
          title: action.title,
        }).id;
      } catch {
        return null;
      }
    },
    open(_target, options) {
      let paramsJson: string | null;
      try {
        paramsJson = serializeParams(options?.params);
      } catch {
        return false;
      }
      openPluginPanel({
        pluginId: action.pluginId,
        actionId: action.id,
        title: options?.title ?? action.title,
        paramsJson,
        ...(options?.key === undefined ? {} : { key: options.key }),
      });
      return true;
    },
  };
}

function runPanelActionLauncher(
  action: { pluginId: string; id: string },
  slot: string,
  run: () => void | Promise<void>,
): void {
  const warn = (error: unknown) => {
    console.warn(
      `[plugin:${action.pluginId}] ${slot} "${action.id}" failed: ${describeError(error)}`,
    );
  };
  try {
    const result = run();
    if (result instanceof Promise) result.catch(warn);
  } catch (error) {
    warn(error);
  }
}

interface RunPluginPanelActionArgs {
  action: PluginActionTabSlot;
  context: PluginTabContext;
  actionContext: ExperimentalPluginActionContext;
}

export function runPluginPanelAction({
  action,
  context,
  actionContext,
}: RunPluginPanelActionArgs): void {
  const { panel } = actionContext;
  const ownTab = {
    id: action.id,
    context: action.context,
    availability: "action",
  } as const;
  const openPanel = createRetiredOpenPanel(panel, ownTab);
  runPanelActionLauncher(action, "threadPanelAction", () => {
    if (action.run === undefined) {
      panel.openTab({ tab: ownTab });
      return;
    }
    if (isAnyPanelTab(action)) {
      return action.run({
        ...actionContext,
        surface: pluginPanelSurface(context),
      });
    }
    if (isThreadTab(action) && context.kind === "thread") {
      const runContext = {
        ...actionContext,
        threadId: context.threadId,
        environment: context.environment,
        openPanel,
      };
      return action.run(runContext);
    }
    if (isNavTab(action) && context.kind === "nav-panel") {
      const runContext = {
        ...actionContext,
        subPath: context.subPath,
        openPanel,
      };
      return action.run(runContext);
    }
  });
}

function runPluginNewThreadPanelAction({
  action,
  projectId,
  actionContext,
}: {
  action: PluginNewThreadPanelActionSlot;
  projectId: string | null;
  actionContext: ExperimentalPluginActionContext;
}): void {
  const { panel } = actionContext;
  const ownTab = {
    id: action.id,
    context: { kind: "thread" },
    availability: "action",
  } as const;
  const openPanel = createRetiredOpenPanel(panel, ownTab);
  runPanelActionLauncher(action, "experimental_newThreadPanelAction", () => {
    if (action.run === undefined) {
      panel.openTab({ tab: ownTab });
      return;
    }
    const runContext = { ...actionContext, projectId, openPanel };
    return action.run(runContext);
  });
}

function PluginTabLauncherTrailing({
  action,
  context,
}: {
  action: PluginActionTabSlot;
  context: PluginTabContext;
}) {
  const surface = useMemo(() => pluginPanelSurface(context), [context]);
  if (isAnyPanelTab(action)) {
    const Trailing = action.launcher?.trailing;
    return Trailing === undefined ? null : <Trailing surface={surface} />;
  }
  if (isThreadTab(action) && context.kind === "thread") {
    const Trailing = action.launcher?.trailing;
    return Trailing === undefined ? null : (
      <Trailing threadId={context.threadId} environment={context.environment} />
    );
  }
  if (isNavTab(action) && context.kind === "nav-panel") {
    const Trailing = action.launcher?.trailing;
    return Trailing === undefined ? null : (
      <Trailing subPath={context.subPath} />
    );
  }
  return null;
}

export function usePluginTabActions({
  hostRef,
  context,
  actions,
}: {
  hostRef: RefObject<ResolvedAppNavigationHostCapabilities>;
  context: PluginTabContext | null;
  actions: readonly PluginActionTabSlot[];
}): readonly PluginPanelActionEntry[] {
  const bind = useBindPluginActionContext();
  return useMemo(() => {
    if (context === null) return [];
    return actions.map((action) => ({
      id: `plugin-action:${action.pluginId}:${action.id}`,
      pluginId: action.pluginId,
      icon: action.icon ?? null,
      title: action.title,
      ...(action.tooltip === undefined ? {} : { tooltip: action.tooltip }),
      ...(action.launcher?.command === undefined
        ? {}
        : {
            command: pluginCommandId(action.pluginId, action.launcher.command),
          }),
      ...(action.launcher?.trailing === undefined
        ? {}
        : {
            trailing: (
              <PluginTabScope
                slot={action}
                instanceId="launcher"
                crashFallback={null}
              >
                <PluginTabLauncherTrailing action={action} context={context} />
              </PluginTabScope>
            ),
          }),
      onSelect: () =>
        runPluginPanelAction({
          action,
          context,
          actionContext: bind(action.pluginId, () => hostRef.current),
        }),
    }));
  }, [actions, bind, context, hostRef]);
}

export function usePluginNewThreadPanelActions({
  hostRef,
  projectId,
}: {
  hostRef: RefObject<ResolvedAppNavigationHostCapabilities>;
  projectId: string | null;
}): readonly PluginPanelActionEntry[] {
  const newThreadPanelActions = usePluginSlotKind("newThreadPanelActions");
  const bind = useBindPluginActionContext();
  return useMemo(
    () =>
      newThreadPanelActions.map((action) => ({
        id: `plugin-new-thread-action:${action.pluginId}:${action.id}`,
        pluginId: action.pluginId,
        icon: action.icon ?? null,
        title: action.title,
        onSelect: () =>
          runPluginNewThreadPanelAction({
            action,
            projectId,
            actionContext: bind(action.pluginId, () => hostRef.current),
          }),
      })),
    [bind, hostRef, newThreadPanelActions, projectId],
  );
}

export function PluginPanelTabContent({
  tab,
  context,
  fileOpenerOriginal,
}: {
  tab: PluginPanelFixedPanelTab;
  context: PluginTabContext;
  fileOpenerOriginal?: ReactNode;
}) {
  const openerId = fileOpenerIdFromActionId(tab.actionId);
  if (openerId !== null) {
    return (
      <FileOpenerTabContent
        openerId={openerId}
        original={fileOpenerOriginal}
        tab={tab}
      />
    );
  }
  return <RegisteredActionTabContent tab={tab} context={context} />;
}

function UnavailableActionTab({ pluginId }: { pluginId: string }) {
  const pluginSettled = usePluginFrontendSettled(pluginId);
  if (!pluginSettled) {
    return null;
  }
  return (
    <div className="p-4">
      <EmptyStatePanel className="rounded-lg p-6 text-sm">
        This plugin tab is not available. The plugin may still be loading, or it
        has been disabled or removed.
      </EmptyStatePanel>
    </div>
  );
}

function PanelActionTabFrame({
  layout,
  testId,
  children,
}: {
  layout: "padded" | "flush" | undefined;
  testId: string;
  children: ReactNode;
}) {
  return (
    <div
      className={
        layout === "flush"
          ? "h-full min-h-0 flex-1 overflow-hidden"
          : "h-full min-h-0 flex-1 overflow-y-auto p-4"
      }
      data-testid={testId}
    >
      {children}
    </div>
  );
}

function usePersistedActionParams(tab: PluginPanelFixedPanelTab) {
  return useMemo(
    () => parsePersistedPluginPanelParams(tab.paramsJson),
    [tab.paramsJson],
  );
}

function pluginTabInstanceHome(
  slot: PluginActionTabSlot,
  context: PluginTabContext,
): string {
  switch (context.kind) {
    case "thread":
      return `thread/${context.threadId}`;
    case "new-thread":
      return "new-thread";
    case "nav-panel":
      return isAnyPanelTab(slot)
        ? `nav-panel/${context.pluginId}/${context.panelId}`
        : `nav-panel/${context.panelId}/${context.subPath}`;
  }
}

function RegisteredActionTabContent({
  tab,
  context,
}: {
  tab: PluginPanelFixedPanelTab;
  context: PluginTabContext;
}) {
  const tabs = usePluginSlotKind("tabs");
  const action = findPluginActionTab(tabs, tab, context);
  const params = usePersistedActionParams(tab);
  const surface = useMemo(() => pluginPanelSurface(context), [context]);
  if (action === undefined && context.kind === "new-thread")
    return (
      <NewThreadActionTabContent tab={tab} projectId={context.projectId} />
    );
  if (action === undefined && context.kind === "nav-panel")
    return <NewThreadActionTabContent tab={tab} projectId={null} />;
  if (action === undefined)
    return <UnavailableActionTab pluginId={tab.pluginId} />;
  return (
    <PanelActionTabFrame
      layout={action.layout}
      testId="plugin-panel-tab-content"
    >
      <PluginTabScope
        slot={action}
        instanceId={`${pluginTabInstanceHome(action, context)}/${tab.id}`}
      >
        {isAnyPanelTab(action) ? (
          <action.component surface={surface} params={params} />
        ) : isThreadTab(action) && context.kind === "thread" ? (
          <action.component
            threadId={context.threadId}
            environment={context.environment}
            params={params}
          />
        ) : isNavTab(action) && context.kind === "nav-panel" ? (
          <action.component subPath={context.subPath} params={params} />
        ) : null}
      </PluginTabScope>
    </PanelActionTabFrame>
  );
}

function NewThreadActionTabContent({
  tab,
  projectId,
}: {
  tab: PluginPanelFixedPanelTab;
  projectId: string | null;
}) {
  const newThreadPanelActions = usePluginSlotKind("newThreadPanelActions");
  const action =
    newThreadPanelActions.find(
      (candidate) =>
        candidate.pluginId === tab.pluginId && candidate.id === tab.actionId,
    ) ?? null;
  const params = usePersistedActionParams(tab);
  if (action === null) return <UnavailableActionTab pluginId={tab.pluginId} />;
  return (
    <PanelActionTabFrame
      layout={action.layout}
      testId="plugin-new-thread-panel-tab-content"
    >
      <PluginSlotMount
        key={`new-thread/${action.pluginId}/${action.id}/${action.generation}`}
        pluginId={action.pluginId}
        slotKind="newThreadPanelAction"
        slotId={action.id}
      >
        <action.component projectId={projectId} params={params} />
      </PluginSlotMount>
    </PanelActionTabFrame>
  );
}

function FileOpenerTabContent({
  openerId,
  original,
  tab,
}: {
  openerId: string;
  original: ReactNode | undefined;
  tab: PluginPanelFixedPanelTab;
}) {
  const fileOpeners = usePluginSlotKind("fileOpeners");
  const replacement = resolveReplacement(
    fileOpeners,
    (candidate) =>
      candidate.pluginId === tab.pluginId && candidate.id === openerId,
  );
  const file = useMemo(
    () => parseFileOpenerParams(tab.paramsJson),
    [tab.paramsJson],
  );
  const owner = tab.fileOpenerOwner;
  const lineRange = useMemo(() => {
    const range = owner?.tab.lineRange;
    return range == null ? null : { ...range };
  }, [owner]);
  if (file === null || owner === undefined || original === undefined) {
    return <UnavailableFileOpenerTab />;
  }
  return (
    <PluginReplacementSlot
      replacement={replacement}
      original={original}
      slotKind="fileOpener"
    >
      {(opener, BoundOriginal) => (
        <div
          className="flex h-full min-h-0 flex-1 flex-col overflow-hidden"
          data-testid="plugin-file-opener-tab-content"
        >
          <opener.component
            path={file.path}
            source={file.source}
            experimental_lineRange={lineRange}
            Original={BoundOriginal}
          />
        </div>
      )}
    </PluginReplacementSlot>
  );
}

function UnavailableFileOpenerTab() {
  return (
    <div className="p-4">
      <EmptyStatePanel className="rounded-lg p-6 text-sm">
        This file opener is not available. The plugin may still be loading, or
        it has been disabled or removed — reopen the file to use the built-in
        preview.
      </EmptyStatePanel>
    </div>
  );
}
