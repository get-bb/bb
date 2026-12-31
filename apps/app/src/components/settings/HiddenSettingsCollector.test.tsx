// @vitest-environment jsdom
/// <reference types="vitest/jsdom" />

import { useState } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  systemCliCommandQueryKey,
  systemConfigQueryKey,
} from "@/hooks/queries/query-keys";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { makeSystemConfig } from "@/test/fixtures/system-config";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { CORE_SETTINGS_SECTIONS } from "@/test/fixtures/settings-sections";
import { loadSettingsVisibilities } from "@/settings-sections/parts";
import { HiddenSettingsCollector } from "./HiddenSettingsCollector";
import type { HiddenSettings } from "@/settings-frame/settings-search";

const LOCAL_URL = "http://localhost:3000/";

function renderHiddenSettings(args: {
  cliCommandSupported: boolean;
  performanceDiagnosticsAvailable: boolean;
}): HiddenSettings {
  const { queryClient, wrapper } = createQueryClientTestHarness({
    queries: { staleTime: Infinity },
  });
  queryClient.setQueryData(
    systemConfigQueryKey(),
    makeSystemConfig({
      performanceDiagnosticsAvailable: args.performanceDiagnosticsAvailable,
    }),
  );
  queryClient.setQueryData(systemCliCommandQueryKey(), {
    installedPath: null,
    onPath: false,
    shadowedBy: null,
    supported: args.cliCommandSupported,
  });
  let latest: HiddenSettings = {};
  function Collected() {
    const [hidden, setHidden] = useState<HiddenSettings>({});
    latest = hidden;
    return (
      <HiddenSettingsCollector
        onChange={setHidden}
        sections={CORE_SETTINGS_SECTIONS}
      />
    );
  }
  render(<Collected />, { wrapper });
  return latest;
}

beforeAll(loadSettingsVisibilities);

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
  jsdom.reconfigure({ url: LOCAL_URL });
});

describe("HiddenSettingsCollector", () => {
  it("hides every conditional setting in a plain browser on localhost without plugins", () => {
    jsdom.reconfigure({ url: LOCAL_URL });

    expect(
      renderHiddenSettings({
        cliCommandSupported: false,
        performanceDiagnosticsAvailable: false,
      }),
    ).toEqual({
      general: [
        "Ask before quitting",
        "Open links in the in-app browser",
        "Rewrite localhost links",
        "bb CLI",
      ],
      appearance: [
        "Navigation",
        "Sidebar thread list",
        "Source code",
        "Diffs",
        "Terminal",
        "Composer",
        "Thread header title",
        "Thread outline",
        "Markdown",
      ],
      files: ["Default apps", "File openers"],
      updates: ["Plugins"],
      experiments: ["Server performance diagnostics"],
    });
  });

  it("shows the settings that the server, the address and plugins allow", () => {
    jsdom.reconfigure({ url: "http://192.168.1.20:3000/" });
    setPluginSlotRegistrations(
      "inkwell",
      makePluginRegistrationSet({
        threadLists: [{ id: "inbox", title: "Inbox", component: () => null }],
        sourceCodeRenderers: [
          { id: "source", title: "Inkwell source", component: () => null },
        ],
        diffRenderers: [
          { id: "diffs", title: "Inkwell diffs", component: () => null },
        ],
        fileOpeners: [
          {
            id: "editor",
            title: "Inkwell editor",
            extensions: ["md"],
            filenames: [],
            component: () => null,
          },
        ],
      }),
    );

    expect(
      renderHiddenSettings({
        cliCommandSupported: true,
        performanceDiagnosticsAvailable: true,
      }),
    ).toEqual({
      general: ["Ask before quitting", "Open links in the in-app browser"],
      appearance: [
        "Navigation",
        "Sidebar thread list",
        "Terminal",
        "Composer",
        "Thread header title",
        "Thread outline",
        "Markdown",
      ],
      files: ["Default apps"],
      updates: ["Plugins"],
      experiments: [],
    });
  });

  it("only hides settings that the section lists", () => {
    const hiddenSettings = renderHiddenSettings({
      cliCommandSupported: false,
      performanceDiagnosticsAvailable: false,
    });
    for (const { id, search } of CORE_SETTINGS_SECTIONS) {
      const titles = search.settings.map((setting) => setting.title);
      expect(titles).toEqual(
        expect.arrayContaining([...(hiddenSettings[id] ?? [])]),
      );
    }
  });
});
