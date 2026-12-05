import { describe, expect, it, vi } from "vitest";
import type { BaseWindow, MenuItemConstructorOptions } from "electron";

vi.mock("electron", () => ({
  app: { name: "bb" },
  Menu: { sendActionToFirstResponder: vi.fn() },
}));

import { Menu } from "electron";

import {
  buildApplicationMenuTemplate,
  SET_SERVER_URL_MENU_LABEL,
  type InstallApplicationMenuArgs,
} from "../src/menu.js";
import { DEFAULT_APPLICATION_MENU_ACCELERATORS } from "../src/desktop-menu-shortcuts.js";
import { buildDesktopServerChoices } from "../src/server-list.js";
import {
  createServerTargetStore,
  BUILTIN_SERVER_NAME,
} from "../src/server-target.js";

function menuArgs(
  reloadWindow: InstallApplicationMenuArgs["reloadWindow"],
  overrides: Partial<InstallApplicationMenuArgs> = {},
): InstallApplicationMenuArgs {
  return {
    accelerators: {
      closeWindowOrSideTab: undefined,
      createNewWindow: undefined,
      forceReloadWindow: undefined,
      openNewTab: undefined,
      openNewThread: undefined,
      openSettings: undefined,
      reloadWindow: undefined,
      reopenClosedTab: undefined,
    },
    closeWindowOrSideTab: () => {},
    connectServersSkipReason: null,
    createNewWindow: () => {},
    isMac: true,
    showBuiltinServer: true,
    toggleBuiltinServer: () => {},
    openAbout: () => {},
    openNewTab: () => {},
    openNewThread: () => {},
    openLocalLogs: () => {},
    openSettings: () => {},
    reopenClosedTab: () => {},
    reloadWindow,
    zoomFocusedPage: () => {},
    selectServer: () => {},
    servers: [{ checked: true, id: "builtin", name: BUILTIN_SERVER_NAME }],
    setServerUrl: () => {},
    signInToConnect: () => {},
    addServer: () => {},
    ...overrides,
  };
}

function findServerSubmenu(
  template: MenuItemConstructorOptions[],
): MenuItemConstructorOptions[] {
  const windowMenu = template.find((item) => item.label === "Window");
  const windowSubmenu = windowMenu?.submenu as MenuItemConstructorOptions[];
  const serverMenu = windowSubmenu.find((item) => item.label === "Server");
  return serverMenu?.submenu as MenuItemConstructorOptions[];
}

function findDesktopSettingsServerSubmenu(
  template: MenuItemConstructorOptions[],
): MenuItemConstructorOptions[] {
  const appSubmenu = template[0]?.submenu as MenuItemConstructorOptions[];
  const desktopSettingsMenu = appSubmenu.find(
    (item) => item.label === "Desktop Settings",
  );
  const desktopSettingsSubmenu =
    desktopSettingsMenu?.submenu as MenuItemConstructorOptions[];
  const serverMenu = desktopSettingsSubmenu.find(
    (item) => item.label === "Server",
  );
  return serverMenu?.submenu as MenuItemConstructorOptions[];
}

