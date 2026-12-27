import { useLayoutEffect, useSyncExternalStore, type ReactNode } from "react";
import { act, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  BbNavigate,
  ExperimentalFilePreviewOptions,
  ExperimentalOpenTabOptions,
  ExperimentalPanelController,
  ExperimentalPanelSurface,
  ExperimentalPanelTabs,
  ExperimentalTabPresentation,
  ExperimentalTabReference,
  JsonValue,
} from "@get-bb/plugin-sdk";
import type { TerminalSession } from "@bb/server-contract";
import { createTerminalFixedPanelTab } from "@bb/client-core";
import { sdk } from "@bb/app-kit/sdk";
import { useBbNavigate } from "@/lib/plugin-navigation-hooks";
import {
  experimental_useAppPanel as useAppPanel,
  experimental_useFixedTabTarget as useFixedTabTarget,
  experimental_usePanelTabs as usePanelTabs,
} from "@/lib/plugin-sdk-hooks";
import { useFixedPanelTabsState } from "@/lib/fixed-panel-tabs";
import { resetAllCrashedPluginSlotsForTest } from "@/components/plugin/PluginSlotMount";
import {
  TabVisibleContext,
  useTabVisible,
} from "@/components/secondary-panel/tab-visibility";
import {
  createPluginPanelFixedPanelTab,
  type FixedPanelTabsState,
} from "@/lib/fixed-panel-tabs-state";
import { serializePluginPanelParams } from "@/lib/plugin-json-value";

export const CONTRACT_PLUGIN_ID = "contract";

export interface PanelContractSnapshot {
  isOpen: boolean;
  activeTabId: string | null;
  tabIds: readonly string[];
}

interface ContractTab {
  tab: ExperimentalTabReference;
  panelTabId: string;
}

export interface PanelContractOpenTargets {
  terminal: TerminalSession;
  file: ExperimentalFilePreviewOptions;
  url: string;
}

export interface PanelContractNavigation {
  navigate: () => BbNavigate;
  open: PanelContractOpenTargets;
}

export interface PanelContractSurface {
  panel: () => ExperimentalPanelController;
  navigation: PanelContractNavigation | null;
  tabs: () => ExperimentalPanelTabs;
  snapshot: () => PanelContractSnapshot;
  renderedTarget: () => string | null;
  renderedTabVisible: () => string | null;
  command: (id: "panel.toggle") => boolean;
  action: {
    tab: ExperimentalTabReference;
    panelTabId: (params: JsonValue | undefined) => string;
  };
  panelSurface?: ExperimentalPanelSurface;
  fixed: { targeted: ContractTab; untargeted: ContractTab } | null;
  foreignTab: ExperimentalTabReference;
  toggleRestoresActiveTab: boolean;
}

export type MountPanelContractSurface = () => Promise<PanelContractSurface>;

export function isContractTarget(
  value: JsonValue,
): value is { recordId: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    typeof value.recordId === "string"
  );
}

export const contractTarget = { validate: isContractTarget };

export function ContractTargetedFixedTab({
  tab,
}: {
  tab: ExperimentalTabReference & { availability: "fixed" };
}) {
  const target = useFixedTabTarget({
    ...tab,
    experimental_target: contractTarget,
  });
  const visible = useTabVisible();
  return (
    <div data-testid="contract-fixed-tab">
      <output data-testid="contract-tab-visible">{String(visible)}</output>
      {target === null ? null : (
        <output data-testid="contract-target">
          {JSON.stringify(target.target)}
        </output>
      )}
    </div>
  );
}

export function ContractActionTab({ params }: { params: JsonValue | null }) {
  return <div data-testid="contract-action-tab">{JSON.stringify(params)}</div>;
}

export const contractAnyPanelTab = {
  id: "anywhere",
  context: { kind: "panel" },
  availability: "action",
} as const;

export function ContractAnyPanelTab({
  surface,
}: {
  surface: ExperimentalPanelSurface;
}) {
  return (
    <output data-testid="contract-panel-surface">
      {JSON.stringify(surface)}
    </output>
  );
}

export function contractAction(tab: ExperimentalTabReference) {
  return { tab, panelTabId: contractActionPanelTabId(tab.id) };
}

interface ContractLifecycleState {
  present: (params: JsonValue | null) => ExperimentalTabPresentation;
  close: (params: JsonValue | null) => void | Promise<void>;
}

const idleLifecycle: ContractLifecycleState = {
  present: () => ({}),
  close: () => undefined,
};
let lifecycle = idleLifecycle;
const lifecycleListeners = new Set<() => void>();

