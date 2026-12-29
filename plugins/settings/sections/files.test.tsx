// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { Navigate } from "@get-bb/plugin";
import { LocalSettings } from "@get-bb/plugin/bb-only";
import { fakeInApp } from "@get-bb/plugin/testing/app";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fakeOpenTargets,
  fakePluginChoices,
  pluginChoice,
} from "../testing/local-settings";
import { renderSection } from "../testing/render-section";

const showErrorToast = vi.hoisted(() => vi.fn());
vi.mock("@get-bb/plugin/ui", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  showErrorToast,
}));
const openUrl = vi.fn(() => true);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function show({
  openTargets = fakeOpenTargets(),
  pluginChoices = fakePluginChoices([]),
} = {}) {
  await renderSection("files", [
    fakeInApp(Navigate, { openUrl }),
    fakeInApp(LocalSettings, { openTargets, pluginChoices }),
  ]);
  return { openTargets, pluginChoices };
}

async function pick(menu: string, option: RegExp) {
  fireEvent.pointerDown(await screen.findByRole("button", { name: menu }), {
    button: 0,
    pointerType: "mouse",
  });
  fireEvent.click(await screen.findByRole("menuitem", { name: option }));
}

describe("default apps", () => {
  it("requests local helper access only after the user clicks Enable", async () => {
    const { openTargets } = await show({
      openTargets: fakeOpenTargets({
        access: "permission-required",
        connected: false,
      }),
    });
    const enable = await screen.findByRole("button", { name: "Enable" });
    expect(openTargets.requestAccess).not.toHaveBeenCalled();
    fireEvent.click(enable);
    await waitFor(() =>
      expect(openTargets.requestAccess).toHaveBeenCalledTimes(1),
    );
    fireEvent.click(screen.getByRole("link", { name: "Setup guide" }));
    expect(openUrl).toHaveBeenCalledWith(
      expect.stringContaining("docs/multiple-devices.md"),
    );
  });

  it("explains denied access without retrying it", async () => {
    const { openTargets } = await show({
      openTargets: fakeOpenTargets({ access: "denied", connected: false }),
    });
    const blocked = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Blocked",
    });
    expect(blocked.disabled).toBe(true);
    expect(screen.queryByText(/allow local network access/i)).not.toBeNull();
    expect(openTargets.requestAccess).not.toHaveBeenCalled();
  });

  it("says why it could not connect and lets the user try again", async () => {
    const openTargets = fakeOpenTargets({ connected: false });
    const error = new Error("offline");
    openTargets.requestAccess.mockRejectedValue(error);
    await show({ openTargets });
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(showErrorToast).toHaveBeenCalledWith({
        error,
        fallbackMessage: "Failed to connect to bb on this device",
      }),
    );
    expect(await screen.findByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("changes the app that opens a folder", async () => {
    const { openTargets } = await show();
    await pick("Directory default", /^VS Code/u);
    expect(openTargets.choose).toHaveBeenCalledWith("directory", "vscode");
    expect(
      screen.getByRole("button", { name: "Directory default" }).textContent,
    ).toBe("VS Code");
  });

  it("says when no app can open a file", async () => {
    await show({
      openTargets: fakeOpenTargets({ file: { options: [], selected: null } }),
    });
    const menu = await screen.findByRole("button", { name: "File default" });
    expect(menu.textContent).toBe("Unavailable");
    fireEvent.pointerDown(menu, { button: 0, pointerType: "mouse" });
    expect((await screen.findByRole("note")).textContent).toBe(
      "No local app can open files.",
    );
  });

  it("shows nothing on a device without bb", async () => {
    await show({
      openTargets: fakeOpenTargets({ access: "unavailable", connected: false }),
      pluginChoices: fakePluginChoices([pluginChoice({})]),
    });
    expect(await screen.findByText("File openers")).toBeTruthy();
    expect(screen.queryByText("Default apps")).toBeNull();
  });
});

it("changes the plugin that opens a kind of file", async () => {
  const { pluginChoices } = await show({
    pluginChoices: fakePluginChoices([
      pluginChoice({ id: "md", label: ".md", menuLabel: "Opener for .md" }),
      pluginChoice({ id: "shell", group: "markdown", menuLabel: "Shell" }),
    ]),
  });
  await pick("Opener for .md", /^Notes/u);
  expect(pluginChoices.choose).toHaveBeenCalledWith("md", "notes");
  expect(
    screen.getByRole("button", { name: "Opener for .md" }).textContent,
  ).toContain("Notes");
  expect(screen.queryByRole("button", { name: "Shell" })).toBeNull();
});
