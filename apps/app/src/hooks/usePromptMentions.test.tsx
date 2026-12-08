// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sdk } from "@/lib/sdk";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { makeSystemConfig } from "@/test/fixtures/system-config";
import type { PluginMentionTrigger } from "@bb/client-core";
import {
  usePromptMentions,
  usePromptMentionTriggers,
} from "./usePromptMentions";

vi.mock("@/lib/sdk", () => ({
  sdk: { system: { config: vi.fn() } },
}));

function responseJson(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function urlForFetchInput(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const NO_MENTION: {
  mention: { text: string; trigger: PluginMentionTrigger } | null;
} = { mention: null };

describe("usePromptMentions", () => {
  it("reports refreshing while newer results load behind the current ones", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(makeSystemConfig());
    let releaseSecondSearch: (() => void) | null = null;
    let searchCount = 0;
    const searchResponse = (title: string) =>
      responseJson({
        ok: true,
        groups: [
          {
            pluginId: "github",
            providerId: "issues",
            label: "GitHub issues",
            items: [
              {
                itemId: `issue:${title}`,
                title,
                subtitle: "owner/repo",
                icon: null,
              },
            ],
          },
        ],
      });
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = urlForFetchInput(input);
      if (url === "/api/v1/plugins/contributions") {
        return Promise.resolve(
          responseJson({
            threadActions: [],
            mentionProviders: [
              {
                pluginId: "github",
                id: "issues",
                label: "GitHub issues",
                triggers: ["#"],
              },
            ],
          }),
        );
      }
      if (url.startsWith("/api/v1/plugins/mentions/search?")) {
        searchCount += 1;
        if (searchCount === 1) {
          return Promise.resolve(searchResponse("#42 Fix login bug"));
        }
        return new Promise<Response>((resolve) => {
          releaseSecondSearch = () =>
            resolve(searchResponse("#43 Fix logout bug"));
        });
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { wrapper } = createQueryClientTestHarness();
    const { result, rerender } = renderHook(
      ({
        mention,
      }: {
        mention: { text: string; trigger: PluginMentionTrigger } | null;
      }) => ({
        triggers: usePromptMentionTriggers(),
        ...usePromptMentions(
          { projectId: "proj_1", environmentId: null },
          mention,
        ),
      }),
      { wrapper, initialProps: NO_MENTION },
    );
    await waitFor(() => {
      expect(result.current.triggers).toContain("#");
    });

    rerender({ mention: { text: "42", trigger: "#" } });
    await waitFor(() => {
      expect(result.current.results.suggestions).toHaveLength(1);
    });
    expect(result.current.isRefreshing).toBe(false);

    rerender({ mention: { text: "43", trigger: "#" } });
    await waitFor(() => {
      expect(releaseSecondSearch).not.toBeNull();
      expect(result.current.isRefreshing).toBe(true);
    });
    expect(result.current.isLoading).toBe(false);
    expect(result.current.results.suggestions).toHaveLength(1);

    act(() => {
      releaseSecondSearch?.();
    });
    await waitFor(() => {
      expect(result.current.isRefreshing).toBe(false);
    });
  });

  it("queries each matching provider independently and renders fast groups while slow providers refresh", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(makeSystemConfig());
    let releaseSlow: (() => void) | null = null;
    const requestedUrls: string[] = [];
    const groupResponse = (
      pluginId: string,
      providerId: string,
      label: string,
      title: string,
    ) =>
      responseJson({
        ok: true,
        groups: [
          {
            pluginId,
            providerId,
            label,
            items: [
              {
                itemId: `${providerId}:${title}`,
                title,
                subtitle: null,
                icon: null,
              },
            ],
          },
        ],
      });

    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = urlForFetchInput(input);
      if (url === "/api/v1/plugins/contributions") {
        return Promise.resolve(
          responseJson({
            threadActions: [],
            mentionProviders: [
              {
                pluginId: "slow-plugin",
                id: "slow",
                label: "Slow",
                triggers: ["#"],
              },
              {
                pluginId: "fast-plugin",
                id: "fast",
                label: "Fast",
                triggers: ["#"],
              },
            ],
          }),
        );
      }
      if (url.startsWith("/api/v1/plugins/mentions/search?")) {
        requestedUrls.push(url);
        const params = new URL(url, "http://localhost").searchParams;
        const pluginId = params.get("pluginId");
        const providerId = params.get("providerId");
        const q = params.get("q");
        if (pluginId === "fast-plugin" && providerId === "fast") {
          return Promise.resolve(
            groupResponse("fast-plugin", "fast", "Fast", `Fast:${q}`),
          );
        }
        if (pluginId === "slow-plugin" && providerId === "slow") {
          return new Promise<Response>((resolve) => {
            releaseSlow = () =>
              resolve(
                groupResponse("slow-plugin", "slow", "Slow", `Slow:${q}`),
              );
          });
        }
        return Promise.resolve(responseJson({ ok: true, groups: [] }));
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { wrapper } = createQueryClientTestHarness();
    const { result, rerender } = renderHook(
      ({
        mention,
      }: {
        mention: { text: string; trigger: PluginMentionTrigger } | null;
      }) => ({
        triggers: usePromptMentionTriggers(),
        ...usePromptMentions(
          { projectId: "proj_1", environmentId: null },
          mention,
        ),
      }),
      { wrapper, initialProps: NO_MENTION },
    );
    await waitFor(() => {
      expect(result.current.triggers).toContain("#");
    });

    rerender({ mention: { text: "bug", trigger: "#" } });
    await waitFor(() => {
      expect(result.current.results.suggestions).toHaveLength(1);
    });
    expect(requestedUrls).toHaveLength(2);
    expect(requestedUrls[0]).toContain("pluginId=slow-plugin");
    expect(requestedUrls[0]).toContain("providerId=slow");
    expect(requestedUrls[1]).toContain("pluginId=fast-plugin");
    expect(requestedUrls[1]).toContain("providerId=fast");
    expect(result.current.results.suggestions[0]).toMatchObject({
      kind: "plugin",
      pluginId: "fast-plugin",
      providerId: "fast",
      title: "Fast:bug",
    });
    expect(result.current.isLoading).toBe(false);
    expect(result.current.isRefreshing).toBe(true);

    act(() => {
      releaseSlow?.();
    });
    await waitFor(() => {
      expect(result.current.isRefreshing).toBe(false);
    });
    expect(
      result.current.results.suggestions.map((item) => item.replacement),
    ).toEqual(["Slow:bug", "Fast:bug"]);

    rerender({ mention: { text: "bug", trigger: "@" } });
    expect(
      result.current.results.suggestions.some((item) => item.kind === "plugin"),
    ).toBe(false);
  });
});
