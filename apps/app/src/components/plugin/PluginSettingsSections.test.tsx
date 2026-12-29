// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, expect, it } from "vitest";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { SettingsPluginPage } from "@/settings-sections/parts";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { PluginSettingsSections } from "./PluginSettingsSections";

beforeAll(async () => {
  render(<SettingsPluginPage page="people" />);
  await act(async () => {});
  cleanup();
});
afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
});

it("places mobile plugin sections only on Mobile and removes them when unregistered", async () => {
  setPluginSlotRegistrations(
    "connection",
    makePluginRegistrationSet({
      settingsSections: [
        {
          id: "pair",
          experimental_page: "mobile",
          component: () => <p>Pair this phone</p>,
        },
        { id: "manage", component: () => <p>Manage connection</p> },
      ],
    }),
  );
  const mobile = render(
    <SettingsPluginPage page="mobile" pluginId="connection" />,
  );
  const other = render(<SettingsPluginPage page="mobile" pluginId="other" />);
  const people = render(<SettingsPluginPage page="people" />);
  const plugin = render(<PluginSettingsSections pluginId="connection" />);
  expect(await screen.findByText("Pair this phone")).toBeTruthy();
  expect(mobile.container.textContent).not.toContain("Manage connection");
  expect(other.container.textContent).toBe("");
  expect(people.container.textContent).toBe("");
  expect(plugin.container.textContent).toContain("Manage connection");
  expect(plugin.container.textContent).not.toContain("Pair this phone");
  act(() =>
    setPluginSlotRegistrations("connection", makePluginRegistrationSet()),
  );
  expect(screen.queryByText("Pair this phone")).toBeNull();
});
