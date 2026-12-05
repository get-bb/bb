import { CallError, Unreached } from "@bb-box/agents-client/page";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const backend = vi.hoisted(() => ({
  made: [] as { op: string; input: unknown }[],
  answer: (_op: string, _input: unknown): Promise<unknown> =>
    Promise.resolve(undefined),
}));
vi.mock("../../page", () => ({
  thisPage: () => ({
    call: (op: string, input: unknown) => {
      backend.made.push({ op, input });
      return backend.answer(op, input);
    },
  }),
}));

const { ApiError, api, errorMessage } = await import("./api");
const { operationOf } = await import("../../lib/agentsCalls");

describe("the backend's operations, by their old doors", () => {
  beforeEach(() => void (backend.made.length = 0));

  it("names an operation by its door, with the path's parameters, the query and the body", () => {
    expect(operationOf("GET", "/server/settings")).toEqual({
      op: "server.settings",
      input: {},
    });
    expect(operationOf("GET", "/api/v1/threads/t%201/state")).toEqual({
      op: "threads.state",
      input: { threadId: "t 1" },
    });
    expect(
      operationOf("GET", "/threads?scope=all&archived=true", {
        query: { limit: 5, none: undefined },
      }),
    ).toEqual({
      op: "threads.list",
      input: { scope: "all", archived: true, limit: 5 },
    });
    expect(
      operationOf("PATCH", "/threads/t1", { body: { private: true } }),
    ).toEqual({
      op: "threads.update",
      input: { private: true, threadId: "t1" },
    });
    expect(operationOf("GET", "/no/such/door")).toBeUndefined();
  });

  it("calls the operation and gives back its answer", async () => {
    backend.answer = async () => ({ id: "c1" });
    expect(await api.post("/connectors", { name: "Docs" })).toEqual({
      id: "c1",
    });
    expect(backend.made).toEqual([
      { op: "connectors.add", input: { name: "Docs" } },
    ]);
  });

  it("turns a refusal into an ApiError with the backend's message, code and status", async () => {
    backend.answer = async (op) => {
      throw new CallError(op, 403, "Only the owner may do this", "Forbidden");
    };
    const error = await api
      .patch("/server/settings", { name: "x" })
      .catch((cause) => cause);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      message: "Only the owner may do this",
      code: "Forbidden",
      status: 403,
    });
  });

  it("says the server could not be reached when the backend was not", async () => {
    backend.answer = async (op) => {
      throw new Unreached(op, "Agents' server cannot be reached.");
    };
    const error = await api.get("/server/settings").catch((cause) => cause);
    expect(error).toMatchObject({ status: 0 });
    expect(errorMessage(error)).toMatch(/Could not reach the server/);
  });
});
