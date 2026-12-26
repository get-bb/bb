// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { getDefaultStore } from "jotai";
import type { ReactNode } from "react";
import type {
  BbDesktopBrowserApi,
  BbDesktopBrowserState,
} from "@bb/desktop-contract";
import type { ExperimentalBrowserRendererProps } from "@get-bb/plugin-sdk";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resetCrashedPluginSlots } from "@/components/plugin/PluginSlotMount";
import { markPluginFrontendsSettled } from "@/lib/plugin-frontend-boot-state";
import {
  removePluginSlotRegistrations,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import {
  createBbDesktopApi,
  createNoopDesktopBrowserApi,
} from "@/test/bb-desktop-test-utils";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { BrowserTabContent } from "./BrowserTabContent";
import { browserRendererProviderAtom } from "./browser-renderer";

const desktopInfo = {
  lastCheckedAt: null,
  latestVersion: null,
  pendingVersion: null,
  platform: "macos" as const,
  updateAvailable: false,
  updateDownloaded: false,
  version: "0.0.0-test",
};
const url = "https://example.com/docs";
const ownAddress = () => screen.queryByLabelText("Address and search bar");

beforeEach(() => {
  window.localStorage.clear();
  markPluginFrontendsSettled();
});

afterEach(() => {
  cleanup();
  removePluginSlotRegistrations("neon");
  resetCrashedPluginSlots("neon");
  getDefaultStore().set(browserRendererProviderAtom, "__automatic__");
  delete window.bbDesktop;
  vi.restoreAllMocks();
});

function drawWith(
  component: (props: ExperimentalBrowserRendererProps) => ReactNode,
) {
  setPluginSlotRegistrations(
    "neon",
    makePluginRegistrationSet({
      browserRenderers: [{ id: "neon", title: "Neon", component }],
    }),
  );
}

function show({
  api = {},
  initialUrl = url,
  ...props
}: {
  api?: Partial<BbDesktopBrowserApi>;
} & Partial<Parameters<typeof BrowserTabContent>[0]> = {}) {
  const stateListeners = new Set<(state: BbDesktopBrowserState) => void>();
  window.bbDesktop = createBbDesktopApi(desktopInfo, {
    ...createNoopDesktopBrowserApi(),
    onState(listener) {
      stateListeners.add(listener);
      return () => stateListeners.delete(listener);
    },
    ...api,
  });
  render(
    <BrowserTabContent
      tabId="browser:test"
      initialUrl={initialUrl}
      addressFocusRequest={null}
      canShowNativeBrowserView
      visibilityCoordinator={null}
      environmentId={null}
      threadId="thread-1"
      onUpdate={() => {}}
      onOpenInNewTab={null}
      {...props}
    />,
  );
  return (state: Partial<BbDesktopBrowserState>) =>
    act(() => {
      for (const listener of stateListeners) {
        listener({
          tabId: "browser:test",
          url,
          title: "Docs",
          isLoading: false,
          canGoBack: true,
          canGoForward: false,
          errorText: null,
          ...state,
        });
      }
    });
}

it("draws bb's own browser until a plugin draws it, and again when the user picks it", () => {
  show();
  expect(ownAddress()).toBeTruthy();
  act(() => drawWith(({ page }) => <p>Neon {page.url}</p>));
  expect(screen.getByText(`Neon ${url}`)).toBeTruthy();
  expect(ownAddress()).toBeNull();
  act(() => getDefaultStore().set(browserRendererProviderAtom, "__builtin__"));
  expect(ownAddress()).toBeTruthy();
});

it("goes back to bb's own browser when the plugin's one crashes", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  drawWith(() => {
    throw new Error("no address");
  });
  show();
  expect(ownAddress()).toBeTruthy();
});

it("shows the page only where the plugin puts it", () => {
  const coordinator = { show: vi.fn(), hide: vi.fn(), release: vi.fn() };
  drawWith(() => <p>No room</p>);
  show({ visibilityCoordinator: coordinator });
  expect(coordinator.show).not.toHaveBeenCalled();
  act(() => drawWith(({ PageView }) => <PageView />));
  expect(coordinator.show).toHaveBeenCalledWith(
    "browser:test",
    expect.any(Function),
    { focus: false },
  );
});

