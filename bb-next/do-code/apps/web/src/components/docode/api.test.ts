import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("../../environments/primary", () => ({
  resolvePrimaryEnvironmentHttpUrl: (pathname: string, search?: Record<string, string>) => {
    const url = new URL(pathname, "http://server.test");
    for (const [key, value] of Object.entries(search ?? {})) url.searchParams.set(key, value);
    return url.toString();
  },
}));

const { ApiError, api, apiUrl, errorMessage } = await import("./api");

const answer = (status: number, body: unknown) =>
  new Response(body === undefined ? "" : JSON.stringify(body), { status });

describe("the /api/v1 client", () => {
  const fetchMock = vi.fn<typeof fetch>();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("puts paths under /api/v1 and leaves out query values that are not set", () => {
    expect(apiUrl("/workspaces")).toBe("http://server.test/api/v1/workspaces");
    expect(apiUrl("/models", { workspaceId: "w1", archived: false, none: undefined })).toBe(
      "http://server.test/api/v1/models?workspaceId=w1&archived=false",
    );
  });

  it("sends the session cookie and JSON, and gives back the parsed answer", async () => {
    fetchMock.mockResolvedValue(answer(201, { id: "w1" }));
    expect(await api.post("/workspaces", { name: "Team" })).toEqual({ id: "w1" });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("http://server.test/api/v1/workspaces");
    expect(init).toMatchObject({
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Team" }),
    });
  });

  it("sends no body or content type with a read", async () => {
    fetchMock.mockResolvedValue(answer(200, { workspaces: [] }));
    await api.get("/workspaces");
    const init = fetchMock.mock.calls[0]![1]!;
    expect(init.body).toBeUndefined();
    expect(init.headers).toEqual({});
  });

  it("answers null for an empty body", async () => {
    fetchMock.mockResolvedValue(answer(200, undefined));
    expect(await api.delete("/workspaces/w1")).toBeNull();
  });

  it("turns a refusal into an ApiError with the server's message, code and status", async () => {
    fetchMock.mockResolvedValue(answer(403, { error: "Only an admin may do this", code: "forbidden" }));
    const error = await api.patch("/workspaces/w1", { name: "x" }).catch((cause) => cause);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ message: "Only an admin may do this", code: "forbidden", status: 403 });
  });

  it("says the status when a refusal has no message", async () => {
    fetchMock.mockResolvedValue(new Response("<html>", { status: 502 }));
    const error = await api.get("/workspaces").catch((cause) => cause);
    expect(error).toMatchObject({ message: "The server refused the request (502).", code: null });
  });

  it("says the server could not be reached when the request itself fails", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const error = await api.get("/workspaces").catch((cause) => cause);
    expect(error).toMatchObject({ status: 0 });
    expect(errorMessage(error)).toMatch(/Could not reach the server/);
  });
});