function setContractLifecycle(next: Partial<ContractLifecycleState>) {
  act(() => {
    lifecycle = { ...idleLifecycle, ...next };
    for (const listener of lifecycleListeners) listener();
  });
}

function subscribeToLifecycle(listener: () => void) {
  lifecycleListeners.add(listener);
  return () => {
    lifecycleListeners.delete(listener);
  };
}

export const contractTabLifecycle = {
  usePresentation: ({ params }: { params: JsonValue | null }) =>
    useSyncExternalStore(subscribeToLifecycle, () => lifecycle).present(params),
  onClose: ({ params }: { params: JsonValue | null }) =>
    lifecycle.close(params),
};

export interface ContractPanelRef {
  current: ExperimentalPanelController | null;
  tabs?: ExperimentalPanelTabs;
  navigate?: BbNavigate;
}

export function readContractPanel(ref: ContractPanelRef) {
  if (ref.current === null) throw new Error("panel probe has not rendered");
  return ref.current;
}

export function readContractTabs(ref: ContractPanelRef) {
  if (ref.tabs === undefined) throw new Error("panel probe has not rendered");
  return ref.tabs;
}

export function readContractNavigate(ref: ContractPanelRef) {
  if (ref.navigate === undefined)
    throw new Error("panel probe has not rendered");
  return ref.navigate;
}

function recordProbe(
  probe: ContractPanelRef,
  current: ExperimentalPanelController,
  tabs: ExperimentalPanelTabs,
  navigate: BbNavigate,
): void {
  probe.current = current;
  probe.tabs = tabs;
  probe.navigate = navigate;
}

export function ContractPanelProbe({ probe }: { probe: ContractPanelRef }) {
  const current = useAppPanel();
  const tabs = usePanelTabs();
  const navigate = useBbNavigate();
  useLayoutEffect(() => {
    recordProbe(probe, current, tabs, navigate);
  });
  return null;
}

function call<T>(run: () => T): T {
  let result!: T;
  act(() => {
    result = run();
  });
  return result;
}

async function callAsync<T>(run: () => Promise<T>): Promise<T> {
  let result!: T;
  await act(async () => {
    result = await run();
  });
  return result;
}

function openFixed(surface: PanelContractSurface, entry: ContractTab) {
  return call(() => surface.panel().openTab({ tab: fixedTab(entry) }));
}

function fixedTab(entry: ContractTab) {
  return { ...entry.tab, availability: "fixed" } as const;
}

function actionOptions(
  surface: PanelContractSurface,
  params: JsonValue,
): ExperimentalOpenTabOptions {
  return {
    tab: { ...surface.action.tab, availability: "action" },
    params,
  };
}

export interface PanelContractSupport {
  fixedTabs: boolean;
  actionTabs: boolean;
  actionTabLifecycle: boolean;
  navigation: boolean;
  panelTab?: boolean;
}

function required<T>(value: T | null): T {
  if (value === null) throw new Error("surface declared support it lacks");
  return value;
}

