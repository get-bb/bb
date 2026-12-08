import { describe, expect, it, vi } from "vitest";
import { createBbSdk, type BbSdkAreas } from "../src/core.js";
import type { FetchImplementation } from "../src/response.js";
import { createHttpTransport } from "../src/transport-http.js";

const THREAD = "thr_test";
const PROJECT = "proj_test";

interface NumberLikeArgument {
  method: string;
  param: string;
  call(sdk: BbSdkAreas, value: number | string): Promise<unknown>;
}

const NUMBER_LIKE_ARGUMENTS: NumberLikeArgument[] = [
  {
    method: "threads.events.list",
    param: "limit",
    call: (sdk, value) =>
      sdk.threads.events.list({ threadId: THREAD, limit: value }),
  },
  {
    method: "threads.events.list",
    param: "afterSeq",
    call: (sdk, value) =>
      sdk.threads.events.list({ threadId: THREAD, afterSeq: value }),
  },
  {
    method: "threads.events.list",
    param: "beforeSeq",
    call: (sdk, value) =>
      sdk.threads.events.list({ threadId: THREAD, beforeSeq: value }),
  },
  {
    method: "threads.events.wait",
    param: "afterSeq",
    call: (sdk, value) =>
      sdk.threads.events.wait({
        threadId: THREAD,
        type: "turn/completed",
        waitMs: 0,
        afterSeq: value,
      }),
  },
  {
    method: "threads.events.wait",
    param: "waitMs",
    call: (sdk, value) =>
      sdk.threads.events.wait({
        threadId: THREAD,
        type: "turn/completed",
        waitMs: value,
      }),
  },
  {
    method: "threads.timeline",
    param: "segmentLimit",
    call: (sdk, value) =>
      sdk.threads.timeline({ threadId: THREAD, segmentLimit: value }),
  },
  {
    method: "threads.timeline",
    param: "beforeAnchorSeq",
    call: (sdk, value) =>
      sdk.threads.timeline({
        threadId: THREAD,
        beforeAnchorId: "anchor",
        beforeAnchorSeq: value,
      }),
  },
  {
    method: "threads.timelineTurnSummaryDetails",
    param: "sourceSeqStart",
    call: (sdk, value) =>
      sdk.threads.timelineTurnSummaryDetails({
        threadId: THREAD,
        turnId: "turn",
        sourceSeqEnd: 9,
        sourceSeqStart: value,
      }),
  },
  {
    method: "threads.timelineTurnSummaryDetails",
    param: "sourceSeqEnd",
    call: (sdk, value) =>
      sdk.threads.timelineTurnSummaryDetails({
        threadId: THREAD,
        turnId: "turn",
        sourceSeqStart: 1,
        sourceSeqEnd: value,
      }),
  },
  {
    method: "threads.search",
    param: "limitPerGroup",
    call: (sdk, value) =>
      sdk.threads.search({ query: "words", limitPerGroup: value }),
  },
  {
    method: "threads.promptHistory",
    param: "limit",
    call: (sdk, value) =>
      sdk.threads.promptHistory({ threadId: THREAD, limit: value }),
  },
  {
    method: "threads.storageFiles",
    param: "limit",
    call: (sdk, value) =>
      sdk.threads.storageFiles({ threadId: THREAD, limit: value }),
  },
  {
    method: "threads.storagePaths",
    param: "limit",
    call: (sdk, value) =>
      sdk.threads.storagePaths({
        threadId: THREAD,
        includeFiles: "true",
        includeDirectories: "false",
        limit: value,
      }),
  },
  {
    method: "projects.files",
    param: "limit",
    call: (sdk, value) =>
      sdk.projects.files({ projectId: PROJECT, limit: value }),
  },
  {
    method: "projects.paths",
    param: "limit",
    call: (sdk, value) =>
      sdk.projects.paths({
        projectId: PROJECT,
        includeFiles: "true",
        includeDirectories: "false",
        limit: value,
      }),
  },
  {
    method: "projects.branches",
    param: "limit",
    call: (sdk, value) =>
      sdk.projects.branches({
        projectId: PROJECT,
        hostId: "host_test",
        limit: value,
      }),
  },
  {
    method: "projects.promptHistory",
    param: "limit",
    call: (sdk, value) =>
      sdk.projects.promptHistory({ projectId: PROJECT, limit: value }),
  },
  {
    method: "environments.paths",
    param: "limit",
    call: (sdk, value) =>
      sdk.environments.paths({
        environmentId: "env_test",
        includeFiles: "true",
        includeDirectories: "false",
        limit: value,
      }),
  },
  {
    method: "experimental_promptHistory.list",
    param: "limit",
    call: (sdk, value) => sdk.experimental_promptHistory.list({ limit: value }),
  },
];

function createRecordingSdk() {
  const urls: URL[] = [];
  const fetch = vi.fn<FetchImplementation>(async (input) => {
    const url = new URL(String(input));
    urls.push(url);
    return url.pathname.endsWith("/events/wait")
      ? new Response(null, { status: 204 })
      : Response.json({});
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

describe("arguments that are numbers on the wire", () => {
  it("sends each one the same whether it is a number or a decimal string, and as large as it was given", async () => {
    for (const { call, method, param } of NUMBER_LIKE_ARGUMENTS) {
      for (const value of [7, 1_000_000]) {
        const { sdk, urls } = createRecordingSdk();

        await call(sdk, value);
        await call(sdk, String(value));

        const label = `${method} ${param}`;
        expect(urls, label).toHaveLength(2);
        expect(urls[0]?.href, label).toBe(urls[1]?.href);
        expect(urls[0]?.searchParams.get(param), label).toBe(String(value));
      }
    }
  });

  it("leaves out a number-like argument that was not given", async () => {
    const { sdk, urls } = createRecordingSdk();

    await sdk.threads.events.list({ threadId: THREAD });
    await sdk.threads.search({ query: "words" });
    await sdk.projects.files({ projectId: PROJECT });
    await sdk.experimental_promptHistory.list();

    expect(urls.map((url) => `${url.pathname}${url.search}`)).toEqual([
      "/api/v1/threads/thr_test/events",
      "/api/v1/threads/search?query=words",
      "/api/v1/projects/proj_test/files",
      "/api/v1/prompt-history",
    ]);
  });
});
