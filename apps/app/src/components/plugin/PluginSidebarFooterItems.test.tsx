// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Provider, createStore } from "jotai";
import {
  sidebarFooterCapacityAtom,
  sidebarFooterOrderAtom,
  sidebarFooterHiddenAtom,
} from "@/components/sidebar/sidebarFooterPreferences";
import { SidebarFooterCustomize } from "@/components/sidebar/SidebarFooterCustomize";
import { SidebarFooterSettings } from "@/components/settings/SidebarFooterSettings";
import type { ReactNode } from "react";
import type {
  ExperimentalSidebarFooterActionContext,
  ExperimentalSidebarFooterDisclosureController,
} from "@get-bb/plugin-sdk";
import { MemoryRouter } from "react-router-dom";
import { TooltipProvider } from "@bb/shared-ui/tooltip";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SidebarMenu, SidebarProvider } from "@/components/ui/sidebar.js";
import {
  resetPluginSlotStoreForTest,
  removePluginSlotRegistrations,
  setLoadingPluginFrontends,
  setPluginSlotRegistrations,
  type PluginRegistrationSet,
} from "@/lib/plugin-slots";
import {
  markPluginFrontendBootStarted,
  markPluginFrontendsSettled,
  resetPluginFrontendBootStateForTest,
} from "@/lib/plugin-frontend-boot-state";
import {
  resetPluginLogoStoreForTest,
  setPluginLogoUrls,
} from "@/lib/plugin-logos";
import {
  PluginSidebarFooterDisclosure,
  PluginSidebarFooterItems,
  usePluginSidebarFooterDisclosure,
} from "./PluginSidebarFooterItems";
import {
  collectPluginAppRegistrations,
  definePluginApp,
} from "@/lib/plugin-app-definition";
import { LocationProbe } from "@/test/location-probe";
import { PluginActionContextProvider } from "@/lib/plugin-action-context-provider";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";

function registrationSet(
  overrides: Partial<PluginRegistrationSet>,
): PluginRegistrationSet {
  return {
    homepageSections: [],
    settingsSections: [],
    navPanels: [],
    threadPanelActions: [],
    sidebarFooterActions: [],
    fileOpeners: [],
    messageDirectives: [],
    ...overrides,
  };
}

function renderWithProviders(ui: ReactNode, store = createStore()) {
  const { wrapper: QueryWrapper } = createQueryClientTestHarness();
  return render(
    <QueryWrapper>
      <Provider store={store}>
        <MemoryRouter>
          <PluginActionContextProvider>
            <TooltipProvider delayDuration={0}>
              <SidebarProvider>
                {ui}
                <LocationProbe />
              </SidebarProvider>
            </TooltipProvider>
          </PluginActionContextProvider>
        </MemoryRouter>
      </Provider>
    </QueryWrapper>,
  );
}

function FooterHarness({
  onCustomize = () => {},
}: {
  onCustomize?: () => void;
}) {
  const disclosure = usePluginSidebarFooterDisclosure();
  return (
    <>
      <PluginSidebarFooterDisclosure
        item={disclosure.activeItem}
        onDismiss={disclosure.dismiss}
      />
      <SidebarMenu>
        <PluginSidebarFooterItems
          onCustomize={onCustomize}
          activeDisclosureKey={disclosure.activeKey}
          onDisclosureCommand={disclosure.handleCommand}
        />
      </SidebarMenu>
    </>
  );
}

function UsageDisclosure({ dismiss }: { dismiss(): void }) {
  return (
    <div>
      <p>Provider usage content</p>
      <button type="button" onClick={dismiss}>
        Dismiss usage
      </button>
    </div>
  );
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  resetPluginSlotStoreForTest();
  resetPluginLogoStoreForTest();
  vi.restoreAllMocks();
});

