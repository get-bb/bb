// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SystemAiServicesResponse } from "@bb/server-contract";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { writeCachedAiServicesView } from "@/lib/ai-services-cache";
import {
  AiServicesSettingsSection,
  automaticServiceFor,
} from "./AiServicesSettingsSection";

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

interface RecordedRequest {
  url: string;
  method: string;
  body: string;
}

const TEST_SUCCESS = (): Response =>
  Response.json({
    ok: true,
    pluginId: "bb-ai",
    serviceId: "bb",
    displayName: "bb cloud",
    text: "Add a dark mode toggle",
    durationMs: 412,
  });

function stubFetch(
  testResponse: () => Response = TEST_SUCCESS,
): RecordedRequest[] {
  const requests: RecordedRequest[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request =
        input instanceof Request
          ? input
          : new Request(new URL(String(input), "http://bb.test"), init);
      const url = new URL(request.url).pathname;
      const text = await request.text();
      requests.push({ url, method: request.method, body: text });
      if (url === "/api/v1/system/ai-services/selection") {
        const body = JSON.parse(text);
        return Response.json({
          ...VIEW,
          selections: { ...VIEW.selections, [body.task]: body.selection },
        });
      }
      if (url === "/api/v1/system/ai-services/test") {
        return testResponse();
      }
      return Response.json(VIEW);
    }),
  );
  return requests;
}

async function findEnabledButton(name: string): Promise<HTMLButtonElement> {
  const button = await screen.findByRole<HTMLButtonElement>("button", {
    name,
  });
  await vi.waitFor(() => expect(button.disabled).toBe(false));
  return button;
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("AiServicesSettingsSection", () => {
  it("resolves Automatic to the first ready compatible service", () => {
    expect(automaticServiceFor(VIEW, "thread-title")?.id).toBe("bb");
    expect(automaticServiceFor(VIEW, "voice")).toBeNull();
  });

  it("shows each task's choice, including a selection whose plugin is gone", async () => {
    stubFetch();
    const { wrapper } = createQueryClientTestHarness();
    render(<AiServicesSettingsSection />, { wrapper });

    const titles = await screen.findByRole("button", { name: "Thread titles" });
    await vi.waitFor(() => expect(titles.textContent).toContain("Automatic"));
    expect(
      screen.getByRole("button", { name: "Commit messages" }).textContent,
    ).toContain("OpenRouter");
    expect(
      screen.getByRole("button", { name: "Voice input" }).textContent,
    ).toContain("Unavailable plugin");
    expect(screen.getByText(/Using bb cloud\./u)).toBeTruthy();
  });

  it("offers only services that handle the task and saves the choice", async () => {
    const requests = stubFetch();
    const { wrapper } = createQueryClientTestHarness();
    render(<AiServicesSettingsSection />, { wrapper });

    const trigger = await screen.findByRole("button", { name: "Voice input" });
    await vi.waitFor(() =>
      expect(trigger.textContent).toContain("Unavailable plugin"),
    );
    fireEvent.pointerDown(trigger, { button: 0 });
    expect(
      await screen.findByRole("menuitem", { name: /^Codex/u }),
    ).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: /^bb cloud/u })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: /^OpenRouter/u })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: /^Off/u }));

    await vi.waitFor(() => {
      const put = requests.find(
        (request) => request.url === "/api/v1/system/ai-services/selection",
      );
      expect(JSON.parse(put?.body ?? "null")).toEqual({
        task: "voice",
        selection: { mode: "off" },
      });
    });
    await vi.waitFor(() => expect(trigger.textContent).toContain("Off"));
  });

  it("runs a test and shows the reply", async () => {
    stubFetch();
    const { wrapper } = createQueryClientTestHarness();
    render(<AiServicesSettingsSection />, { wrapper });

    fireEvent.click(await findEnabledButton("Test thread titles"));
    expect(
      await screen.findByText(
        /Test: “Add a dark mode toggle” from bb cloud in 412 ms\./u,
      ),
    ).toBeTruthy();
  });

  it("shows why a test failed when the service could not answer", async () => {
    stubFetch(() =>
      Response.json({
        ok: false,
        message: "Codex: Run `codex login` to sign in",
        durationMs: 3,
      }),
    );
    const { wrapper } = createQueryClientTestHarness();
    render(<AiServicesSettingsSection />, { wrapper });

    fireEvent.click(await findEnabledButton("Test commit messages"));
    expect(
      await screen.findByText(
        /Test failed: Codex: Run `codex login` to sign in/u,
      ),
    ).toBeTruthy();
  });

  it("shows the error when the test request itself fails", async () => {
    stubFetch(() =>
      Response.json(
        { code: "internal_error", message: "The sample prompt is empty" },
        { status: 500 },
      ),
    );
    const { wrapper } = createQueryClientTestHarness();
    render(<AiServicesSettingsSection />, { wrapper });

    fireEvent.click(await findEnabledButton("Test thread titles"));
    expect(
      await screen.findByText(/Test failed: .*The sample prompt is empty/u),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Test thread titles" }).textContent,
    ).toBe("Test");
  });

  it("shows last visit's rows while the view reloads, then enables them in place", async () => {
    writeCachedAiServicesView(VIEW);
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        await released;
        return Response.json(VIEW);
      }),
    );
    const { wrapper } = createQueryClientTestHarness();
    render(<AiServicesSettingsSection />, { wrapper });

    const titles = screen.getByRole<HTMLButtonElement>("button", {
      name: "Thread titles",
    });
    const test = screen.getByRole<HTMLButtonElement>("button", {
      name: "Test thread titles",
    });
    expect(titles.textContent).toContain("Automatic");
    expect(screen.getByText(/Using bb cloud\./u)).toBeTruthy();
    expect(titles.disabled).toBe(true);
    expect(test.disabled).toBe(true);

    release();
    await vi.waitFor(() => expect(titles.disabled).toBe(false));
    expect(test.disabled).toBe(false);
    expect(screen.getByRole("button", { name: "Thread titles" })).toBe(titles);
  });

  it("reserves each row's Test button while the first load is pending", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => undefined)),
    );
    const { wrapper } = createQueryClientTestHarness();
    render(<AiServicesSettingsSection />, { wrapper });

    for (const name of ["Test thread titles", "Test commit messages"]) {
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name }).disabled,
      ).toBe(true);
    }
    expect(
      screen.queryByRole("button", { name: "Test voice input" }),
    ).toBeNull();
  });
});
