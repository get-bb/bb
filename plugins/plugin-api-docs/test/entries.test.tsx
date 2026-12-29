// @vitest-environment jsdom

import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import {
  createFakePluginHost,
  startPlugin,
} from "@get-bb/plugin/bb-only/testing";
import { loadPluginApp, renderSlot } from "@get-bb/plugin/bb-only/testing/app";
import { afterEach, expect, it } from "vitest";
import server from "../server";
import { pluginSurfaceAgentContext } from "../src/agent-reference";
import { SURFACES_BY_ID } from "../src/surfaces";

const app = await loadPluginApp(() => import("../app"));

afterEach(cleanup);

it("gives the agent the context of a mentioned surface and refuses unknown ones", async () => {
  const { bb, harness } = createFakePluginHost();
  await startPlugin(server, { bb });
  const id = [...SURFACES_BY_ID.keys()][0]!;
  const provider = harness.registrations.mentionProviders[0]!;
  expect(provider.id).toBe("surface");
  expect(await provider.resolve(id)).toEqual({
    context: pluginSurfaceAgentContext(id),
  });
  await expect(provider.resolve("nope")).rejects.toThrow(
    "Unknown Plugin Guide surface: nope",
  );
});

it("keeps the page's address in step with the slide on screen", async () => {
  const panel = app.navPanels[0]!;
  expect(panel).toMatchObject({
    id: "plugin-api",
    title: "Plugin Guide",
    icon: "plugin-api-docs/guide",
    path: "plugin-api",
  });
  const slot = renderSlot(
    panel,
    { subPath: "" },
    {
      sdk: {
        plugins: {
          list: async () => ({ plugins: [] }),
          catalog: { search: async () => ({ results: [], collections: [] }) },
        },
      } as never,
    },
  );
  fireEvent.click(slot.getByLabelText("Next surface"));
  await waitFor(() =>
    expect(slot.navigateCalls).toEqual([
      {
        method: "toPluginPanel",
        path: "plugin-api",
        options: { subPath: expect.any(String), replace: true },
      },
    ]),
  );
});
