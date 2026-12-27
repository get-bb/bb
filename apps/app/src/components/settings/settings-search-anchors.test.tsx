// @vitest-environment jsdom
/// <reference types="vitest/jsdom" />

import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { TooltipProvider } from "@bb/shared-ui/tooltip";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { FullPage } from "@/views/SettingsView.stories";
import {
  type SettingsNavSection,
  getSettingsSectionPath,
} from "@/lib/settings-sections";
import { CORE_SETTINGS_SECTIONS } from "@/test/fixtures/settings-sections";

const LOCAL_URL = "http://localhost:3000/";
const REMOTE_URL = "http://192.168.1.20:3000/";

const sectionsWithSettings = CORE_SETTINGS_SECTIONS.filter(
  (section) => section.search.settings.length > 0,
);

function registerReplacementPlugin() {
  for (const pluginId of ["inkwell", "quill"]) {
    setPluginSlotRegistrations(
      pluginId,
      makePluginRegistrationSet({
        threadLists: [{ id: "inbox", title: "Inbox", component: () => null }],
        experimentalSidebarNavigations: [
          {
            id: "nav",
            title: `${pluginId} nav`,
            placement: "list",
            component: () => null,
          },
        ],
        sourceCodeRenderers: [
          { id: "source", title: `${pluginId} source`, component: () => null },
        ],
        diffRenderers: [
          { id: "diffs", title: `${pluginId} diffs`, component: () => null },
        ],
        terminalRenderers: [
          {
            id: "terminal",
            title: `${pluginId} terminal`,
            component: () => null,
          },
        ],
        composers: [
          {
            id: "composer",
            title: `${pluginId} composer`,
            component: () => null,
          },
        ],
        threadHeaderTitles: [{ id: "title", component: () => null }],
        threadRailOutlines: [{ id: "outline", component: () => null }],
        fileOpeners: [
          {
            id: "editor",
            title: `${pluginId} editor`,
            extensions: ["md"],
            filenames: [],
            component: () => null,
          },
        ],
        codeFenceRenderers: [
          { id: "shell", languages: ["bash"], component: () => null },
        ],
      }),
    );
  }
}

function renderSection(section: SettingsNavSection) {
  render(
    <MemoryRouter initialEntries={[getSettingsSectionPath(section.id)]}>
      <TooltipProvider>
        <FullPage />
      </TooltipProvider>
    </MemoryRouter>,
  );
}

function missingAnchors(titles: readonly string[]): string[] {
  const rendered = new Set(
    [...document.querySelectorAll<HTMLElement>("[data-settings-anchor]")].map(
      (element) => element.dataset.settingsAnchor,
    ),
  );
  return titles.filter((title) => !rendered.has(title));
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  resetPluginSlotStoreForTest();
  jsdom.reconfigure({ url: LOCAL_URL });
});

describe("settings search index", () => {
  it.each(sectionsWithSettings)(
    "renders every $label setting once each condition is met",
    async (section) => {
      jsdom.reconfigure({ url: REMOTE_URL });
      registerReplacementPlugin();
      renderSection(section);

      const titles = section.search.settings.map((setting) => setting.title);
      await waitFor(() => {
        expect(missingAnchors(titles)).toEqual([]);
      });
    },
  );
});
