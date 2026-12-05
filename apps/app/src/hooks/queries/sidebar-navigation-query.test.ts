import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import {
  resetSidebarNavigationRevalidationForTest,
  sidebarNavigationThreadSelectionQueryOptions,
} from "./sidebar-navigation-query";

afterEach(() => {
  vi.unstubAllGlobals();
  resetSidebarNavigationRevalidationForTest();
});

it("revalidates the sidebar bootstrap with the query's abort signal", async () => {
  const fetchMock = vi.fn().mockResolvedValue(
    new Response(JSON.stringify({ projects: [] }), {
      headers: { "content-type": "application/json" },
    }),
  );
  vi.stubGlobal("fetch", fetchMock);
  const client = new QueryClient();
  const options = sidebarNavigationThreadSelectionQueryOptions((data) => data);

  await client.fetchQuery(options);

  expect(fetchMock).toHaveBeenCalledOnce();
  const [url, init] = fetchMock.mock.calls[0]!;
  expect(String(url)).toContain("/api/v1/sidebar-bootstrap");
  expect(init.cache).toBe("no-cache");
  expect(init.signal).toBeInstanceOf(AbortSignal);
  expect(new Headers(init.headers).has("If-None-Match")).toBe(false);
  client.clear();
});

it.each([304, 200])(
  "sends the previous ETag and reuses the response for an unchanged %s",
  async (status) => {
    const unchanged =
      status === 304
        ? new Response(null, { status })
        : new Response("unused cached body", {
            headers: { etag: '"v1"' },
          });
    const readText = vi.spyOn(unchanged, "text");
    const cancelBody = unchanged.body && vi.spyOn(unchanged.body, "cancel");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ projects: [] }, { headers: { etag: '"v1"' } }),
      )
      .mockResolvedValueOnce(unchanged);
    vi.stubGlobal("fetch", fetchMock);
    const client = new QueryClient();
    const options = {
      ...sidebarNavigationThreadSelectionQueryOptions((data) => data),
      staleTime: 0,
    };

    const first = await client.fetchQuery(options);
    const second = await client.fetchQuery(options);

    expect(
      new Headers(fetchMock.mock.calls[1]![1].headers).get("If-None-Match"),
    ).toBe('"v1"');
    expect(second).toBe(first);
    expect(readText).not.toHaveBeenCalled();
    if (cancelBody) expect(cancelBody).toHaveBeenCalledOnce();
    client.clear();
  },
);

it("parses a changed ETag and reuses the updated query data on revalidation", async () => {
  const changed = Response.json(
    { projects: [], sections: [{ id: "new" }] },
    { headers: { etag: '"v2"' } },
  );
  const readChangedText = vi.spyOn(changed, "text");
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json(
        { projects: [], sections: [] },
        { headers: { etag: '"v1"' } },
      ),
    )
    .mockResolvedValueOnce(changed)
    .mockResolvedValueOnce(new Response(null, { status: 304 }));
  vi.stubGlobal("fetch", fetchMock);
  const client = new QueryClient();
  const options = {
    ...sidebarNavigationThreadSelectionQueryOptions((data) => data),
    staleTime: 0,
  };

  const first = await client.fetchQuery(options);
  const second = await client.fetchQuery(options);
  const cached = client.getQueryData(options.queryKey);
  const third = await client.fetchQuery(options);

  expect(second).toEqual({ projects: [], sections: [{ id: "new" }] });
  expect(second).not.toBe(first);
  expect(readChangedText).toHaveBeenCalledOnce();
  expect(
    new Headers(fetchMock.mock.calls[2]![1].headers).get("If-None-Match"),
  ).toBe('"v2"');
  expect(third).toBe(cached);
  expect(client.getQueryData(options.queryKey)).toBe(cached);
  client.clear();
});
