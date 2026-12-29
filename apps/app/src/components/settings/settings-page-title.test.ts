import { describe, expect, it } from "vitest";
import {
  resolveSettingsPageTitle,
  type SettingsPageTitleNames,
} from "./settings-page-title";
import { ALL_SETTINGS_SECTIONS } from "@/test/fixtures/all-settings-sections";

const names: SettingsPageTitleNames = {
  machineName: (hostId) => (hostId === "host_m4" ? "M4" : undefined),
  pluginName: (pluginId) =>
    pluginId === "provider-codex" ? "Codex provider" : undefined,
  projectName: (projectId) => (projectId === "proj_bb" ? "bb" : undefined),
  sections: ALL_SETTINGS_SECTIONS,
};

function trail(pathname: string, search = "") {
  return resolveSettingsPageTitle(pathname, search, names);
}

describe("resolveSettingsPageTitle", () => {
  it("ignores routes outside settings", () => {
    expect(trail("/threads/thr_1")).toBeNull();
    expect(trail("/plugins/provider-codex")).toBeNull();
    expect(trail("/settingsx")).toBeNull();
  });

  it("names the section, with General at the settings root", () => {
    expect(trail("/settings")).toEqual({
      breadcrumbs: [
        { label: "Settings", to: "/settings" },
        { label: "General" },
      ],
      windowTitle: "General · Settings",
    });
    expect(trail("/settings/environment-variables")?.breadcrumbs).toEqual([
      { label: "Settings", to: "/settings" },
      { label: "Environment variables" },
    ]);
  });

  it("puts project and machine pages under their collection", () => {
    expect(trail("/settings/projects/proj_bb")).toEqual({
      breadcrumbs: [
        { label: "Settings", to: "/settings" },
        { label: "Projects", to: "/settings/projects" },
        { label: "bb" },
      ],
      windowTitle: "bb · Settings",
    });
    expect(trail("/settings/machines/host_m4")?.breadcrumbs).toEqual([
      { label: "Settings", to: "/settings" },
      { label: "Machines", to: "/settings/machines" },
      { label: "M4" },
    ]);
  });

  it("stops at the collection while a project or machine name is unknown", () => {
    expect(trail("/settings/projects/proj_missing")?.breadcrumbs).toEqual([
      { label: "Settings", to: "/settings" },
      { label: "Projects", to: "/settings/projects" },
    ]);
    expect(trail("/settings/machines/host_missing")?.breadcrumbs).toEqual([
      { label: "Settings", to: "/settings" },
      { label: "Machines", to: "/settings/machines" },
    ]);
  });

  it("titles plugin settings pages by plugin, and installed details under Installed plugins", () => {
    expect(trail("/settings/plugins/provider-codex")?.breadcrumbs).toEqual([
      { label: "Settings", to: "/settings" },
      { label: "Codex provider" },
    ]);
    expect(
      trail("/settings/plugins/provider-codex", "?view=installed")?.breadcrumbs,
    ).toEqual([
      { label: "Settings", to: "/settings" },
      { label: "Installed plugins", to: "/settings/plugins" },
      { label: "Codex provider" },
    ]);
    expect(trail("/settings/plugins")?.breadcrumbs).toEqual([
      { label: "Settings", to: "/settings" },
      { label: "Installed plugins" },
    ]);
  });
});
