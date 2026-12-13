// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import {
  loadPluginApp,
  renderSlot,
  type PluginRpcTestHandlers,
} from "@get-bb/plugin-sdk/testing/app";

import type { rpcContract } from "./server";

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

type Catalog = Awaited<
  ReturnType<PluginRpcTestHandlers<typeof rpcContract>["themeCatalog"]>
>;

const DEFAULT_CATALOG: Catalog = {
  activeThemeId: "default",
  revision: 0,
  themes: [
    {
      id: "default",
      name: "Default",
      light: null,
      dark: null,
    },
    {
      id: "plugin:endless:endless-color",
      name: "Endless Color",
      light: null,
      dark: null,
    },
  ],
};

const ENDLESS_CATALOG: Catalog = {
  ...DEFAULT_CATALOG,
  activeThemeId: "plugin:endless:endless-color",
};

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

let panel: Awaited<ReturnType<typeof loadPluginApp>>["navPanels"][number];

beforeAll(async () => {
  globalThis.ResizeObserver =
    ResizeObserverStub as unknown as typeof ResizeObserver;
  Object.assign(HTMLElement.prototype, {
    scrollIntoView: () => {},
    hasPointerCapture: () => false,
    setPointerCapture: () => {},
    releasePointerCapture: () => {},
  });
  const root = document.documentElement.style;
  const tokens: Record<string, string> = {
    canvas: "#ffffff",
    ink: "#222222",
    sidebar: "#f5f5f5",
    "sidebar-foreground": "#222222",
    card: "#ffffff",
    popover: "#ffffff",
    secondary: "#eeeeee",
    muted: "#e8e8e8",
    "surface-recessed-solid": "#f2f2f2",
    "surface-scrim": "#ffffffee",
    foreground: "#222222",
    "subtle-foreground": "#666666",
    "readback-foreground": "#999999",
    primary: "#444444",
    "file-accent": "#4779a8",
    "timeline-accent": "#4779a8",
    "surface-selected": "#d7e4ef",
    "state-hover": "#eeeeee",
    "state-active": "#dddddd",
    success: "#3b966c",
    warning: "#b56b2c",
    attention: "#c49a32",
    destructive: "#b6383f",
    "pr-merged": "#7550a8",
    "font-sans": "Inter, sans-serif",
    "diff-added": "#3b966c",
    "diff-removed": "#b6383f",
    border: "#cccccc",
    "border-hairline": "#eeeeee",
    "border-seam": "#dddddd",
    "sidebar-border": "#cccccc",
    input: "#aaaaaa",
    ring: "#4779a8",
    "font-mono": "Menlo, monospace",
    "text-sm": "13px",
    "text-sm--line-height": "20px",
    spacing: "4px",
    "tracking-normal": "0em",
    "bb-sidebar-row-height": "28px",
    "icon-stroke-width": "1.75",
    radius: "8px",
    "shadow-x": "0px",
    "shadow-y": "2px",
    "shadow-blur": "0px",
    "shadow-spread": "0px",
    "shadow-color": "#333333",
    "shadow-opacity": "0.15",
  };
  for (const [name, value] of Object.entries(tokens))
    root.setProperty(`--${name}`, value);
  const app = await loadPluginApp(() => import("./app"));
  const registered = app.navPanels.find(({ id }) => id === "preview");
  if (!registered) throw new Error("Theme Preview panel was not registered");
  panel = registered;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  document.documentElement.classList.remove("dark");
  localStorage.removeItem("bb.theme");
});

function renderPreview(
  rpc: PluginRpcTestHandlers<typeof rpcContract>,
  subPath = "thread",
) {
  return renderSlot(panel, { subPath }, { rpc });
}

function themeControl(): HTMLButtonElement {
  const control = document.querySelector<HTMLButtonElement>(
    "[data-tp-theme-control]",
  );
  if (!control) throw new Error("Theme picker control was not rendered");
  return control;
}

function openThemeMenu(): void {
  fireEvent.click(themeControl());
}

function pickOption(option: HTMLElement): void {
  fireEvent.click(option);
}

async function chooseEndlessDark(): Promise<void> {
  const control = themeControl();
  await waitFor(() => expect(control.textContent).toContain("Default"));
  openThemeMenu();
  const options = await screen.findAllByRole("option");
  const endless = options.find((option) =>
    option.textContent?.includes("Endless Color"),
  );
  if (!endless) throw new Error("Endless Color option was not rendered");
  pickOption(endless);
}

