import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import type {
  ExperimentalTabPresentation,
  ExperimentalThreadEnvironment,
  JsonValue,
} from "@get-bb/plugin-sdk";
import type {
  PluginPanelFixedPanelTab,
  SecondaryFileFixedPanelTab,
} from "@/lib/fixed-panel-tabs-state";
import { parsePersistedPluginPanelParams } from "@/lib/plugin-json-value";
import {
  isAnyPanelTab,
  isNavTab,
  isThreadTab,
  usePluginSlotKind,
} from "@/lib/plugin-slots";
import {
  findPluginActionTab,
  pluginPanelSurface,
  PluginTabScope,
  type PluginActionTabSlot,
  type PluginTabContext,
} from "./PluginTabs";

export interface PluginTabPresentation {
  title: string | null;
  status: string | null;
  icon: string | null;
}

export type PluginTabPresentations = ReadonlyMap<string, PluginTabPresentation>;

export const NO_PLUGIN_TAB_PRESENTATIONS: PluginTabPresentations = new Map();

type Report = (
  tabId: string,
  presentation: PluginTabPresentation | null,
) => void;

function nonEmpty(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function ReportPresentation({
  tabId,
  presentation,
  report,
}: {
  tabId: string;
  presentation: ExperimentalTabPresentation;
  report: Report;
}) {
  const title = nonEmpty(presentation.title);
  const status = nonEmpty(presentation.status);
  const icon = nonEmpty(presentation.icon);
  useLayoutEffect(() => {
    report(tabId, { title, status, icon });
  }, [icon, report, status, tabId, title]);
  useLayoutEffect(() => () => report(tabId, null), [report, tabId]);
  return null;
}

type HostProps = { tabId: string; params: JsonValue | null; report: Report };
type ThreadHostProps = HostProps & {
  threadId: string;
  environment: ExperimentalThreadEnvironment | null;
};
type NavHostProps = HostProps & { subPath: string };

const threadHosts = new WeakMap<
  PluginActionTabSlot,
  { Presentation: ComponentType<ThreadHostProps> }
>();
const navHosts = new WeakMap<
  PluginActionTabSlot,
  { Presentation: ComponentType<NavHostProps> }
>();

function threadHost(slot: PluginActionTabSlot) {
  const existing = threadHosts.get(slot);
  if (existing !== undefined) return existing;
  if (!isThreadTab(slot) || slot.usePresentation === undefined) return null;
  const { usePresentation } = slot;
  function ThreadTabPresentation({
    threadId,
    environment,
    params,
    ...props
  }: ThreadHostProps) {
    const presentation = usePresentation({ threadId, environment, params });
    return <ReportPresentation {...props} presentation={presentation} />;
  }
  const host = { Presentation: ThreadTabPresentation };
  threadHosts.set(slot, host);
  return host;
}

function navHost(slot: PluginActionTabSlot) {
  const existing = navHosts.get(slot);
  if (existing !== undefined) return existing;
  if (!isNavTab(slot) || slot.usePresentation === undefined) return null;
  const { usePresentation } = slot;
  function NavTabPresentation({ subPath, params, ...props }: NavHostProps) {
    const presentation = usePresentation({ subPath, params });
    return <ReportPresentation {...props} presentation={presentation} />;
  }
  const host = { Presentation: NavTabPresentation };
  navHosts.set(slot, host);
  return host;
}

type AnyPanelHostProps = HostProps & { context: PluginTabContext };
const anyPanelHosts = new WeakMap<
  PluginActionTabSlot,
  { Presentation: ComponentType<AnyPanelHostProps> }
>();

function anyPanelHost(slot: PluginActionTabSlot) {
  const existing = anyPanelHosts.get(slot);
  if (existing !== undefined) return existing;
  if (!isAnyPanelTab(slot) || slot.usePresentation === undefined) return null;
  const { usePresentation } = slot;
  function AnyPanelTabPresentation({
    context,
    params,
    ...props
  }: AnyPanelHostProps) {
    const surface = useMemo(() => pluginPanelSurface(context), [context]);
    const presentation = usePresentation({ surface, params });
    return <ReportPresentation {...props} presentation={presentation} />;
  }
  const host = { Presentation: AnyPanelTabPresentation };
  anyPanelHosts.set(slot, host);
  return host;
}

function PresentationHost({
  slot,
  tab,
  context,
  report,
}: {
  slot: PluginActionTabSlot;
  tab: PluginPanelFixedPanelTab;
  context: PluginTabContext;
  report: Report;
}) {
  const params = useMemo(
    () => parsePersistedPluginPanelParams(tab.paramsJson),
    [tab.paramsJson],
  );
  if (isAnyPanelTab(slot)) {
    const host = anyPanelHost(slot);
    return host === null ? null : (
      <host.Presentation
        tabId={tab.id}
        params={params}
        report={report}
        context={context}
      />
    );
  }
  if (context.kind === "new-thread") return null;
  if (context.kind === "thread") {
    const host = threadHost(slot);
    return host === null ? null : (
      <host.Presentation
        tabId={tab.id}
        params={params}
        report={report}
        threadId={context.threadId}
        environment={context.environment}
      />
    );
  }
  const host = navHost(slot);
  return host === null ? null : (
    <host.Presentation
      tabId={tab.id}
      params={params}
      report={report}
      subPath={context.subPath}
    />
  );
}

function pluginTabHome(context: PluginTabContext): string {
  switch (context.kind) {
    case "thread":
      return context.threadId;
    case "new-thread":
      return "new-thread";
    case "nav-panel":
      return context.panelId;
  }
}

export function usePluginTabPresentations(
  tabs: readonly SecondaryFileFixedPanelTab[],
  context: PluginTabContext | null,
): { byTabId: PluginTabPresentations; observers: ReactNode } {
  const slots = usePluginSlotKind("tabs");
  const [byTabId, setByTabId] = useState(NO_PLUGIN_TAB_PRESENTATIONS);
  const report = useCallback<Report>((tabId, presentation) => {
    setByTabId((current) => {
      const previous = current.get(tabId);
      if (
        presentation === null
          ? previous === undefined
          : previous?.title === presentation.title &&
            previous.status === presentation.status &&
            previous.icon === presentation.icon
      ) {
        return current;
      }
      const next = new Map(current);
      if (presentation === null) next.delete(tabId);
      else next.set(tabId, presentation);
      return next;
    });
  }, []);
  const observers =
    context === null
      ? null
      : tabs.flatMap((tab) => {
          if (tab.kind !== "plugin-panel") return [];
          const slot = findPluginActionTab(slots, tab, context);
          if (slot?.usePresentation === undefined) return [];
          return [
            <PluginTabScope
              key={`${slot.generation}/${tab.id}`}
              slot={slot}
              instanceId={`${pluginTabHome(context)}/${tab.id}/presentation`}
              crashFallback={null}
            >
              <PresentationHost
                slot={slot}
                tab={tab}
                context={context}
                report={report}
              />
            </PluginTabScope>,
          ];
        });
  return { byTabId, observers };
}
