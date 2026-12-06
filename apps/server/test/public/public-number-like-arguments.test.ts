import { createBbSdk, type BbSdkAreas } from "@bb/sdk/core";
import { createHttpTransport } from "@bb/sdk/node";
import { describe, expect, it } from "vitest";
import { seedThreadFixture } from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

interface FixtureIds {
  environmentId: string;
  hostId: string;
  projectId: string;
  threadId: string;
}

interface NumberLikeArguments {
  method: string;
  params: string[];
  call(
    sdk: BbSdkAreas,
    ids: FixtureIds,
    given: Record<string, number | string>,
  ): Promise<unknown>;
}

const PATH_KINDS = {
  includeFiles: "true",
  includeDirectories: "false",
} as const;

const NUMBER_LIKE_ARGUMENTS: NumberLikeArguments[] = [
  {
    method: "threads.events.list",
    params: ["limit", "afterSeq", "beforeSeq"],
    call: (sdk, { threadId }, given) =>
      sdk.threads.events.list({ threadId, ...given }),
  },
  {
    method: "threads.events.wait",
    params: ["afterSeq", "waitMs"],
    call: (sdk, { threadId }, given) =>
      sdk.threads.events.wait({ threadId, type: "x", waitMs: 0, ...given }),
  },
  {
    method: "threads.timeline",
    params: ["segmentLimit", "beforeAnchorSeq"],
    call: (sdk, { threadId }, given) =>
      sdk.threads.timeline({ threadId, beforeAnchorId: "anchor", ...given }),
  },
  {
    method: "threads.timelineTurnSummaryDetails",
    params: ["sourceSeqStart", "sourceSeqEnd"],
    call: (sdk, { threadId }, given) =>
      sdk.threads.timelineTurnSummaryDetails({
        threadId,
        turnId: "turn",
        sourceSeqStart: 1,
        sourceSeqEnd: 2,
        ...given,
      }),
  },
  {
    method: "threads.search",
    params: ["limitPerGroup"],
    call: (sdk, _ids, given) =>
      sdk.threads.search({ query: "words", ...given }),
  },
  {
    method: "threads.promptHistory",
    params: ["limit"],
    call: (sdk, { threadId }, given) =>
      sdk.threads.promptHistory({ threadId, ...given }),
  },
  {
    method: "threads.storageFiles",
    params: ["limit"],
    call: (sdk, { threadId }, given) =>
      sdk.threads.storageFiles({ threadId, ...given }),
  },
  {
    method: "threads.storagePaths",
    params: ["limit"],
    call: (sdk, { threadId }, given) =>
      sdk.threads.storagePaths({ threadId, ...PATH_KINDS, ...given }),
  },
  {
    method: "projects.files",
    params: ["limit"],
    call: (sdk, { projectId }, given) =>
      sdk.projects.files({ projectId, ...given }),
  },
  {
    method: "projects.paths",
    params: ["limit"],
    call: (sdk, { projectId }, given) =>
      sdk.projects.paths({ projectId, ...PATH_KINDS, ...given }),
  },
  {
    method: "projects.branches",
    params: ["limit"],
    call: (sdk, { hostId, projectId }, given) =>
      sdk.projects.branches({ projectId, hostId, ...given }),
  },
  {
    method: "projects.promptHistory",
    params: ["limit"],
    call: (sdk, { projectId }, given) =>
      sdk.projects.promptHistory({ projectId, ...given }),
  },
  {
    method: "environments.paths",
    params: ["limit"],
    call: (sdk, { environmentId }, given) =>
      sdk.environments.paths({ environmentId, ...PATH_KINDS, ...given }),
  },
  {
    method: "experimental_promptHistory.list",
    params: ["limit"],
    call: (sdk, _ids, given) => sdk.experimental_promptHistory.list(given),
  },
];

interface Refusal {
  code: string | null;
  message: string;
  status: number;
}

async function refusalOf(call: Promise<unknown>): Promise<Refusal> {
  try {
    await call;
  } catch (error) {
    const { code, message, status } = error as Refusal;
    return { code, message, status };
  }
  throw new Error("the call was not refused");
}

async function withSdk(
  run: (sdk: BbSdkAreas, ids: FixtureIds) => Promise<void>,
): Promise<void> {
  await withTestHarness(async (harness) => {
    const { environment, host, project, thread } = seedThreadFixture(harness);
    const sdk = createBbSdk({
      transport: createHttpTransport({
        baseUrl: "http://localhost",
        runtime: "node",
        fetch: async (input, init) =>
          harness.app.fetch(new Request(input, init)),
      }),
    });
    await run(sdk, {
      environmentId: environment.id,
      hostId: host.id,
      projectId: project.id,
      threadId: thread.id,
    });
  });
}

describe("number-like arguments of the SDK against the public routes", () => {
  it("refuses each one below its range the same way as a number and as a decimal string", async () => {
    await withSdk(async (sdk, ids) => {
      for (const { call, method, params } of NUMBER_LIKE_ARGUMENTS) {
        for (const param of params) {
          const asNumber = await refusalOf(call(sdk, ids, { [param]: -1 }));
          const asString = await refusalOf(call(sdk, ids, { [param]: "-1" }));

          const label = `${method} ${param}`;
          expect(asNumber, label).toMatchObject({
            code: "invalid_request",
            status: 400,
          });
          expect(asString, label).toEqual(asNumber);
        }
      }
    });
  });

  it("refuses a size over its maximum with the same message as a number and as a decimal string", async () => {
    await withSdk(async (sdk, { threadId }) => {
      for (const value of [101, "101"]) {
        await expect(
          refusalOf(sdk.threads.events.list({ threadId, limit: value })),
        ).resolves.toMatchObject({
          message:
            "HTTP 400: limit cannot exceed 100 events per request: read further pages with afterSeq or beforeSeq",
          status: 400,
        });
        await expect(
          refusalOf(
            sdk.threads.search({ query: "words", limitPerGroup: value }),
          ),
        ).resolves.toMatchObject({
          message: "HTTP 400: limitPerGroup must be at most 50",
          status: 400,
        });
        await expect(
          refusalOf(sdk.threads.timeline({ threadId, segmentLimit: value })),
        ).resolves.toMatchObject({
          message: "HTTP 400: segmentLimit must be less than or equal to 100",
          status: 400,
        });
      }
    });
  });
});