describe("application menu", () => {
  it("closes a native panel when Electron omits its window", () => {
    vi.mocked(Menu.sendActionToFirstResponder).mockClear();
    const closeWindowOrSideTab = vi.fn();
    const template = buildApplicationMenuTemplate(
      menuArgs(() => {}, { closeWindowOrSideTab }),
    );
    const fileMenu = template.find((item) => item.label === "File");
    const submenu = fileMenu?.submenu as MenuItemConstructorOptions[];
    const closeWindow = submenu.find((item) => item.label === "Close Window");

    closeWindow?.click?.({} as never, null as never, {} as never);

    expect(Menu.sendActionToFirstResponder).toHaveBeenCalledWith(
      "performClose:",
    );
    expect(closeWindowOrSideTab).not.toHaveBeenCalled();
  });

  it("shows the bound reload shortcuts without globally stealing browser commands", () => {
    const reloadWindow = vi.fn();
    const template = buildApplicationMenuTemplate(
      menuArgs(reloadWindow, {
        accelerators: {
          ...DEFAULT_APPLICATION_MENU_ACCELERATORS,
          forceReloadWindow: "F5",
          reloadWindow: "Alt+CommandOrControl+L",
        },
      }),
    );
    const viewMenu = template.find((item) => item.label === "View");
    const submenu = viewMenu?.submenu as MenuItemConstructorOptions[];
    const reload = submenu.find((item) => item.label === "Reload");
    const forceReload = submenu.find((item) => item.label === "Force Reload");
    const focusedWindow = {} as BaseWindow;

    expect(reload?.accelerator).toBe("Alt+CommandOrControl+L");
    expect(reload?.registerAccelerator).toBe(false);
    expect(forceReload?.accelerator).toBe("F5");
    expect(forceReload?.registerAccelerator).toBe(false);
    reload?.click?.({} as never, focusedWindow, {} as never);
    forceReload?.click?.({} as never, focusedWindow, {} as never);
    expect(reloadWindow).toHaveBeenNthCalledWith(1, focusedWindow, false);
    expect(reloadWindow).toHaveBeenNthCalledWith(2, focusedWindow, true);
  });

  it.each([
    { selectedId: "builtin", enabled: false },
    { selectedId: "connect:office", enabled: true },
    { selectedId: "custom:office", enabled: true },
  ])(
    "enables editing only a selected saved or Connect server ($selectedId)",
    ({ selectedId, enabled }) => {
      const template = buildApplicationMenuTemplate(
        menuArgs(() => {}, {
          servers: [
            {
              checked: selectedId === "builtin",
              id: "builtin",
              name: BUILTIN_SERVER_NAME,
            },
            {
              checked: selectedId === "connect:office",
              id: "connect:office",
              name: "Connect Office",
            },
            {
              checked: selectedId === "custom:office",
              id: "custom:office",
              name: "Office",
            },
          ],
        }),
      );
      for (const submenu of [
        findServerSubmenu(template),
        findDesktopSettingsServerSubmenu(template),
      ]) {
        expect(
          submenu.find((item) => item.label === SET_SERVER_URL_MENU_LABEL)
            ?.enabled,
        ).toBe(enabled);
      }
    },
  );
});

it.each([
  { active: true, alternatives: 1, show: false, custom: false, visible: true },
  { active: true, alternatives: 0, show: false, custom: false, visible: true },
  {
    active: false,
    alternatives: 1,
    show: false,
    custom: false,
    visible: false,
  },
  { active: false, alternatives: 1, show: true, custom: false, visible: true },
  { active: false, alternatives: 1, show: false, custom: true, visible: false },
])(
  "shares native and palette visibility: %j",
  async ({ active, alternatives, show, custom, visible }) => {
    const store = createServerTargetStore({
      storagePath: "/test/server-target.json",
      fs: {
        mkdir: async () => undefined,
        readFile: async () => "",
        writeFile: async () => undefined,
      },
    });
    const connect = {
      handle: "laptop",
      name: "Laptop",
      url: "https://laptop.getbb.app",
    };
    if (alternatives) {
      if (custom) await store.setCustomServerUrl("https://custom.example");
      else await store.setConnectServer(connect);
    }
    if (active) await store.setTarget("builtin");
    await store.setShowBuiltinServer(show);
    const choices = buildDesktopServerChoices(
      store,
      alternatives && !custom ? [connect] : [],
      "http://127.0.0.1:38886",
    );
    expect(choices.some((choice) => choice.id === "builtin")).toBe(visible);
    expect(choices.filter((choice) => choice.active)).toHaveLength(1);
    const template = buildApplicationMenuTemplate(
      menuArgs(() => {}, {
        showBuiltinServer: show,
        servers: choices.map(({ id, name, active }) => ({
          id,
          name,
          checked: active,
        })),
      }),
    );
    for (const items of [
      findServerSubmenu(template),
      findDesktopSettingsServerSubmenu(template),
    ]) {
      expect(
        items.filter((item) => item.type === "radio").map((item) => item.label),
      ).toEqual(choices.map((choice) => choice.name));
      expect(items.find((item) => item.type === "checkbox")?.enabled).toBe(
        !active,
      );
      expect(items.filter((item) => item.type === "radio")).toHaveLength(
        alternatives + Number(visible),
      );
    }
  },
);
