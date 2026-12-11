import { afterEach, describe, expect, it, vi } from "vitest";
import { cliFetch, createCliBbSdk } from "../client.js";

describe("createCliBbSdk", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it.each([
    {
      threadId: "thr_caller",
      threadToken: "bbt_token",
      callerHeader: "thr_caller",
      tokenHeader: "bbt_token",
    },
    {
      threadId: "thr_caller",
      threadToken: undefined,
      callerHeader: "thr_caller",
      tokenHeader: null,
    },
    {
      threadId: undefined,
      threadToken: "bbt_token",
      callerHeader: null,
      tokenHeader: null,
    },
  ])(
    "marks requests as CLI requests with caller thread $callerHeader and token $tokenHeader",
    async ({ threadId, threadToken, callerHeader, tokenHeader }) => {
      vi.stubEnv("BB_THREAD_ID", threadId);
      vi.stubEnv("BB_THREAD_TOKEN", threadToken);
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
      expect(headers.get("x-bb-caller-thread-token")).toBe(tokenHeader);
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