export function describePanelControllerContract(
  surfaceName: string,
  supports: PanelContractSupport,
  mount: MountPanelContractSurface,
) {
  describe(`panel controller contract: ${surfaceName}`, () => {
    afterEach(() => {
      lifecycle = idleLifecycle;
      resetAllCrashedPluginSlotsForTest();
      vi.restoreAllMocks();
    });

    it.runIf(supports.fixedTabs)(
      "opens a fixed tab and reveals the side panel",
      async () => {
        const surface = await mount();
        const fixed = required(surface.fixed);
        call(() => surface.panel().close());
        expect(surface.snapshot().isOpen).toBe(false);
        expect(openFixed(surface, fixed.untargeted)).toBe(true);
        expect(surface.snapshot()).toMatchObject({
          isOpen: true,
          activeTabId: fixed.untargeted.panelTabId,
        });
      },
    );

    it.runIf(supports.fixedTabs)(
      "reports the shown tab visible only while the side panel is open",
      async () => {
        const surface = await mount();
        const { targeted } = required(surface.fixed);
        expect(
          call(() => surface.panel().openTab({ tab: fixedTab(targeted) })),
        ).toBe(true);
        expect(surface.renderedTabVisible()).toBe("true");
        expect(call(() => surface.panel().close())).toBe(true);
        expect(surface.renderedTabVisible()).not.toBe("true");
      },
    );

    it.runIf(supports.fixedTabs)(
      "delivers a valid fixed-tab target and declines invalid or unvalidated targets without changing state",
      async () => {
        const surface = await mount();
        const { targeted, untargeted } = required(surface.fixed);
        expect(
          call(() =>
            surface.panel().openTab({
              tab: fixedTab(targeted),
              target: { recordId: "r-1" },
            }),
          ),
        ).toBe(true);
        expect(surface.snapshot()).toMatchObject({
          isOpen: true,
          activeTabId: targeted.panelTabId,
        });
        expect(surface.renderedTarget()).toBe('{"recordId":"r-1"}');
        const before = surface.snapshot();
        expect(
          call(() =>
            surface
              .panel()
              .openTab({ tab: fixedTab(targeted), target: { recordId: 7 } }),
          ),
        ).toBe(false);
        expect(
          call(() =>
            surface.panel().openTab({
              tab: fixedTab(untargeted),
              target: { recordId: "r-2" },
            }),
          ),
        ).toBe(false);
        expect(surface.snapshot()).toEqual(before);
        expect(surface.renderedTarget()).toBe('{"recordId":"r-1"}');
      },
    );

    it.runIf(supports.fixedTabs)(
      "toggles a fixed tab closed only while it is selected and open, ignoring the target",
      async () => {
        const surface = await mount();
        const { targeted, untargeted } = required(surface.fixed);
        openFixed(surface, targeted);
        expect(
          call(() =>
            surface.panel().toggleTab({
              tab: fixedTab(targeted),
              target: { recordId: "ignored" },
            }),
          ),
        ).toBe(true);
        expect(surface.snapshot().isOpen).toBe(false);
        expect(
          call(() => surface.panel().toggleTab({ tab: fixedTab(targeted) })),
        ).toBe(true);
        expect(surface.snapshot()).toMatchObject({
          isOpen: true,
          activeTabId: targeted.panelTabId,
        });
        openFixed(surface, untargeted);
        expect(
          call(() => surface.panel().toggleTab({ tab: fixedTab(targeted) })),
        ).toBe(true);
        expect(surface.snapshot()).toMatchObject({
          isOpen: true,
          activeTabId: targeted.panelTabId,
        });
      },
    );

    it.runIf(supports.actionTabs)(
      "focuses the action instance with the same params and opens siblings for different params",
      async () => {
        const surface = await mount();
        const one = surface.action.panelTabId({ n: 1 });
        const two = surface.action.panelTabId({ n: 2 });
        expect(
          call(() => surface.panel().openTab(actionOptions(surface, { n: 1 }))),
        ).toBe(true);
        expect(
          call(() => surface.panel().openTab(actionOptions(surface, { n: 2 }))),
        ).toBe(true);
        expect(
          call(() => surface.panel().openTab(actionOptions(surface, { n: 1 }))),
        ).toBe(true);
        const snapshot = surface.snapshot();
        expect(snapshot).toMatchObject({ isOpen: true, activeTabId: one });
        expect(snapshot.tabIds.filter((id) => id === one)).toHaveLength(1);
        expect(snapshot.tabIds.filter((id) => id === two)).toHaveLength(1);
      },
    );

    it.runIf(supports.actionTabs)(
      "toggles an action tab closed only when the instance with the same params is selected",
      async () => {
        const surface = await mount();
        call(() => surface.panel().openTab(actionOptions(surface, { n: 1 })));
        call(() => surface.panel().openTab(actionOptions(surface, { n: 2 })));
        expect(
          call(() =>
            surface.panel().toggleTab(actionOptions(surface, { n: 1 })),
          ),
        ).toBe(true);
        expect(surface.snapshot()).toMatchObject({
          isOpen: true,
          activeTabId: surface.action.panelTabId({ n: 1 }),
        });
        expect(
          call(() =>
            surface.panel().toggleTab(actionOptions(surface, { n: 1 })),
          ),
        ).toBe(true);
        expect(surface.snapshot().isOpen).toBe(false);
      },
    );

    it.runIf(supports.actionTabs)(
      "gives the action instance with the same key its new params and title",
      async () => {
        const surface = await mount();
        const open = (key: string, n: number, title: string) =>
          call(() =>
            surface.panel().openTab({
              tab: { ...surface.action.tab, availability: "action" },
              key,
              params: { n },
              title,
            }),
          );
        const pluginTabs = () =>
          surface
            .tabs()
            .tabs.flatMap(({ detail, title }) =>
              detail.kind === "plugin" && detail.params !== null
                ? [[title, detail.params]]
                : [],
            );
        expect(open("a", 1, "One")).toBe(true);
        expect(open("b", 1, "Same params")).toBe(true);
        expect(open("a", 2, "Two")).toBe(true);
        expect(pluginTabs()).toEqual([
          ["Two", { n: 2 }],
          ["Same params", { n: 1 }],
        ]);
        expect(surface.tabs().selectedKey).toBe(
          surface.tabs().tabs.find(({ title }) => title === "Two")?.key,
        );
        const before = surface.snapshot();
        expect(open("", 3, "Empty key")).toBe(false);
        expect(surface.snapshot()).toEqual(before);
        expect(
          call(() =>
            surface.panel().toggleTab({
              tab: { ...surface.action.tab, availability: "action" },
              key: "a",
              params: { n: 9 },
            }),
          ),
        ).toBe(true);
        expect(surface.snapshot().isOpen).toBe(false);
      },
    );

    it.runIf(supports.actionTabLifecycle)(
      "shows an open instance's live title and status while another tab is selected",
      async () => {
        const surface = await mount();
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        vi.spyOn(console, "error").mockImplementation(() => {});
        call(() => surface.panel().openTab(actionOptions(surface, { n: 1 })));
        call(() => surface.panel().openTab(actionOptions(surface, { n: 2 })));
        const first = surface.action.panelTabId({ n: 1 });
        const firstTab = () =>
          surface.tabs().tabs.find((tab) => tab.key === first);
        const openedTitle = firstTab()?.title;
        const showForFirst =
          (presentation: ExperimentalTabPresentation) =>
          (params: JsonValue | null) =>
            JSON.stringify(params) === '{"n":1}' ? presentation : {};
        setContractLifecycle({ present: showForFirst({ title: "Building" }) });
        expect(firstTab()).toMatchObject({ title: "Building", status: null });
        setContractLifecycle({
          present: showForFirst({ title: "Built", status: "done" }),
        });
        expect(firstTab()).toMatchObject({ title: "Built", status: "done" });
        expect(
          surface
            .tabs()
            .tabs.find((tab) => tab.key === surface.action.panelTabId({ n: 2 }))
            ?.title,
        ).toBe(openedTitle);
        setContractLifecycle({
          present: () => {
            throw new Error("broken title");
          },
        });
        expect(firstTab()).toMatchObject({ title: openedTitle, status: null });
        expect(warn).toHaveBeenCalled();
      },
    );

    it.runIf(supports.actionTabLifecycle)(
      "runs onClose with the closed instance's params and puts the tab back when it fails",
      async () => {
        const surface = await mount();
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        call(() => surface.panel().openTab(actionOptions(surface, { n: 1 })));
        call(() => surface.panel().openTab(actionOptions(surface, { n: 2 })));
        const first = surface.action.panelTabId({ n: 1 });
        const second = surface.action.panelTabId({ n: 2 });
        const before = surface.snapshot();
        let fail = (_error: Error): void => undefined;
        const close = vi.fn(
          (_params: JsonValue | null) =>
            new Promise<void>((_resolve, reject) => {
              fail = reject;
            }),
        );
        setContractLifecycle({ close });
        call(() => surface.panel().closeTab(first));
        expect(close.mock.calls).toEqual([[{ n: 1 }]]);
        expect(surface.snapshot().tabIds).not.toContain(first);
        await callAsync(async () => fail(new Error("still running")));
        expect(surface.snapshot()).toEqual(before);
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining("still running"),
        );

        setContractLifecycle({ close: () => undefined });
        await callAsync(async () => surface.panel().closeTab(second));
        expect(surface.snapshot().tabIds).not.toContain(second);
        expect(surface.snapshot().tabIds).toContain(first);
      },
    );

    it.runIf(supports.panelTab ?? false)(
      "tells the tab which side panel it is in",
      async () => {
        const surface = await mount();
        call(() => surface.panel().openTab(actionOptions(surface, { n: 1 })));
        const text = (await screen.findByTestId("contract-panel-surface"))
          .textContent;
        expect(JSON.parse(text ?? "null")).toEqual(surface.panelSurface);
      },
    );

    it.runIf(supports.actionTabs)("closes the side panel", async () => {
      const surface = await mount();
      call(() => surface.panel().openTab(actionOptions(surface, { n: 1 })));
      expect(surface.snapshot().isOpen).toBe(true);
      expect(call(() => surface.panel().close())).toBe(true);
      expect(surface.snapshot().isOpen).toBe(false);
    });

    it("declines unknown tabs, wrong contexts and wrong availability without changing state", async () => {
      const surface = await mount();
      if (supports.actionTabs)
        call(() => surface.panel().openTab(actionOptions(surface, { n: 1 })));
      const before = surface.snapshot();
      const declined: ExperimentalOpenTabOptions[] = [
        {
          tab: { ...surface.action.tab, id: "missing", availability: "action" },
        },
        { tab: { ...surface.foreignTab, availability: "action" } },
        { tab: { ...surface.action.tab, availability: "fixed" } },
        ...(surface.fixed === null
          ? []
          : [
              {
                tab: {
                  ...surface.fixed.targeted.tab,
                  availability: "action",
                },
              } as const,
            ]),
      ];
      for (const options of declined) {
        expect(call(() => surface.panel().openTab(options))).toBe(false);
        expect(call(() => surface.panel().toggleTab(options))).toBe(false);
      }
      expect(surface.snapshot()).toEqual(before);
    });

    it.runIf(supports.actionTabs)(
      "lists open tabs and selects or closes them by key, as the tab strip does",
      async () => {
        const surface = await mount();
        call(() => surface.panel().openTab(actionOptions(surface, { n: 1 })));
        call(() => surface.panel().openTab(actionOptions(surface, { n: 2 })));
        const first = surface.action.panelTabId({ n: 1 });
        const second = surface.action.panelTabId({ n: 2 });
        expect(surface.tabs().selectedKey).toBe(second);
        expect(surface.panel().getTabs()).toEqual(surface.tabs());
        expect(
          surface.tabs().tabs.find((tab) => tab.key === first),
        ).toMatchObject({
          closable: true,
          detail: {
            kind: "plugin",
            pluginId: CONTRACT_PLUGIN_ID,
            tab: { ...surface.action.tab, availability: "action" },
            params: { n: 1 },
          },
        });

        expect(call(() => surface.panel().selectTab(first))).toBe(true);
        expect(surface.snapshot().activeTabId).toBe(first);
        expect(surface.tabs().selectedKey).toBe(first);
        expect(call(() => surface.panel().closeTab(first))).toBe(true);
        expect(surface.snapshot().tabIds).not.toContain(first);
        expect(surface.tabs().tabs.map((tab) => tab.key)).not.toContain(first);
        expect(call(() => surface.panel().selectTab("missing"))).toBe(false);
        expect(call(() => surface.panel().closeTab("missing"))).toBe(false);

        call(() => surface.panel().close());
        expect(surface.snapshot().isOpen).toBe(false);
        expect(call(() => surface.panel().selectTab(second))).toBe(true);
        expect(surface.snapshot()).toMatchObject({
          isOpen: true,
          activeTabId: second,
        });
        expect(surface.tabs()).toMatchObject({
          open: true,
          selectedKey: second,
        });
      },
    );

    it.runIf(supports.fixedTabs)(
      "lists fixed tabs as selectable but not closable",
      async () => {
        const surface = await mount();
        const { untargeted } = required(surface.fixed);
        call(() => surface.panel().close());
        const listed = surface
          .tabs()
          .tabs.find((tab) => tab.key === untargeted.panelTabId);
        expect(listed).toMatchObject({
          closable: false,
          detail: {
            kind: "plugin",
            pluginId: CONTRACT_PLUGIN_ID,
            tab: fixedTab(untargeted),
          },
        });
        expect(
          call(() => surface.panel().closeTab(untargeted.panelTabId)),
        ).toBe(false);
        expect(
          call(() => surface.panel().selectTab(untargeted.panelTabId)),
        ).toBe(true);
        expect(surface.snapshot()).toMatchObject({
          isOpen: true,
          activeTabId: untargeted.panelTabId,
        });
        expect(surface.tabs()).toMatchObject({
          open: true,
          selectedKey: untargeted.panelTabId,
        });
      },
    );

    it.runIf(supports.navigation)(
      "opens a terminal, selects its tab and reveals the closed side panel",
      async () => {
        const surface = await mount();
        const { navigate, open } = required(surface.navigation);
        const session = open.terminal;
        vi.spyOn(sdk.terminals, "get").mockResolvedValue(session);
        call(() => surface.panel().close());
        expect(surface.snapshot().isOpen).toBe(false);
        expect(
          await callAsync(() =>
            navigate().experimental_openTerminal({ terminalId: session.id }),
          ),
        ).toBe(true);
        expect(surface.snapshot()).toMatchObject({
          isOpen: true,
          activeTabId: createTerminalFixedPanelTab({ terminalId: session.id })
            .id,
        });
      },
    );

    it.runIf(supports.navigation)(
      "opens a file preview, selects its tab and reveals the closed side panel, reusing the tab for the same file",
      async () => {
        const surface = await mount();
        const { navigate, open } = required(surface.navigation);
        call(() => surface.panel().close());
        const before = surface.snapshot();
        expect(
          call(() => navigate().experimental_openFilePreview(open.file)),
        ).toBe(true);
        const opened = surface.snapshot();
        expect(opened.isOpen).toBe(true);
        expect(opened.activeTabId).not.toBeNull();
        expect(before.tabIds).not.toContain(opened.activeTabId);
        call(() => surface.panel().close());
        expect(
          call(() => navigate().experimental_openFilePreview(open.file)),
        ).toBe(true);
        expect(surface.snapshot()).toEqual(opened);
      },
    );

    it.runIf(supports.navigation)(
      "opens a URL in the panel browser and reveals the closed side panel when the in-app browser is available",
      async () => {
        const surface = await mount();
        const { navigate, open } = required(surface.navigation);
        call(() => surface.panel().close());
        const before = surface.snapshot();
        expect(call(() => navigate().openUrl(open.url))).toBe(true);
        const opened = surface.snapshot();
        expect(opened.isOpen).toBe(true);
        expect(opened.activeTabId).not.toBeNull();
        expect(before.tabIds).not.toContain(opened.activeTabId);
      },
    );

    it.runIf(supports.actionTabs)(
      "routes the panel.toggle command through the controller",
      async () => {
        const surface = await mount();
        call(() => surface.panel().openTab(actionOptions(surface, { n: 1 })));
        const active = surface.snapshot().activeTabId;
        expect(call(() => surface.command("panel.toggle"))).toBe(true);
        expect(surface.snapshot().isOpen).toBe(false);
        expect(call(() => surface.command("panel.toggle"))).toBe(true);
        expect(surface.snapshot().isOpen).toBe(true);
        if (surface.toggleRestoresActiveTab)
          expect(surface.snapshot().activeTabId).toBe(active);
      },
    );
  });
}

