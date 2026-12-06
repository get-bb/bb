// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";

const app = await loadPluginApp(() => import("./app"));

afterEach(cleanup);

function agent(
  id: string,
  name: string,
  status: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    id,
    name,
    version: "1.0.0",
    description: `${name} description`,
    repository: null,
    website: null,
    authors: [],
    license: null,
    launch: {
      kind: "npx" as const,
      package: `${id}@1.0.0`,
      args: [],
      env: {},
    },
    binaryPlatforms: [],
    providerId: `acp-${id}`,
    status,
    command: `npx -y ${id}@1.0.0`,
    icon: null,
    ...overrides,
  };
}

function registry(
  agents: unknown[],
  error: string | null = null,
): { fetchedAt: number; error: string | null; agents: unknown[] } {
  return { fetchedAt: 1, error, agents };
}

describe("ACP agent registry settings", () => {
  it("adds an agent and shows the server's new list, and shows the reason when a change fails", async () => {
    const addRegistryAgent = vi.fn((input: unknown) => {
      if (JSON.stringify(input) === JSON.stringify({ id: "goose" })) {
        throw new Error("The custom agents setting is not valid JSON.");
      }
      return registry([
        agent("claude-acp", "Claude Agent", "added"),
        agent("goose", "Goose", "available"),
      ]);
    });
    const slot = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        rpc: {
          listRegistry: () =>
            registry([
              agent("claude-acp", "Claude Agent", "available"),
              agent("goose", "Goose", "available"),
            ]),
          addRegistryAgent,
        },
      },
    );
    await waitFor(() => expect(slot.getByText("Claude Agent")).toBeTruthy());

    fireEvent.click(slot.getByRole("button", { name: "Add Claude Agent" }));
    await waitFor(() =>
      expect(
        slot.getByRole("button", { name: "Remove Claude Agent" }),
      ).toBeTruthy(),
    );
    expect(addRegistryAgent.mock.calls[0]?.[0]).toEqual({ id: "claude-acp" });

    fireEvent.click(slot.getByRole("button", { name: "Add Goose" }));
    await waitFor(() =>
      expect(slot.getByRole("alert").textContent).toContain(
        "The custom agents setting is not valid JSON.",
      ),
    );
    expect(slot.getByRole("button", { name: "Add Goose" })).toBeTruthy();
  });
});
