import { afterEach, describe, expect, it, vi } from "vitest";
import { cliFetch, createCliBbSdk } from "../client.js";

describe("createCliBbSdk", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it.each([
    { threadId: "thr_caller", callerHeader: "thr_caller" },
    { threadId: undefined, callerHeader: null },
  ])(
    "marks requests as CLI requests with caller thread $callerHeader",
    async ({ threadId, callerHeader }) => {
      vi.stubEnv("BB_THREAD_ID", threadId);
      const fetchMock = vi.fn(
        async (_input: RequestInfo | URL, _init?: RequestInit) =>
          new Response(JSON.stringify({ ok: true, archivedThreadIds: [] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      );
      vi.stubGlobal("fetch", fetchMock);

      await createCliBbSdk("http://server").threads.archive({
        threadId: "thr_target",
      });

      const headers = new Headers(fetchMock.mock.calls[0]?.[1]?.headers);
      expect(headers.get("x-bb-cli")).toBe("1");
      expect(headers.get("x-bb-caller-thread")).toBe(callerHeader);
    },
  );

  it.each([
    {
      name: "SDK requests",
      send: () =>
        createCliBbSdk("http://server").threads.archive({
          threadId: "thr_target",
        }),
    },
    {
      name: "direct server requests",
      send: () => cliFetch("http://server/api/v1/system/config"),
    },
  ])("sends the machine's BB_SERVER_HEADERS on $name", async ({ send }) => {
    vi.stubEnv(
      "BB_SERVER_HEADERS",
      JSON.stringify({ "x-bb-connect-machine": "bbcm_machine" }),
    );
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify({ ok: true, archivedThreadIds: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await send();

    const headers = new Headers(fetchMock.mock.calls[0]?.[1]?.headers);
    expect(headers.get("x-bb-connect-machine")).toBe("bbcm_machine");
  });

  it("rejects a malformed BB_SERVER_HEADERS instead of sending no credential", async () => {
    vi.stubEnv("BB_SERVER_HEADERS", "not-json");
    vi.stubGlobal("fetch", vi.fn());

    await expect(
      cliFetch("http://server/api/v1/system/config"),
    ).rejects.toThrow(
      "BB_SERVER_HEADERS must be a JSON object with string values",
    );
  });
});