it("shows the plugin's own words when there is no page, and tells it what the page does", () => {
  drawWith(({ page, PageView }) => (
    <>
      <p>
        {page.title ?? "untitled"}, back {String(page.canGoBack)}
      </p>
      <PageView>{page.error ?? "Nothing here"}</PageView>
    </>
  ));
  const emitState = show({ initialUrl: "" });
  expect(screen.getByText("Nothing here")).toBeTruthy();
  emitState({});
  expect(screen.queryByText("Nothing here")).toBeNull();
  expect(screen.getByText("Docs, back true")).toBeTruthy();
  emitState({ errorText: "ERR_FAILED" });
  expect(screen.getByText("ERR_FAILED")).toBeTruthy();
});

it("goes where the plugin says, and refuses an empty address", () => {
  const navigate = vi.fn();
  const onOpenInNewTab = vi.fn();
  const results: (boolean | undefined)[] = [];
  drawWith((props) => (
    <button
      type="button"
      onClick={() => {
        results.push(
          props.navigate(" "),
          props.navigate("example.com"),
          props.openInNewTab?.("two words"),
        );
      }}
    >
      Go
    </button>
  ));
  show({ api: { navigate }, onOpenInNewTab });
  fireEvent.click(screen.getByText("Go"));
  expect(results).toEqual([false, true, true]);
  expect(navigate.mock.calls).toEqual([
    [{ tabId: "browser:test", url: "https://example.com" }],
  ]);
  expect(onOpenInNewTab).toHaveBeenCalledWith(
    "https://www.google.com/search?q=two%20words",
  );
});

it("asks the plugin to focus the address until it says that it did", () => {
  const onAddressFocusRequestConsumed = vi.fn();
  const addressFocusRequest = { requestId: 1, tabId: "browser:test" };
  drawWith(({ autoFocusAddress, onAutoFocusAddressHandled }) => (
    <button type="button" onClick={onAutoFocusAddressHandled}>
      Focus {String(autoFocusAddress)}
    </button>
  ));
  show({ addressFocusRequest, onAddressFocusRequestConsumed });
  fireEvent.click(screen.getByText("Focus true"));
  expect(onAddressFocusRequestConsumed).toHaveBeenCalledWith(
    addressFocusRequest,
  );
});

it("ends the plugin's search when the page goes away", () => {
  const findInPage = vi.fn();
  const stopFindInPage = vi.fn();
  drawWith(({ find }) =>
    find === null ? (
      <p>Nothing to search</p>
    ) : (
      <button
        type="button"
        onClick={() => {
          find.search("needle");
          find.previous();
        }}
      >
        Find
      </button>
    ),
  );
  const emitState = show({ api: { findInPage, stopFindInPage } });
  fireEvent.click(screen.getByText("Find"));
  const search = { tabId: "browser:test", text: "needle" };
  expect(findInPage.mock.calls).toEqual([
    [{ ...search, forward: true, newSession: true }],
    [{ ...search, forward: false, newSession: false }],
  ]);
  expect(stopFindInPage).not.toHaveBeenCalled();
  emitState({ url: "" });
  expect(screen.getByText("Nothing to search")).toBeTruthy();
  expect(stopFindInPage).toHaveBeenCalledOnce();
});

it("keeps bb's own notice above the page while an agent controls the tab", async () => {
  const releaseControl = vi.fn();
  drawWith(({ PageView }) => <PageView />);
  show({
    api: {
      releaseControl,
      getControl: async () => ({
        tabId: "browser:test",
        threadId: "thread-1",
        control: {
          leaseId: "lease-1",
          controllerLabel: "Browser agent",
          expiresAt: Date.now() + 60_000,
        },
      }),
    },
  });
  await waitFor(() =>
    expect(
      screen.getByText("Browser agent is controlling this tab"),
    ).toBeTruthy(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  expect(releaseControl).toHaveBeenCalledWith("browser:test");
});
