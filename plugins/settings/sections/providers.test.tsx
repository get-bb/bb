// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SystemProviderCatalogEntry } from "@bb/server-contract";
import {
  defaultAppSettings,
  type AppSettings,
  type ProviderInfo,
} from "@bb/domain";
import { makeProviderInfo } from "@bb/test-helpers/domain-fixtures";
import { Providers, System } from "@get-bb/plugin";
import { fakeInApp } from "@get-bb/plugin/testing/app";
import { always, renderSection, testConfig } from "../testing/render-section";
import { reorderProviderIds } from "./providers";

function openActions(name: string) {
  fireEvent.keyDown(
    screen.getByRole("button", { name: `Actions for ${name}` }),
    { key: "Enter" },
  );
}

function provider(id: string, displayName: string): ProviderInfo {
  return makeProviderInfo({
    id,
    displayName,
    logoUrl: null,
    capabilities: {
      supportsThreadArchive: false,
      supportsThreadRename: false,
      supportsServiceTier: false,
      supportsNativeUserQuestion: false,
      supportsFork: false,
      supportsSessionRewind: false,
      modelCatalogScope: "workspace",
      permissionModes: ["full"],
    },
  });
}

async function renderProviders({
  providers = [],
  catalog = [],
  settings = {},
}: {
  providers?: ProviderInfo[];
  catalog?: SystemProviderCatalogEntry[];
  settings?: Partial<AppSettings>;
}) {
  const list = vi.fn(async () => providers);
  const setEnabled = vi.fn(async () => catalog);
  const updateGeneral = vi.fn(async (next: AppSettings) => next);
  const slot = await renderSection("providers", [
    fakeInApp(Providers, { list, catalog: async () => catalog, setEnabled }),
    fakeInApp(System, {
      observe: () =>
        always({
          ...testConfig,
          generalSettings: { ...defaultAppSettings, ...settings },
        }),
      settings: { updateGeneral } as never,
    }),
  ]);
  if (providers[0] !== undefined)
    await screen.findByRole("button", {
      name: `Actions for ${providers[0].displayName}`,
    });
  return { ...slot, list, setEnabled, updateGeneral };
}

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("Providers", () => {
  it("marks an unavailable provider and blocks it as the default", async () => {
    await renderProviders({
      providers: [
        provider("alpha", "Alpha"),
        { ...provider("beta", "Beta"), available: false },
      ],
      settings: { defaultProviderId: "alpha" },
    });
    expect(screen.getByText("Unavailable")).toBeTruthy();
    openActions("Beta");
    expect(
      screen
        .getByRole("menuitemcheckbox", { name: "Default" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it("shows each provider's finished turn display and stores only overrides", async () => {
    const { updateGeneral } = await renderProviders({
      providers: [
        {
          ...provider("claude-code", "Claude Code"),
          completedTurnDisplay: "flat",
        },
        provider("codex", "Codex"),
      ],
      settings: { providerCompletedTurnDisplay: { codex: "flat" } },
    });

    const claudeSwitch = screen.getByRole("switch", {
      name: "Collapse finished Claude Code turns",
    });
    const codexSwitch = screen.getByRole("switch", {
      name: "Collapse finished Codex turns",
    });
    const configuration = screen
      .getByRole("heading", { name: "Configuration" })
      .closest("section");
    if (configuration === null)
      throw new Error("Configuration section missing");
    expect(
      within(configuration).getByText("Collapse finished turns"),
    ).toBeTruthy();
    expect(
      within(configuration).getByRole("switch", {
        name: "Allow faster service tiers",
      }),
    ).toBeTruthy();
    expect(
      within(configuration).getByRole("switch", {
        name: "Collapse finished Codex turns",
      }),
    ).toBe(codexSwitch);
    expect(claudeSwitch.getAttribute("aria-checked")).toBe("false");
    expect(codexSwitch.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(claudeSwitch);
    expect(claudeSwitch.getAttribute("aria-checked")).toBe("true");
    await waitFor(() =>
      expect(updateGeneral).toHaveBeenLastCalledWith({
        ...defaultAppSettings,
        providerCompletedTurnDisplay: {
          codex: "flat",
          "claude-code": "collapse",
        },
      }),
    );
  });

  it("removes an override that matches the provider's own display", async () => {
    const { updateGeneral } = await renderProviders({
      providers: [provider("codex", "Codex")],
      settings: { providerCompletedTurnDisplay: { codex: "flat" } },
    });
    fireEvent.click(
      screen.getByRole("switch", { name: "Collapse finished Codex turns" }),
    );
    await waitFor(() =>
      expect(updateGeneral).toHaveBeenLastCalledWith({
        ...defaultAppSettings,
        providerCompletedTurnDisplay: {},
      }),
    );
  });

  it("keeps a provider with a disabled plugin visible and enables it without navigating away", async () => {
    const { container, setEnabled } = await renderProviders({
      providers: [provider("codex", "Codex")],
      catalog: [
        {
          id: "claude-code",
          displayName: "Claude Code",
          pluginId: "provider-claude-code",
          pluginName: "Claude Code provider",
          pluginEnabled: false,
          enabled: true,
          available: false,
          logoUrl: "/claude.svg",
          info: null,
        },
      ],
    });
    await screen.findByText("Claude Code");
    const section = container.querySelector("section")!;
    expect(
      within(section)
        .getAllByText(/^(Codex|Claude Code)$/)
        .map((row) => row.textContent),
    ).toEqual(["Codex", "Claude Code"]);
    expect(
      screen.queryByRole("button", { name: "Reorder Claude Code" }),
    ).toBeNull();
    expect(
      section.querySelector('[data-provider-logo="/claude.svg"]'),
    ).not.toBeNull();
    openActions("Claude Code");
    fireEvent.click(screen.getByRole("menuitem", { name: "Enable" }));
    await waitFor(() =>
      expect(setEnabled).toHaveBeenCalledWith("claude-code", true),
    );
    openActions("Codex");
    await waitFor(() =>
      expect(
        screen
          .getByRole("menuitem", { name: "Disable" })
          .getAttribute("aria-disabled"),
      ).not.toBe("true"),
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "Disable" }));
    await waitFor(() =>
      expect(setEnabled).toHaveBeenCalledWith("codex", false),
    );
  });

  it("reads again when a provider command changed on a machine", async () => {
    const { list, tell } = await renderProviders({
      providers: [provider("codex", "Codex")],
    });
    expect(list).toHaveBeenCalledTimes(1);
    await tell("provider-cli-status-changed");
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  });

  it("shows the last known providers before bb has answered", async () => {
    await renderProviders({ providers: [provider("codex", "Codex")] });
    cleanup();
    const slot = await renderSection("providers", [
      fakeInApp(Providers, {
        list: () => new Promise<never>(() => {}),
        catalog: () => new Promise<never>(() => {}),
      }),
    ]);
    expect(
      await slot.findByRole("button", { name: "Reorder Codex" }),
    ).toBeTruthy();
  });

  it("builds the complete picker order after a drag", () => {
    expect(
      reorderProviderIds(["alpha", "beta", "gamma"], "gamma", "alpha"),
    ).toEqual(["gamma", "alpha", "beta"]);
    expect(
      reorderProviderIds(["alpha", "beta", "gamma"], "gamma", "gamma"),
    ).toBeNull();
  });
});
