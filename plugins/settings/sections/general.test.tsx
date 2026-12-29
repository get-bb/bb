// @vitest-environment jsdom
/// <reference types="vitest/jsdom" />
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { defaultAppSettings, type AppSettings } from "@bb/domain";
import { makeHost } from "@bb/test-helpers/domain-fixtures";
import type {
  SystemCliCommandStatus,
  SystemInstallCliSkillsResponse,
} from "@bb/server-contract";
import { System } from "@get-bb/plugin";
import { LocalSettings } from "@get-bb/plugin/bb-only";
import { fakeInApp } from "@get-bb/plugin/testing/app";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { choiceOf } from "../testing/choice";
import { fakeGeneral } from "../testing/local-settings";
import {
  always,
  fakeHosts,
  fakeServers,
  hiddenSettings,
  renderSection,
  testConfig,
} from "../testing/render-section";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const showErrorToast = vi.hoisted(() => vi.fn());
vi.mock("@get-bb/plugin/ui", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  showErrorToast,
}));

const LOCAL_URL = "http://localhost:3000/";
const notInstalled: SystemCliCommandStatus = {
  installedPath: null,
  onPath: false,
  shadowedBy: null,
  supported: true,
};
const installed = { ...notInstalled, installedPath: "/bin/bb", onPath: true };

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  jsdom.reconfigure({ url: LOCAL_URL });
});

function fakes(changes: Partial<ReturnType<typeof fakeGeneral>> = {}) {
  const local = { ...fakeGeneral(), ...changes };
  const cli = {
    status: vi.fn(async () => notInstalled),
    install: vi.fn(async () => installed),
    remove: vi.fn(async () => notInstalled),
    skillsStatus: vi.fn(async () => ({
      machines: [
        { hostId: "host-1", status: "installed" as const },
        { hostId: "host-2", status: "outdated" as const },
      ],
    })),
    installSkills: vi.fn(async (): Promise<SystemInstallCliSkillsResponse> => ({
      results: [],
    })),
  };
  const updateGeneral = vi.fn(async (settings: AppSettings) => settings);
  const core = [
    fakeInApp(LocalSettings, local),
    fakeHosts([
      makeHost({ id: "host-1", name: "Laptop" }),
      makeHost({ id: "host-2", name: "Studio" }),
      makeHost({ id: "host-3", name: "Sandbox", type: "ephemeral" }),
    ]),
    fakeInApp(System, {
      observe: () => always(testConfig),
      cli: cli as never,
      settings: { updateGeneral } as never,
    }),
  ];
  return { local, cli, updateGeneral, core };
}

async function show(...args: Parameters<typeof fakes>) {
  const made = fakes(...args);
  await renderSection("general", made.core);
  await screen.findByText("Threads");
  return made;
}

const toggle = (name: string) => screen.getByRole("switch", { name });
const branchPrefix = () =>
  screen.getByRole<HTMLInputElement>("textbox", { name: "New branch prefix" });