interface ContractSecondaryPanelTab {
  tab: { id: string };
  renderContent?: (pane: {
    isFocused: boolean;
    onFocusPane: () => void;
  }) => ReactNode;
}

export function ContractSecondaryPanel({
  activeTab,
  fixedTabs,
  isOpen,
  tabs,
}: {
  activeTab: { id: string } | null;
  fixedTabs: readonly ContractSecondaryPanelTab[];
  isOpen: boolean;
  tabs: readonly ContractSecondaryPanelTab[];
}) {
  if (!isOpen) return null;
  const pane = { isFocused: true, onFocusPane: () => undefined };
  const active = [...fixedTabs, ...tabs].find(
    (tab) => tab.tab.id === activeTab?.id,
  );
  return (
    <aside>
      <TabVisibleContext.Provider value={isOpen}>
        {active?.renderContent?.(pane)}
      </TabVisibleContext.Provider>
    </aside>
  );
}

export interface ContractStateSink {
  current: FixedPanelTabsState | null;
}

function recordState(
  sink: ContractStateSink,
  state: FixedPanelTabsState,
): void {
  sink.current = state;
}

export function ContractStateProbe({
  panelStateId,
  sink,
  syncThreadId,
}: {
  panelStateId: string;
  sink: ContractStateSink;
  syncThreadId: string | null;
}) {
  const state = useFixedPanelTabsState(panelStateId, syncThreadId);
  useLayoutEffect(() => {
    recordState(sink, state);
  });
  return null;
}

export function snapshotFromState(
  sink: ContractStateSink,
): PanelContractSnapshot {
  const state = sink.current;
  if (state === null) throw new Error("state probe has not rendered");
  return {
    isOpen: state.secondary.isOpen,
    activeTabId: state.secondary.isOpen ? state.secondary.activeTabId : null,
    tabIds: state.secondary.tabs.map((tab) => tab.id),
  };
}

export function contractActionPanelTabId(actionId: string) {
  return (params: JsonValue | undefined) =>
    createPluginPanelFixedPanelTab({
      actionId,
      paramsJson: serializePluginPanelParams(params),
      pluginId: CONTRACT_PLUGIN_ID,
      title: "",
    }).id;
}
