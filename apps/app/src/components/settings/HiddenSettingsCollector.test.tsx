// @vitest-environment jsdom

import { useState } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { systemConfigQueryKey } from "@/hooks/queries/query-keys";
import { makeSystemConfig } from "@/test/fixtures/system-config";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { CORE_SETTINGS_SECTIONS } from "@/test/fixtures/settings-sections";
import { loadSettingsVisibilities } from "@/settings-sections/parts";
import { HiddenSettingsCollector } from "./HiddenSettingsCollector";
import type { HiddenSettings } from "@/settings-frame/settings-search";

function renderHiddenSettings(args: {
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

afterEach(cleanup);

describe("HiddenSettingsCollector", () => {
  it("hides the settings that this bb does not have", () => {
    expect(
      renderHiddenSettings({ performanceDiagnosticsAvailable: false }),
    ).toEqual({ updates: ["Plugins"] });
  });

  it("only hides settings that the section lists", () => {
    const hiddenSettings = renderHiddenSettings({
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
