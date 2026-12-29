// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { defaultAppTheme } from "@bb/domain";
import { createDeferredPromise } from "@bb/test-helpers";
import { Composer, System, Theme } from "@get-bb/plugin";
import { LocalSettings } from "@get-bb/plugin/bb-only";
import { fakeInApp } from "@get-bb/plugin/testing/app";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fakeAppearance,
  fakePluginChoices,
  pluginChoice,
} from "../testing/local-settings";
import { always, renderSection, testConfig } from "../testing/render-section";

const showErrorToast = vi.hoisted(() => vi.fn());
vi.mock("@get-bb/plugin/ui", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  showErrorToast,
}));

afterEach(async () => {
  cleanup();
  vi.clearAllMocks();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
});

const config = {
  ...testConfig,
  appearance: { ...defaultAppTheme, faviconColor: "red" as const },
  customThemes: ["mine"],
  pluginThemes: [
    {
      id: "plugin:pack:ocean",
      pluginId: "pack",
      name: "Ocean",
      description: null,
    },
  ],
};

async function show(changes: Partial<ReturnType<typeof fakeAppearance>> = {}) {
  const local = { ...fakeAppearance(), ...changes };
  const saved = createDeferredPromise<typeof defaultAppTheme>();
  const set = vi.fn(() => saved.promise);
  const open = vi.fn();
  const { unmount } = await renderSection("appearance", [
    fakeInApp(System, { observe: () => always(config) }),
    fakeInApp(Theme, { set }),
    fakeInApp(Composer, { open }),
    fakeInApp(LocalSettings, local),
  ]);
  return { ...local, open, saved, set, unmount };
}

const menuButton = (name: string) =>
  screen.findByRole<HTMLButtonElement>("button", { name });

async function openMenu(name: string) {
  fireEvent.pointerDown(await menuButton(name), {
    button: 0,
    pointerType: "mouse",
  });
  return screen.findByRole("menu");
}

describe("palette", () => {
  it("keeps the preview in place after selecting a palette so the commit does not flash", async () => {
    const { palettePreview, set } = await show();
    await openMenu("Palette");
    expect(palettePreview.prepare).toHaveBeenCalledWith(
      expect.arrayContaining(["nord", "mine", "plugin:pack:ocean"]),
    );

    const item = screen.getByRole("menuitem", { name: /Nord/u });
    fireEvent.focus(item);
    expect(palettePreview.show).toHaveBeenLastCalledWith("nord");
    palettePreview.show.mockClear();
    fireEvent.click(item);
    fireEvent.blur(item);

    expect(set).toHaveBeenCalledWith({ themeId: "nord", faviconColor: "red" });
    expect(palettePreview.show).not.toHaveBeenCalledWith(null);
  });

  it("waits for a save, and goes back when it fails", async () => {
    const { palettePreview, saved } = await show();
    await openMenu("Palette");
    fireEvent.click(screen.getByRole("menuitem", { name: /Nord/u }));
    const button = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Palette",
      hidden: true,
    });
    await waitFor(() => expect(button.disabled).toBe(true));
    const error = new Error("offline");
    await act(async () => saved.reject(error));
    expect(button.disabled).toBe(false);
    expect(palettePreview.show).toHaveBeenLastCalledWith(null);
    expect(showErrorToast).toHaveBeenCalledWith({
      error,
      fallbackMessage: "Failed to update appearance.",
    });
  });

  it("ends the preview when the page closes", async () => {
    const { palettePreview, unmount } = await show();
    await menuButton("Palette");
    expect(palettePreview.show).not.toHaveBeenCalled();
    unmount();
    expect(palettePreview.show).toHaveBeenCalledExactlyOnceWith(null);
  });

  it("starts a thread that makes a new palette", async () => {
    const { open } = await show();
    await openMenu("Palette");
    fireEvent.click(screen.getByRole("menuitem", { name: "Create" }));
    expect(open).toHaveBeenCalledWith({
      focusPrompt: true,
      initialPrompt: expect.stringContaining("bb theme dir"),
    });
  });

  it("can only be changed by the owner", async () => {
    const isMember = fakeAppearance().isMember;
    isMember.set(true);
    await show({ isMember });
    expect((await menuButton("Palette")).disabled).toBe(true);
    expect((await menuButton("Favicon color")).disabled).toBe(true);
    expect((await menuButton("Theme")).disabled).toBe(false);
  });
});

it("keeps the palette when the favicon color changes", async () => {
  const { set } = await show();
  await openMenu("Favicon color");
  fireEvent.click(screen.getByRole("menuitem", { name: "Teal" }));
  expect(set).toHaveBeenCalledWith({
    themeId: defaultAppTheme.themeId,
    faviconColor: "teal",
  });
});

it("changes what is kept in this browser", async () => {
  const { colorScheme, dimInactiveSplits, pluginChoices, sidebarFooter } =
    await show({
      pluginChoices: fakePluginChoices([
        pluginChoice({ id: "list", group: "interface", menuLabel: "List" }),
        pluginChoice({ id: "shell", group: "markdown", menuLabel: "Shell" }),
        pluginChoice({ id: "md", menuLabel: "Opener" }),
      ]),
    });
  await openMenu("Theme");
  fireEvent.click(screen.getByRole("menuitem", { name: "Dark" }));
  expect(colorScheme.set).toHaveBeenCalledWith("dark");
  expect((await menuButton("Theme")).textContent).toBe("Dark");

  fireEvent.click(screen.getByRole("switch", { name: "Fade inactive splits" }));
  expect(dimInactiveSplits.set).toHaveBeenCalledWith(false);

  await openMenu("Shell");
  fireEvent.click(screen.getByRole("menuitem", { name: /^Notes/u }));
  expect(pluginChoices.choose).toHaveBeenCalledWith("shell", "notes");
  expect(screen.getByRole("button", { name: "List" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Opener" })).toBeNull();

  const usage = screen.getByRole<HTMLButtonElement>("switch", {
    name: "Show Usage in footer",
  });
  expect(usage.disabled).toBe(true);
  fireEvent.click(
    screen.getByRole("switch", { name: "Show Mobile apps in footer" }),
  );
  expect(sidebarFooter.setShown).toHaveBeenCalledWith("builtin:mobile", false);
});
