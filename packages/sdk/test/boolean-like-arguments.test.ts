import { describe, expect, it, vi } from "vitest";
import { createBbSdk, type BbSdkAreas } from "../src/core.js";
import type { FetchImplementation } from "../src/response.js";
import { createHttpTransport } from "../src/transport-http.js";

const THREAD = "thr_test";
const PROJECT = "proj_test";
const ENVIRONMENT = "env_test";

type BooleanLike = boolean | "true" | "false";

interface BooleanLikeArgument {
  method: string;
  param: string;
  call(sdk: BbSdkAreas, value: BooleanLike): Promise<unknown>;
}

const BOOLEAN_LIKE_ARGUMENTS: BooleanLikeArgument[] = [
  {
    method: "threads.count",
    param: "includeArchived",
    call: (sdk, value) => sdk.threads.count({ includeArchived: value }),
  },
  {
    method: "threads.count",
    param: "includeHidden",
    call: (sdk, value) => sdk.threads.count({ includeHidden: value }),
  },
  {
    method: "threads.timeline",
    param: "includeNestedRows",
    call: (sdk, value) =>
      sdk.threads.timeline({ threadId: THREAD, includeNestedRows: value }),
  },
  {
    method: "threads.timeline",
    param: "deferContent",
    call: (sdk, value) =>
      sdk.threads.timeline({ threadId: THREAD, deferContent: value }),
  },
  {
    method: "threads.timelineTurnSummaryDetails",
    param: "deferContent",
    call: (sdk, value) =>
      sdk.threads.timelineTurnSummaryDetails({
        threadId: THREAD,
        turnId: "turn",
        sourceSeqStart: 1,
        sourceSeqEnd: 9,
        deferContent: value,
      }),
  },
  {
    method: "threads.storagePaths",
    param: "includeFiles",
    call: (sdk, value) =>
      sdk.threads.storagePaths({
        threadId: THREAD,
        includeDirectories: true,
        includeFiles: value,
      }),
  },
  {
    method: "threads.storagePaths",
    param: "includeDirectories",
    call: (sdk, value) =>
      sdk.threads.storagePaths({
        threadId: THREAD,
        includeFiles: true,
        includeDirectories: value,
      }),
  },
  {
    method: "projects.paths",
    param: "includeFiles",
    call: (sdk, value) =>
      sdk.projects.paths({
        projectId: PROJECT,
        includeDirectories: true,
        includeFiles: value,
      }),
  },
  {
    method: "projects.paths",
    param: "includeDirectories",
    call: (sdk, value) =>
      sdk.projects.paths({
        projectId: PROJECT,
        includeFiles: true,
        includeDirectories: value,
      }),
  },
  {
    method: "environments.paths",
    param: "includeFiles",
    call: (sdk, value) =>
      sdk.environments.paths({
        environmentId: ENVIRONMENT,
        includeDirectories: true,
        includeFiles: value,
      }),
  },
  {
    method: "environments.paths",
    param: "includeDirectories",
    call: (sdk, value) =>
      sdk.environments.paths({
        environmentId: ENVIRONMENT,
        includeFiles: true,
        includeDirectories: value,
      }),
  },
];

function createRecordingSdk() {
  const urls: URL[] = [];
  const fetch = vi.fn<FetchImplementation>(async (input) => {
    urls.push(new URL(String(input)));
    return Response.json({});
  });
  const sdk = createBbSdk({
    transport: createHttpTransport({
      baseUrl: "http://bb.test",
      fetch,
      runtime: "node",
    }),
  });
  return { sdk, urls };
}

describe("arguments that are true or false on the wire", () => {
  it("sends each one the same whether it is a boolean or the string, for true and for false", async () => {
    for (const { call, method, param } of BOOLEAN_LIKE_ARGUMENTS) {
      for (const value of [true, false]) {
        const { sdk, urls } = createRecordingSdk();
        const text = value ? "true" : "false";

        await call(sdk, value);
        await call(sdk, text);

        const label = `${method} ${param} ${text}`;
        expect(urls, label).toHaveLength(2);
        expect(urls[0]?.href, label).toBe(urls[1]?.href);
        expect(urls[0]?.searchParams.getAll(param), label).toEqual([text]);
      }
    }
  });

  it("leaves out a flag that was not given, and does not turn it into false", async () => {
    const { sdk, urls } = createRecordingSdk();

    await sdk.threads.count({ status: "active" });
    await sdk.threads.timeline({ threadId: THREAD });
    await sdk.threads.timelineTurnSummaryDetails({
      threadId: THREAD,
      turnId: "turn",
      sourceSeqStart: 1,
      sourceSeqEnd: 9,
    });

    expect(urls.map((url) => `${url.pathname}${url.search}`)).toEqual([
      "/api/v1/threads/count?status=active",
      "/api/v1/threads/thr_test/timeline",
      "/api/v1/threads/thr_test/timeline/turn-summary-details?turnId=turn&sourceSeqStart=1&sourceSeqEnd=9",
    ]);
  });

  it("sends a value that is neither as it was given, for the server to refuse", async () => {
    const { sdk, urls } = createRecordingSdk();

    await sdk.threads.timeline({
      threadId: THREAD,
      // @ts-expect-error a caller without types can pass anything
      includeNestedRows: "yes",
    });

    expect(urls[0]?.search).toBe("?includeNestedRows=yes");
  });
});