describe("PluginSidebarFooterItems", () => {
  it("fills the footer to its measured capacity and keeps overflow in More when an icon is removed", () => {
    setPluginSlotRegistrations(
      "example",
      collectPluginAppRegistrations(
        definePluginApp((app) => {
          for (const id of ["one", "two", "three", "four"]) {
            app.experimental_sidebarFooter.register({
              kind: "action",
              id,
              label: `Action ${id}`,
              icon: "Zap",
              onActivate: vi.fn(),
            });
          }
        }),
      ),
    );
    const store = createStore();
    store.set(sidebarFooterHiddenAtom, ["plugin:unloaded/action"]);
    store.set(sidebarFooterCapacityAtom, 5);
    renderWithProviders(<SidebarFooterCustomize onDone={() => {}} />, store);
    const footerIcons = () =>
      Array.from(
        document.querySelectorAll<HTMLElement>("[data-footer-icon]"),
        (element) => element.dataset.footerIcon,
      );
    expect(footerIcons()).toEqual([
      "builtin:mobile",
      "plugin:example/one",
      "plugin:example/two",
      "plugin:example/three",
      "plugin:example/four",
    ]);
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Remove Mobile apps from footer" }),
    );
    expect(
      screen.getByRole("button", { name: "Add Report a bug to footer" }),
    ).toHaveProperty("disabled", true);

    fireEvent.click(
      screen.getByRole("button", { name: "Remove Action two from footer" }),
    );
    expect(store.get(sidebarFooterHiddenAtom)).toEqual([
      "plugin:unloaded/action",
      "builtin:report-bug",
      "plugin:example/two",
    ]);
    expect(footerIcons()).toEqual([
      "builtin:mobile",
      "plugin:example/one",
      "plugin:example/three",
      "plugin:example/four",
    ]);

    fireEvent.click(
      screen.getByRole("button", { name: "Add Action two to footer" }),
    );
    expect(footerIcons()).toEqual([
      "builtin:mobile",
      "plugin:example/one",
      "plugin:example/three",
      "plugin:example/four",
      "plugin:example/two",
    ]);
    expect(
      screen.getByRole("button", { name: "Add Report a bug to footer" }),
    ).toHaveProperty("disabled", true);

    act(() => store.set(sidebarFooterCapacityAtom, 6));
    expect(footerIcons()).toHaveLength(5);
    fireEvent.click(
      screen.getByRole("button", { name: "Add Report a bug to footer" }),
    );
    expect(footerIcons()).toEqual([
      "builtin:mobile",
      "plugin:example/one",
      "plugin:example/three",
      "plugin:example/four",
      "plugin:example/two",
      "builtin:report-bug",
    ]);
    expect(store.get(sidebarFooterHiddenAtom)).toEqual([
      "plugin:unloaded/action",
    ]);
  });

  it("hides the whole footer from More and shows it again", async () => {
    setPluginSlotRegistrations(
      "example",
      collectPluginAppRegistrations(
        definePluginApp((app) => {
          app.experimental_sidebarFooter.register({
            kind: "action",
            id: "action",
            label: "Run action",
            icon: "Zap",
            onActivate: vi.fn(),
          });
        }),
      ),
    );
    const store = createStore();
    store.set(sidebarFooterHiddenAtom, ["plugin:unloaded/action"]);
    renderWithProviders(<FooterHarness />, store);
    const openMore = () =>
      fireEvent.pointerDown(
        screen.getByRole("button", { name: "More footer actions" }),
        { button: 0, ctrlKey: false, pointerType: "mouse" },
      );
    openMore();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Hide footer" }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Run action" })).toBeNull(),
    );
    expect(store.get(sidebarFooterHiddenAtom)).toEqual([
      "plugin:unloaded/action",
      "builtin:mobile",
      "plugin:example/action",
      "builtin:report-bug",
    ]);
    openMore();
    expect(
      await screen.findByRole("menuitem", { name: "Run action" }),
    ).toBeDefined();
    fireEvent.click(screen.getByRole("menuitem", { name: "Show footer" }));
    await screen.findByRole("button", { name: "Run action" });
    expect(store.get(sidebarFooterHiddenAtom)).toEqual([
      "plugin:unloaded/action",
    ]);
  });

  it("prefers the footer action icon over plugin branding", () => {
    setPluginLogoUrls(
      new Map([
        [
          "remote",
          {
            displayName: "Remote",
            icon: "FileText",
            compactIconUrl: null,
            logoUrl: "/api/v1/plugins/remote/assets/logo?h=abc",
            logoDarkUrl: null,
            icons: new Map(),
          },
        ],
      ]),
    );
    setPluginSlotRegistrations(
      "remote",
      registrationSet({
        sidebarFooterActions: [
          {
            id: "open",
            title: "Remote",
            icon: "Smartphone",
            run: () => {},
          },
        ],
      }),
    );

    renderWithProviders(<FooterHarness />);

    expect(screen.getByRole("button", { name: "Remote" }).dataset.testid).toBe(
      "plugin-sidebar-footer-action-remote-open",
    );
    expect(document.querySelector('[data-icon="FileText"]')).toBeNull();
    expect(document.querySelector('[data-icon="Smartphone"]')).not.toBeNull();
    expect(document.querySelector("img")).toBeNull();
  });

  it("contains a throwing run without breaking the sidebar", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    setPluginSlotRegistrations(
      "broken",
      registrationSet({
        sidebarFooterActions: [
          {
            id: "boom",
            title: "Boom",
            icon: "Zap",
            run: () => {
              throw new Error("nope");
            },
          },
        ],
      }),
    );

    renderWithProviders(<FooterHarness />);

    fireEvent.click(screen.getByRole("button", { name: "Boom" }));
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('sidebarFooterAction "boom" failed: nope'),
    );
  });

  it("opens plugin Settings", () => {
    setPluginSlotRegistrations(
      "remote",
      registrationSet({
        sidebarFooterActions: [
          {
            id: "settings",
            title: "Remote settings",
            icon: "Settings",
            run: ({ openSettings }) => openSettings(),
          },
        ],
      }),
    );

    renderWithProviders(<FooterHarness />);
    fireEvent.click(screen.getByRole("button", { name: "Remote settings" }));

    expect(screen.getByTestId("location").textContent).toBe(
      "/settings/plugins/remote",
    );
  });

  it("runs a unified footer action with plugin-detail navigation", () => {
    const onActivate = vi.fn(
      ({ openPluginDetails }: ExperimentalSidebarFooterActionContext) =>
        openPluginDetails(),
    );
    const definition = definePluginApp((app) => {
      app.experimental_sidebarFooter.register({
        kind: "action",
        id: "remote",
        label: "Remote access",
        icon: "Smartphone",
        onActivate,
      });
    });
    setPluginSlotRegistrations(
      "connect",
      collectPluginAppRegistrations(definition),
    );

    renderWithProviders(<FooterHarness />);
    fireEvent.click(screen.getByRole("button", { name: "Remote access" }));

    expect(onActivate).toHaveBeenCalledOnce();
    expect(screen.getByTestId("location").textContent).toBe(
      "/settings/plugins/connect",
    );
  });

  it("toggles and dismisses a disclosure accessibly", () => {
    const definition = definePluginApp((app) => {
      app.experimental_sidebarFooter.register({
        kind: "disclosure",
        id: "usage",
        label: "Provider usage",
        icon: "ChartColumn",
        component: UsageDisclosure,
      });
    });
    const registrations = collectPluginAppRegistrations(definition);
    setPluginLogoUrls(
      new Map([
        [
          "usage-plugin",
          {
            displayName: "Usage plugin",
            icon: "Beaker",
            compactIconUrl: null,
            logoUrl: null,
            logoDarkUrl: null,
            icons: new Map(),
          },
        ],
      ]),
    );
    setPluginSlotRegistrations("usage-plugin", registrations);

    renderWithProviders(<FooterHarness />);

    const trigger = screen.getByRole("button", { name: "Provider usage" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector('[data-icon="ChartColumn"]')).not.toBeNull();
    expect(document.querySelector('[data-icon="Beaker"]')).toBeNull();

    fireEvent.click(trigger);
    expect(screen.getByText("Provider usage content")).toBeDefined();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Dismiss usage" }));
    expect(screen.queryByText("Provider usage content")).toBeNull();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("keeps the tooltip closed when the More drawer returns focus after a touch dismissal", () => {
    const definition = definePluginApp((app) => {
      app.experimental_sidebarFooter.register({
        kind: "disclosure",
        id: "usage",
        label: "Provider usage",
        icon: "ChartColumn",
        component: UsageDisclosure,
      });
    });
    setPluginSlotRegistrations(
      "usage-plugin",
      collectPluginAppRegistrations(definition),
    );

    renderWithProviders(<FooterHarness />);
    const trigger = screen.getByRole("button", { name: "Provider usage" });

    fireEvent.pointerDown(trigger, { pointerType: "touch" });
    fireEvent.pointerUp(trigger, { pointerType: "touch" });
    fireEvent.click(trigger);
    expect(screen.getByText("Provider usage content")).toBeDefined();

    const dismissButton = screen.getByRole("button", { name: "Dismiss usage" });
    fireEvent.pointerDown(dismissButton, { pointerType: "touch" });
    fireEvent.pointerUp(dismissButton, { pointerType: "touch" });
    fireEvent.click(dismissButton);
    expect(document.activeElement).toBe(trigger);
    expect(screen.queryByRole("tooltip")).toBeNull();

    fireEvent.pointerDown(document.body, { pointerType: "touch" });
    fireEvent.pointerUp(document.body, { pointerType: "touch" });
    fireEvent.blur(trigger);
    fireEvent.pointerDown(document.body, { pointerType: "touch" });
    fireEvent.pointerUp(document.body, { pointerType: "touch" });
    trigger.focus();
    fireEvent.focus(trigger);

    expect(document.activeElement).toBe(trigger);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("lets the host coordinate disclosures from multiple plugins", () => {
    let first: ExperimentalSidebarFooterDisclosureController | null = null;
    let second: ExperimentalSidebarFooterDisclosureController | null = null;
    const firstDefinition = definePluginApp((app) => {
      first = app.experimental_sidebarFooter.register({
        kind: "disclosure",
        id: "status",
        label: "First status",
        icon: "ChartColumn",
        component: () => <p>First content</p>,
      });
    });
    const secondDefinition = definePluginApp((app) => {
      second = app.experimental_sidebarFooter.register({
        kind: "disclosure",
        id: "status",
        label: "Second status",
        icon: "ChartColumn",
        component: () => <p>Second content</p>,
      });
    });
    setPluginSlotRegistrations(
      "first-plugin",
      collectPluginAppRegistrations(firstDefinition),
    );
    setPluginSlotRegistrations(
      "second-plugin",
      collectPluginAppRegistrations(secondDefinition),
    );
    renderWithProviders(<FooterHarness />);

    const firstTrigger = screen.getByRole("button", { name: "First status" });
    const secondTrigger = screen.getByRole("button", {
      name: "Second status",
    });

    fireEvent.click(firstTrigger);
    expect(screen.getByText("First content")).toBeDefined();
    expect(firstTrigger.getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(secondTrigger);
    expect(screen.queryByText("First content")).toBeNull();
    expect(screen.getByText("Second content")).toBeDefined();
    expect(firstTrigger.getAttribute("aria-expanded")).toBe("false");
    expect(secondTrigger.getAttribute("aria-expanded")).toBe("true");

    act(() => first!.close());
    expect(screen.getByText("Second content")).toBeDefined();

    act(() => {
      second!.open();
      first!.open();
    });
    expect(screen.getByText("First content")).toBeDefined();
    expect(screen.queryByText("Second content")).toBeNull();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByText("First content")).toBeNull();
  });

  it("moves an open disclosure into More, still opens it there, and restores it through appearance settings", async () => {
    const definition = definePluginApp((app) => {
      app.experimental_sidebarFooter.register({
        kind: "disclosure",
        id: "usage",
        label: "Provider usage",
        icon: "ChartColumn",
        component: () => <p>Usage detail</p>,
      });
    });
    setPluginSlotRegistrations(
      "usage-plugin",
      collectPluginAppRegistrations(definition),
    );
    const store = createStore();
    const onCustomize = vi.fn();
    renderWithProviders(
      <>
        <FooterHarness onCustomize={onCustomize} />
        <SidebarFooterSettings />
      </>,
      store,
    );
    expect(
      screen.getByRole("button", { name: "More footer actions" }),
    ).toBeDefined();
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "More footer actions" }),
      { button: 0, ctrlKey: false, pointerType: "mouse" },
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Customize footer" }),
    );
    await waitFor(() => expect(onCustomize).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("location").textContent).toBe("/");
    fireEvent.click(screen.getByRole("button", { name: "Provider usage" }));
    expect(screen.getByText("Usage detail")).toBeDefined();
    act(() => store.set(sidebarFooterCapacityAtom, 3));
    fireEvent.contextMenu(
      screen.getByRole("button", { name: "Provider usage" }),
    );
    fireEvent.pointerUp(
      await screen.findByRole("menuitem", { name: "Customize footer" }),
      { button: 2, pointerType: "mouse" },
    );
    expect(screen.getByTestId("location").textContent).toBe("/");
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Hide from footer" }),
    );
    await waitFor(() => expect(screen.queryByText("Usage detail")).toBeNull());
    expect(store.get(sidebarFooterHiddenAtom)).toEqual([
      "plugin:usage-plugin/usage",
    ]);
    act(() => store.set(sidebarFooterCapacityAtom, null));
    expect(screen.queryByRole("button", { name: "Provider usage" })).toBeNull();
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "More footer actions" }),
      { button: 0, ctrlKey: false, pointerType: "mouse" },
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Provider usage" }),
    );
    await screen.findByText("Usage detail");
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() =>
      expect(document.activeElement?.id).toBe("sidebar-footer-more"),
    );
    fireEvent.click(
      screen.getByRole("switch", { name: "Show Provider usage in footer" }),
    );
    expect(
      screen.getByRole("button", { name: "Provider usage" }),
    ).toBeDefined();
    expect(
      screen.getByRole("button", { name: "More footer actions" }),
    ).toBeDefined();
  });

  it("keeps hidden actions callable and preserves preferences across plugin reloads", async () => {
    const run = vi.fn();
    const registration = collectPluginAppRegistrations(
      definePluginApp((app) => {
        app.experimental_sidebarFooter.register({
          kind: "action",
          id: "action",
          label: "Run action",
          icon: "Zap",
          onActivate: run,
        });
      }),
    );
    setPluginSlotRegistrations("example", registration);
    const store = createStore();
    store.set(sidebarFooterHiddenAtom, ["plugin:example/action"]);
    store.set(sidebarFooterOrderAtom, [
      "plugin:missing/item",
      "plugin:example/action",
    ]);
    renderWithProviders(<FooterHarness />, store);
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "More footer actions" }),
      { button: 0, ctrlKey: false, pointerType: "mouse" },
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Run action" }),
    );
    expect(run).toHaveBeenCalledTimes(1);
    act(() => removePluginSlotRegistrations("example"));
    expect(
      screen.getByRole("button", { name: "More footer actions" }),
    ).toBeDefined();
    act(() =>
      setPluginSlotRegistrations(
        "new-plugin",
        collectPluginAppRegistrations(
          definePluginApp((app) => {
            app.experimental_sidebarFooter.register({
              kind: "action",
              id: "new",
              label: "New action",
              icon: "Zap",
              onActivate: run,
            });
          }),
        ),
      ),
    );
    expect(screen.getByRole("button", { name: "New action" })).toBeDefined();
    act(() => setPluginSlotRegistrations("example", registration));
    expect(screen.queryByRole("button", { name: "Run action" })).toBeNull();
    expect(store.get(sidebarFooterHiddenAtom)).toEqual([
      "plugin:example/action",
    ]);
    expect(store.get(sidebarFooterOrderAtom)).toEqual([
      "plugin:missing/item",
      "plugin:example/action",
    ]);
  });

  it("orders built-in and plugin shortcuts together and keeps all-hidden actions reachable", async () => {
    const run = vi.fn();
    setPluginSlotRegistrations(
      "example",
      collectPluginAppRegistrations(
        definePluginApp((app) => {
          app.experimental_sidebarFooter.register({
            kind: "action",
            id: "action",
            label: "Run action",
            icon: "Zap",
            onActivate: run,
          });
        }),
      ),
    );
    const store = createStore();
    store.set(sidebarFooterOrderAtom, [
      "builtin:report-bug",
      "plugin:example/action",
      "builtin:settings",
      "builtin:mobile",
    ]);
    const view = renderWithProviders(
      <SidebarMenu>
        <PluginSidebarFooterItems
          onCustomize={vi.fn()}
          activeDisclosureKey={null}
          onDisclosureCommand={vi.fn()}
          builtInActions={[
            { id: "mobile", href: "/settings/mobile", onActivate: run },
            { id: "report-bug", onActivate: run },
          ]}
        />
      </SidebarMenu>,
      store,
    );
    expect(
      [...view.container.querySelectorAll("[data-footer-item]")].map((item) =>
        item.getAttribute("data-footer-item"),
      ),
    ).toEqual([
      "builtin:report-bug",
      "plugin:example/action",
      "builtin:mobile",
    ]);
    expect(
      screen.getByRole("link", { name: "Mobile apps" }).getAttribute("href"),
    ).toBe("/settings/mobile");
    act(() =>
      store.set(sidebarFooterHiddenAtom, [
        "builtin:settings",
        "builtin:mobile",
        "builtin:report-bug",
        "plugin:example/action",
      ]),
    );
    expect(view.container.querySelectorAll("[data-footer-item]")).toHaveLength(
      0,
    );
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "More footer actions" }),
      { button: 0, ctrlKey: false, pointerType: "mouse" },
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Report a bug" }),
    );
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("keeps last boot's plugin rows in Appearance settings while their plugins load", () => {
    const registerRemote = () =>
      setPluginSlotRegistrations(
        "remote",
        registrationSet({
          sidebarFooterActions: [
            {
              id: "open",
              title: "Remote",
              icon: "Smartphone",
              run: () => {},
            },
          ],
        }),
      );
    registerRemote();
    markPluginFrontendBootStarted();
    markPluginFrontendsSettled();
    renderWithProviders(<SidebarFooterSettings />);
    cleanup();

    resetPluginSlotStoreForTest();
    resetPluginFrontendBootStateForTest();
    setLoadingPluginFrontends(["remote"]);
    renderWithProviders(<SidebarFooterSettings />);
    const rows = () =>
      [...document.querySelectorAll("[data-footer-setting]")].map((row) =>
        row.getAttribute("data-footer-setting"),
      );
    const before = rows();
    expect(before).toContain("plugin:remote/open");
    const pendingRow = document.querySelector(
      '[data-footer-setting="plugin:remote/open"]',
    );
    expect(
      screen
        .getByRole("switch", { name: "Show Remote in footer" })
        .hasAttribute("disabled"),
    ).toBe(true);

    act(() => {
      registerRemote();
      setLoadingPluginFrontends([]);
    });
    expect(rows()).toEqual(before);
    expect(
      document.querySelector('[data-footer-setting="plugin:remote/open"]'),
    ).toBe(pendingRow);
    expect(
      screen
        .getByRole("switch", { name: "Show Remote in footer" })
        .hasAttribute("disabled"),
    ).toBe(false);
    resetPluginFrontendBootStateForTest();
    window.localStorage.clear();
  });

  it("applies footer capacity to a remembered row, so its switch does not flip when the plugin loads", () => {
    const registerRemote = () =>
      setPluginSlotRegistrations(
        "remote",
        registrationSet({
          sidebarFooterActions: [
            {
              id: "open",
              title: "Remote",
              icon: "Smartphone",
              run: () => {},
            },
          ],
        }),
      );
    registerRemote();
    markPluginFrontendBootStarted();
    markPluginFrontendsSettled();
    renderWithProviders(<SidebarFooterSettings />);
    cleanup();

    resetPluginSlotStoreForTest();
    resetPluginFrontendBootStateForTest();
    setLoadingPluginFrontends(["remote"]);
    const store = createStore();
    store.set(sidebarFooterCapacityAtom, 1);
    renderWithProviders(<SidebarFooterSettings />, store);
    const remoteSwitch = () =>
      screen.getByRole("switch", { name: "Show Remote in footer" });
    expect(remoteSwitch().getAttribute("aria-checked")).toBe("false");

    act(() => {
      registerRemote();
      setLoadingPluginFrontends([]);
    });
    expect(remoteSwitch().getAttribute("aria-checked")).toBe("false");
    resetPluginFrontendBootStateForTest();
    window.localStorage.clear();
  });
});