describe("what the owner sets", () => {
  it("changes at once and saves next to the other settings", async () => {
    const { updateGeneral } = await show();
    const streamer = toggle("Streamer mode");
    expect(streamer.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(streamer);
    expect(streamer.getAttribute("aria-checked")).toBe("true");
    await waitFor(() =>
      expect(updateGeneral).toHaveBeenCalledWith({
        ...defaultAppSettings,
        streamerMode: true,
      }),
    );
  });

  it("goes back and says so when saving fails", async () => {
    const { updateGeneral } = await show();
    const error = new Error("write failed");
    updateGeneral.mockRejectedValueOnce(error);
    fireEvent.change(branchPrefix(), { target: { value: "team/" } });
    fireEvent.keyDown(branchPrefix(), { key: "Enter" });
    await waitFor(() =>
      expect(showErrorToast).toHaveBeenCalledWith({
        error,
        fallbackMessage: "Failed to update general settings.",
      }),
    );
    expect(branchPrefix().value).toBe(defaultAppSettings.managedBranchPrefix);
  });

  it("refuses a prefix that git would refuse", async () => {
    const { updateGeneral } = await show();
    fireEvent.change(branchPrefix(), { target: { value: "bad prefix/" } });
    expect(branchPrefix().getAttribute("aria-invalid")).toBe("true");
    fireEvent.blur(branchPrefix());
    expect(updateGeneral).not.toHaveBeenCalled();
    expect(branchPrefix().value).toBe(defaultAppSettings.managedBranchPrefix);
  });

  it("is locked for a member, who still sets this browser", async () => {
    const { cli, local } = await show({ isMember: choiceOf(true) });
    expect(toggle("Streamer mode").hasAttribute("disabled")).toBe(true);
    expect(branchPrefix().disabled).toBe(true);
    fireEvent.click(toggle("Navigate to threads on creation"));
    expect(local.goToNewThread.set).toHaveBeenCalledWith(true);
    expect(screen.queryByText("Skills")).toBeNull();
    expect(cli.skillsStatus).not.toHaveBeenCalled();
  });
});

describe("settings that depend on the app", () => {
  it("asks before quitting only while the desktop app shows its own server", async () => {
    const { core } = fakes({ isDesktop: true });
    const shown = await renderSection("general", core, {
      servers: fakeServers("local"),
    });
    expect(
      await screen.findByRole("switch", { name: "Ask before quitting" }),
    ).toBeTruthy();
    shown.unmount();
    await renderSection("general", core, {
      servers: fakeServers("custom"),
    });
    await screen.findByText("Threads");
    expect(screen.queryByText("Ask before quitting")).toBeNull();
  });

  it("offers to rewrite localhost links only away from localhost", async () => {
    await show();
    expect(screen.queryByText("Rewrite localhost links")).toBeNull();
    cleanup();
    jsdom.reconfigure({ url: "http://192.168.1.20:3000/" });
    const { local } = await show();
    expect(
      screen.getByText(
        /http:\/\/localhost:3000\/ → http:\/\/192\.168\.1\.20:3000\//u,
      ),
    ).toBeTruthy();
    fireEvent.click(toggle("Rewrite localhost links"));
    expect(local.rewriteLocalhostLinks.set).toHaveBeenCalled();
  });

  it("hides from search what this app cannot do", async () => {
    const { core, cli } = fakes({ hasAppBrowser: false });
    cli.status.mockResolvedValue({ ...notInstalled, supported: false });
    const hidden = await hiddenSettings("general", core);
    await waitFor(() => expect(cli.status).toHaveBeenCalled());
    await act(async () => {});
    expect(hidden()).toEqual([
      "Ask before quitting",
      "Open links in the in-app browser",
      "Rewrite localhost links",
      "bb CLI",
    ]);
    jsdom.reconfigure({ url: "http://192.168.1.20:3000/" });
    const able = fakes({ isDesktop: true });
    const nothing = await hiddenSettings("general", able.core, {
      servers: fakeServers("local"),
    });
    await waitFor(() => expect(nothing()).toEqual([]));
  });
});

it("removes a link that opens without asking", async () => {
  const { local } = await show();
  local.appLinks.revoke.mockRejectedValueOnce(new Error("storage is full"));
  const remove = await screen.findByRole("button", {
    name: "Remove linear approval",
  });
  fireEvent.click(remove);
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(
      "Couldn't remove app link approval",
      { description: "storage is full" },
    ),
  );
  fireEvent.click(remove);
  expect(await screen.findByText("No apps are always allowed.")).toBeTruthy();
});

describe("the bb CLI", () => {
  it("installs, then shows what is there now", async () => {
    const { cli } = await show();
    const install = await screen.findByRole("button", {
      name: "Install bb CLI",
    });
    cli.status.mockResolvedValue(installed);
    fireEvent.click(install);
    expect(
      await screen.findByRole("button", { name: "Remove bb CLI" }),
    ).toBeTruthy();
    expect(cli.install).toHaveBeenCalledTimes(1);
  });

  it("says when the change fails and reads again", async () => {
    const { cli } = await show();
    const error = new Error("read-only");
    cli.install.mockRejectedValueOnce(error);
    fireEvent.click(
      await screen.findByRole("button", { name: "Install bb CLI" }),
    );
    await waitFor(() =>
      expect(showErrorToast).toHaveBeenCalledWith({
        error,
        fallbackMessage: "Failed to change the bb CLI install.",
      }),
    );
    await waitFor(() => expect(cli.status).toHaveBeenCalledTimes(2));
  });

  it("installs the skills on the chosen machines and tells how each went", async () => {
    const { cli } = await show();
    expect(
      await screen.findByText("Installed on 1 of 2 machines"),
    ).toBeTruthy();
    cli.installSkills.mockResolvedValueOnce({
      results: [
        { hostId: "host-1", hostName: "Laptop", ok: true },
        {
          hostId: "host-2",
          hostName: "Studio",
          ok: false,
          errorMessage: "disk full",
        },
      ],
    } as SystemInstallCliSkillsResponse);
    fireEvent.click(
      screen.getByRole("button", { name: "Install bb CLI skills" }),
    );
    expect(screen.queryByRole("checkbox", { name: "Sandbox" })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Install" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(cli.installSkills).toHaveBeenCalledWith({
      hostIds: ["host-1", "host-2"],
    });
    expect(toast.success).toHaveBeenCalledWith(
      "Installed the bb CLI skills on Laptop",
    );
    expect(toast.error).toHaveBeenCalledWith("Studio: disk full");
    await waitFor(() => expect(cli.skillsStatus).toHaveBeenCalledTimes(2));
    await act(async () => {});
  });
});