describe("Theme Preview", () => {
  it("reserves the picker width while the theme catalog loads", async () => {
    const pending = deferred<Catalog>();
    renderPreview({
      themeCatalog: () => pending.promise,
      setTheme: () => DEFAULT_CATALOG,
    });
    const control = themeControl();
    const width = control.style.width;
    expect(width).toMatch(/^\d+rem$/);
    pending.resolve(DEFAULT_CATALOG);
    await waitFor(() => expect(control.textContent).toContain("Default"));
    expect(control.style.width).toBe(width);
  });

  it("uses light and dark icons while preserving keyboard mode selection", async () => {
    const selections: Array<{ themeId: string }> = [];
    renderPreview({
      themeCatalog: () => DEFAULT_CATALOG,
      setTheme: (selection) => {
        selections.push(selection);
        return DEFAULT_CATALOG;
      },
    });

    await screen.findByRole("combobox", { name: /Default light/i });
    const light = screen.getByRole("button", { name: "Light mode" });
    const dark = screen.getByRole("button", { name: "Dark mode" });
    expect(light.querySelector('[data-tp-mode-icon="light"]')).not.toBeNull();
    expect(dark.querySelector('[data-tp-mode-icon="dark"]')).not.toBeNull();
    expect(light.getAttribute("aria-pressed")).toBe("true");
    expect(dark.getAttribute("aria-pressed")).toBe("false");

    dark.focus();
    expect(document.activeElement).toBe(dark);
    fireEvent.click(dark, { detail: 0 });
    await waitFor(() => {
      expect(selections).toEqual([{ themeId: "default" }]);
      expect(light.hasAttribute("disabled")).toBe(false);
    });
    expect(dark.getAttribute("aria-pressed")).toBe("true");
    expect(light.getAttribute("aria-pressed")).toBe("false");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(localStorage.getItem("bb.theme")).toBe("dark");
    expect(document.documentElement.style.colorScheme).toBe("");

    light.focus();
    fireEvent.click(light, { detail: 0 });
    await waitFor(() =>
      expect(selections).toEqual([
        { themeId: "default" },
        { themeId: "default" },
      ]),
    );
    expect(light.getAttribute("aria-pressed")).toBe("true");
    expect(dark.getAttribute("aria-pressed")).toBe("false");
  });

  it("keeps the last resolved catalog across route remounts instead of flashing an empty picker", async () => {
    const first = renderPreview({
      themeCatalog: () => DEFAULT_CATALOG,
      setTheme: () => DEFAULT_CATALOG,
    });
    await screen.findByRole("combobox", { name: /Default/i });
    first.lifecycle.unmount();

    const refresh = deferred<Catalog>();
    renderPreview({
      themeCatalog: () => refresh.promise,
      setTheme: () => DEFAULT_CATALOG,
    });

    expect(screen.getByRole("combobox", { name: /Default/i })).toBeDefined();
    expect(
      screen.queryByRole("combobox", { name: "Loading themes" }),
    ).toBeNull();
    await act(async () => refresh.resolve(DEFAULT_CATALOG));
  });

  it("queues one immediate refresh when change signals arrive during a stale catalog request", async () => {
    const stale = deferred<Catalog>();
    let catalogCalls = 0;
    const slot = renderPreview({
      themeCatalog: () => {
        catalogCalls += 1;
        return catalogCalls === 1 ? stale.promise : ENDLESS_CATALOG;
      },
      setTheme: () => ENDLESS_CATALOG,
    });

    await waitFor(() => expect(catalogCalls).toBe(1));
    await slot.behavior.emitRealtime("theme-preview:changed", null);
    await slot.behavior.emitRealtime("theme-preview:changed", null);

    await act(async () => stale.resolve(DEFAULT_CATALOG));

    await waitFor(() => expect(catalogCalls).toBe(2));
    expect(
      screen.getByRole("combobox", { name: /Endless Color/i }),
    ).toBeDefined();
    expect(catalogCalls).toBe(2);
  });

  it("times out a stuck catalog request and lets the queued refresh recover", async () => {
    vi.useFakeTimers();
    const stuck = deferred<Catalog>();
    let catalogCalls = 0;
    renderPreview({
      themeCatalog: () => {
        catalogCalls += 1;
        return catalogCalls === 1 ? stuck.promise : ENDLESS_CATALOG;
      },
      setTheme: () => ENDLESS_CATALOG,
    });

    await act(async () => {
      await Promise.resolve();
    });
    expect(catalogCalls).toBe(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });

    expect(catalogCalls).toBe(2);
    expect(
      screen.getByRole("combobox", { name: /Endless Color/i }),
    ).toBeDefined();
  });

  it("owns a visible pending state and blocks duplicate selections", async () => {
    const pending = deferred<Catalog>();
    let selectionCalls = 0;
    renderPreview({
      themeCatalog: () => DEFAULT_CATALOG,
      setTheme: () => {
        selectionCalls += 1;
        return pending.promise;
      },
    });

    await chooseEndlessDark();

    const control = await screen.findByRole("combobox", {
      name: /Applying Endless Color/i,
    });
    expect((control as HTMLButtonElement).disabled).toBe(true);
    expect(control.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(control);
    expect(selectionCalls).toBe(1);
    expect(screen.queryByRole("listbox")).toBeNull();

    await act(async () => pending.resolve(ENDLESS_CATALOG));
    await waitFor(() =>
      expect(
        (
          screen.getByRole("combobox", {
            name: /Endless Color/i,
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false),
    );
  });

  it("keeps a failed selection recoverable beside the owning control", async () => {
    let selectionCalls = 0;
    renderPreview({
      themeCatalog: () => DEFAULT_CATALOG,
      setTheme: () => {
        selectionCalls += 1;
        if (selectionCalls === 1) throw new Error("rpc disconnected");
        return ENDLESS_CATALOG;
      },
    });

    await chooseEndlessDark();

    expect((await screen.findByRole("alert")).textContent).toContain(
      "Theme didn’t apply",
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry theme" }));
    await waitFor(() =>
      expect(
        (
          screen.getByRole("combobox", {
            name: /Endless Color/i,
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false),
    );
    expect(selectionCalls).toBe(2);
  });

  it("releases a never-settling selection when its deadline expires", async () => {
    const stuck = deferred<Catalog>();
    renderPreview({
      themeCatalog: () => DEFAULT_CATALOG,
      setTheme: () => stuck.promise,
    });

    const control = themeControl();
    await waitFor(() => expect(control.textContent).toContain("Default"));

    vi.useFakeTimers();
    openThemeMenu();
    const options = screen.getAllByRole("option");
    const endless = options.find((option) =>
      option.textContent?.includes("Endless Color"),
    );
    if (!endless) throw new Error("Endless Color option was not rendered");
    pickOption(endless);

    expect(control.disabled).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });

    expect(control.disabled).toBe(false);
    expect(screen.getByRole("alert").textContent).toContain(
      "Theme didn’t apply",
    );
  });
});
