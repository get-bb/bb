// @vitest-environment jsdom

import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { whenCriticalLoadsSettled } from "./lib/split-prefetch";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { AppRoutes } from "./App";
import { loadSettingsViews } from "./settings-sections/parts";

vi.mock("./components/layout/AppLayout", () => ({
  AppLayout: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("./views/SettingsView", () => ({
  SettingsView: () => <h1>Settings</h1>,
}));
vi.mock("./views/ToolsView", () => ({
  PluginsView: ({ detailKey }: { detailKey?: string }) => (
    <h1>Plugin detail: {detailKey}</h1>
  ),
}));
vi.mock("./views/SplitWorkspaceRoute", () => ({
  default: () => <h1>App workspace</h1>,
}));

function HistoryBackButton() {
  const navigate = useNavigate();
  return <button onClick={() => void navigate(-1)}>Back</button>;
}

function LocationPath() {
  const location = useLocation();
  return (
    <span>
      {location.pathname}
      {location.search}
      {location.hash}
    </span>
  );
}

beforeAll(loadSettingsViews, 60_000);
afterAll(() => whenCriticalLoadsSettled());
afterEach(cleanup);

describe("legacy resource redirects", () => {
  it.each(["github", "plugin with spaces"])(
    "opens workspace installed detail for %s alongside Settings routes",
    async (pluginId) => {
      const settingsPath = `/settings/plugins/${encodeURIComponent(pluginId)}`;
      render(
        <MemoryRouter
          initialEntries={[
            settingsPath,
            `/plugins/${encodeURIComponent(pluginId)}?view=installed&from=bookmark#details`,
          ]}
          initialIndex={1}
        >
          <AppRoutes />
          <LocationPath />
          <HistoryBackButton />
        </MemoryRouter>,
      );
      expect(
        await screen.findByRole("heading", {
          name: `Plugin detail: ${pluginId}`,
        }),
      ).toBeTruthy();
      expect(
        screen.getByText(
          `/plugins/${encodeURIComponent(pluginId)}?view=installed&from=bookmark#details`,
        ),
      ).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Back" }));
      expect(
        await screen.findByRole("heading", { name: "Settings" }),
      ).toBeTruthy();
      expect(screen.getByText(settingsPath)).toBeTruthy();
    },
  );

  it.each([
    ["/plugins/bb--marketplace/browse", "/plugins"],
    [
      "/plugins/bb--marketplace/browse?sort=name#catalog",
      "/plugins?sort=name#catalog",
    ],
    ["/plugins?view=installed", "/plugins?view=installed"],
    [
      "/plugins/bb--marketplace/browse/author/org%2Fteam?sort=name#top",
      "/plugins?sort=name&author=org%2Fteam#top",
    ],
    [
      "/plugins/bb--marketplace/browse/entry/github?listing=bb-official",
      "/plugins/github?listing=bb-official",
    ],
    ["/skills", "/plugins/bb--skills/library"],
    ["/skills?view=library#top", "/plugins/bb--skills/library/my-skills#top"],
    [
      "/skills/local%3Aexample",
      "/plugins/bb--skills/library/skill/local%3Aexample",
    ],
    ["/settings/usage", "/settings/plugins/bb--provider-usage"],
    ["/settings/plugins", "/settings/plugins"],
    ["/extensions?view=installed#catalog", "/plugins?view=installed#catalog"],
    ["/extensions/plugins", "/plugins"],
    [
      "/extensions/plugins/browse?sort=name#catalog",
      "/plugins?sort=name#catalog",
    ],
    [
      "/extensions/plugins/browse/?sort=name#catalog",
      "/plugins?sort=name#catalog",
    ],
    [
      "/extensions/plugins/github?view=installed#configuration",
      "/plugins/github?view=installed#configuration",
    ],
    ["/extensions/skills", "/plugins/bb--skills/library"],
    [
      "/extensions/skills/library/skill_abc123?source=local#details",
      "/plugins/bb--skills/library/skill/skill_abc123?source=local#details",
    ],
    [
      "/extensions/skills/installed/skill_abc123",
      "/plugins/bb--skills/library/skill/skill_abc123",
    ],
    ["/extensions/skills/registry", "/plugins/bb--skills/library/registry"],
    [
      "/extensions/skills/registry/moss-skills%2Fmoss-notes",
      "/plugins/bb--skills/library/registry/moss-skills%2Fmoss-notes",
    ],
    ["/tools", "/plugins"],
    ["/tools/plugins/browse", "/plugins"],
    ["/tools/plugins/browse/?sort=name#catalog", "/plugins?sort=name#catalog"],
    [
      "/tools/plugins/github?view=installed#configuration",
      "/plugins/github?view=installed#configuration",
    ],
    [
      "/tools/skills/installed/skill_abc123?source=local#details",
      "/plugins/bb--skills/library/skill/skill_abc123?source=local#details",
    ],
    ["/tools/automations", "/plugins/automations/automations"],
    [
      "/tools/automations?view=browse",
      "/plugins/automations/automations/browse",
    ],
    ["/tools/automations/browse", "/plugins/automations/automations/browse"],
    ["/automations", "/plugins/automations/automations"],
    [
      "/tools/automations/proj_1/auto_1",
      "/plugins/automations/automations/proj_1/auto_1",
    ],
    [
      "/tools/automations/proj_1/auto_1/edit",
      "/plugins/automations/automations/proj_1/auto_1/edit",
    ],
    [
      "/automations/proj_1/auto_1",
      "/plugins/automations/automations/proj_1/auto_1",
    ],
  ])("redirects %s to %s", async (entry, expected) => {
    render(
      <MemoryRouter initialEntries={[entry]}>
        <AppRoutes />
        <LocationPath />
      </MemoryRouter>,
    );

    expect(await screen.findByText(expected)).toBeTruthy();
  });
});
