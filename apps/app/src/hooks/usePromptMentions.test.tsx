// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sdk } from "@bb/app-kit/sdk";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { makeSystemConfig } from "@/test/fixtures/system-config";
import type { PluginMentionTrigger } from "@bb/client-core";
import {
  usePromptMentions,
  usePromptMentionTriggers,
} from "./usePromptMentions";

vi.mock("@bb/app-kit/sdk", () => ({
  sdk: { system: { config: vi.fn() } },
}));

function responseJson(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

interface MentionGroupLine {
  pluginId: string;
  providerId: string;
  label: string;
  items: Array<{
    itemId: string;
    title: string;
    subtitle: string | null;
    icon: string | null;
  }>;
}

function mentionGroup(
  pluginId: string,
  providerId: string,
  titles: string[],
): MentionGroupLine {
  return {
    pluginId,
    providerId,
    label: providerId,
    items: titles.map((title) => ({
      itemId: `${providerId}:${title}`,
      title,
      subtitle: null,
      icon: null,
    })),
  };
}

function streamedSearch() {
  const encoder = new TextEncoder();
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  const response = new Response(
    new ReadableStream<Uint8Array>({
      start(next) {
        controller = next;
      },
    }),
    { headers: { "content-type": "application/x-ndjson" } },
  );
  return {
    response,
    send(group: MentionGroupLine) {
      controller?.enqueue(encoder.encode(`${JSON.stringify(group)}\n`));
    },
    end() {
      controller?.close();
    },
  };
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
    const searchResponse = (title: string) => {
      const search = streamedSearch();
      search.send(mentionGroup("github", "issues", [title]));
      search.end();
      return search.response;
    };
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
  it("streams provider groups into one search and keeps a slow provider's last results until it reports", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(makeSystemConfig());
    const searches: Array<{
      query: string | null;
      stream: ReturnType<typeof streamedSearch>;
    }> = [];
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = urlForFetchInput(input);
      if (url === "/api/v1/plugins/contributions") {
        return Promise.resolve(
          responseJson({
            threadActions: [],
            mentionProviders: [
              { pluginId: "a", id: "slow", label: "Slow", triggers: ["#"] },
              { pluginId: "b", id: "fast", label: "Fast", triggers: ["#"] },
            ],
          }),
        );
      }
      if (url.startsWith("/api/v1/plugins/mentions/search?")) {
        const stream = streamedSearch();
        searches.push({
          query: new URL(url, "http://localhost").searchParams.get("q"),
          stream,
        });
        return Promise.resolve(stream.response);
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
    const titles = () =>
      result.current.results.suggestions.map((item) => item.replacement);

    rerender({ mention: { text: "bug", trigger: "#" } });
    await waitFor(() => expect(searches).toHaveLength(1));
    act(() =>
      searches[0]!.stream.send(mentionGroup("b", "fast", ["fast bug"])),
    );
    await waitFor(() => expect(titles()).toEqual(["fast bug"]));
    expect(result.current.isRefreshing).toBe(true);

    act(() => {
      searches[0]!.stream.send(mentionGroup("a", "slow", ["slow bug"]));
      searches[0]!.stream.end();
    });
    await waitFor(() => expect(result.current.isRefreshing).toBe(false));
    expect(titles()).toEqual(["slow bug", "fast bug"]);

    rerender({ mention: { text: "bugs", trigger: "#" } });
    await waitFor(() => expect(searches).toHaveLength(2));
    expect(searches[1]!.query).toBe("bugs");
    act(() =>
      searches[1]!.stream.send(mentionGroup("b", "fast", ["fast bugs"])),
    );
    await waitFor(() =>
      expect([...titles()].sort()).toEqual(["fast bugs", "slow bug"]),
    );
    expect(result.current.isRefreshing).toBe(true);

    act(() => {
      searches[1]!.stream.send(mentionGroup("a", "slow", []));
      searches[1]!.stream.end();
    });
    await waitFor(() => expect(result.current.isRefreshing).toBe(false));
    expect(titles()).toEqual(["fast bugs"]);
    expect(searches).toHaveLength(2);
  });
});
