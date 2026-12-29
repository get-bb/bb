// @vitest-environment jsdom

import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SystemAiServicesResponse } from "@bb/server-contract";
import { AiServices } from "@get-bb/plugin";
import { fakeInApp } from "@get-bb/plugin/testing/app";
import { renderSection } from "../testing/render-section";
import { automaticServiceFor } from "./ai-services";

const VIEW: SystemAiServicesResponse = {
  selections: {
    "thread-title": { mode: "automatic" },
    "commit-message": {
      mode: "service",
      pluginId: "my-openrouter",
      serviceId: "openrouter-helper",
    },
    voice: { mode: "service", pluginId: "gone-plugin", serviceId: "gone" },
  },
  services: [
    {
      id: "codex",
      displayName: "Codex",
      pluginId: "provider-codex",
      tasks: ["thread-title", "commit-message", "voice"],
      automaticRank: 2,
      status: { ready: false, message: "Run `codex login` to sign in" },
    },
    {
      id: "bb",
      displayName: "bb cloud",
      pluginId: "bb-ai",
      tasks: ["thread-title", "commit-message"],
      automaticRank: 0,
      status: { ready: true },
    },
    {
      id: "openrouter-helper",
      displayName: "OpenRouter",
      pluginId: "my-openrouter",
      tasks: ["thread-title", "commit-message"],
      automaticRank: 1,
      status: { ready: true },
    },
  ],
};

type Api = Parameters<typeof fakeInApp<typeof AiServices>>[1];

async function renderAiServices(api: Api = {}) {
  let view = VIEW;
  const select: Api["select"] = async ({ task, selection }) => {
    view = { ...view, selections: { ...view.selections, [task]: selection } };
    return view;
  };
  const list = vi.fn(async () => view);
  const slot = await renderSection("ai-services", [
    fakeInApp(AiServices, { list, select, ...api }),
  ]);
  return { ...slot, list };
}

afterEach(cleanup);

describe("AI services", () => {
  it("resolves Automatic to the first ready compatible service", () => {
    expect(automaticServiceFor(VIEW, "thread-title")?.id).toBe("bb");
    expect(automaticServiceFor(VIEW, "voice")).toBeNull();
  });

  it("offers only services that handle the task and saves the choice", async () => {
    const select = vi.fn<NonNullable<Api["select"]>>(
      async ({ task, selection }) => ({
        ...VIEW,
        selections: { ...VIEW.selections, [task]: selection },
      }),
    );
    await renderAiServices({ select });

    const trigger = await screen.findByRole("button", { name: "Voice input" });
    await waitFor(() =>
      expect(trigger.textContent).toContain("Unavailable plugin"),
    );
    fireEvent.pointerDown(trigger, { button: 0 });
    expect(
      await screen.findByRole("menuitem", { name: /^Codex/u }),
    ).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: /^bb cloud/u })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: /^OpenRouter/u })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: /^Off/u }));

    await waitFor(() =>
      expect(select).toHaveBeenCalledWith({
        task: "voice",
        selection: { mode: "off" },
      }),
    );
    await waitFor(() => expect(trigger.textContent).toContain("Off"));
  });

  it("reads again when a plugin or a setting changed", async () => {
    const { list, tell } = await renderAiServices();
    await screen.findByRole("button", { name: "Test commit messages" });
    expect(list).toHaveBeenCalledTimes(1);
    await tell("plugins-changed");
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  });

  it("shows why a test failed when the service could not answer", async () => {
    await renderAiServices({
      test: async () => ({
        ok: false,
        message: "Codex: Run `codex login` to sign in",
        durationMs: 3,
      }),
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Test commit messages" }),
    );
    expect(
      await screen.findByText(
        /Test failed: Codex: Run `codex login` to sign in/u,
      ),
    ).toBeTruthy();
  });

  it("shows the error when the test request itself fails", async () => {
    await renderAiServices({
      test: async () => {
        throw new Error("HTTP 500: The sample prompt is empty");
      },
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Test thread titles" }),
    );
    expect(
      await screen.findByText(/Test failed: .*The sample prompt is empty/u),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Test thread titles" }).textContent,
    ).toBe("Test");
  });
});
