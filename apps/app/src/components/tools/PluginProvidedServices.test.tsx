// @vitest-environment jsdom
import type { PluginServiceInfo } from "@bb/server-contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { sdk } from "@bb/app-kit/sdk";
import { makePluginListItem } from "@/test/fixtures/plugins";
import { PluginProvidedServices } from "./PluginProvidedServices";

const service = (change: Partial<PluginServiceInfo> = {}) => ({
  id: "ai-services",
  on: "server" as const,
  plugins: ["bb--ai-services", "my-ai"],
  version: "1.0",
  description: null,
  core: false,
  active: "bb--ai-services",
  selected: null,
  members: [],
  ...change,
});

function show(pluginId: string) {
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <PluginProvidedServices
        plugin={makePluginListItem({
          id: pluginId,
          context: {
            state: "standby",
            provides: ["ai-services"],
            requires: [],
            missing: [],
          },
        })}
      />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("switches a service to this plugin and back to the default", async () => {
  let current = service();
  vi.spyOn(sdk.plugins, "listServices").mockImplementation(async () => [
    current,
  ]);
  const use = vi
    .spyOn(sdk.plugins, "chooseService")
    .mockImplementation(async ({ pluginId }) => {
      current = service({
        active: pluginId ?? "bb--ai-services",
        selected: pluginId,
      });
      return [current];
    });
  show("my-ai");

  await screen.findByText("Provided by bb--ai-services");
  fireEvent.click(
    screen.getByRole("button", { name: "Use this plugin for ai-services" }),
  );
  await screen.findByText("Provided by this plugin");
  fireEvent.click(
    screen.getByRole("button", { name: "Use the default for ai-services" }),
  );
  await screen.findByText("Provided by bb--ai-services");
  expect(use.mock.calls.map(([args]) => args)).toEqual([
    { service: "ai-services", pluginId: "my-ai" },
    { service: "ai-services", pluginId: null },
  ]);
});

it("asks for a choice when several plugins provide a service", async () => {
  vi.spyOn(sdk.plugins, "listServices").mockResolvedValue([
    service({ id: "clock", plugins: ["hourglass", "sundial"], active: null }),
  ]);
  show("sundial");
  await screen.findByText(
    "Not in use until you choose. Also offered by hourglass",
  );
  screen.getByRole("button", { name: "Use this plugin for clock" });
});

it("offers no choice for the default provider", async () => {
  vi.spyOn(sdk.plugins, "listServices").mockResolvedValue([service()]);
  show("bb--ai-services");
  await screen.findByText("Provided by this plugin");
  expect(screen.queryByRole("button")).toBeNull();
});

it("shows nothing for services of other plugins", async () => {
  const list = vi
    .spyOn(sdk.plugins, "listServices")
    .mockResolvedValue([service()]);
  show("other");
  await waitFor(() => expect(list).toHaveBeenCalled());
  expect(screen.queryByText("ai-services")).toBeNull();
});
