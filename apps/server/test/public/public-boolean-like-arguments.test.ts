import { turnScope } from "@bb/domain";
import { createBbSdk, type BbSdkAreas } from "@bb/sdk/core";
import { createHttpTransport } from "@bb/sdk/node";
import { describe, expect, it } from "vitest";
import { registerHostRpcResponder } from "../helpers/host-rpc.js";
import { seedEvent, seedThreadFixture } from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

type BooleanLike = boolean | "true" | "false";

interface FixtureIds {
  environmentId: string;
  hostId: string;
  projectId: string;
  threadId: string;
}

interface PathKinds {
  includeDirectories: BooleanLike;
  includeFiles: BooleanLike;
}

interface PathsMethod {
  method: string;
  call(sdk: BbSdkAreas, ids: FixtureIds, kinds: PathKinds): Promise<unknown>;
}

const PATHS_METHODS: PathsMethod[] = [
  {
    method: "threads.storagePaths",
    call: (sdk, { threadId }, kinds) =>
      sdk.threads.storagePaths({ threadId, ...kinds }),
  },
  {
    method: "projects.paths",
    call: (sdk, { hostId, projectId }, kinds) =>
      sdk.projects.paths({ projectId, hostId, ...kinds }),
  },
  {
    method: "environments.paths",
    call: (sdk, { environmentId }, kinds) =>
      sdk.environments.paths({ environmentId, ...kinds }),
  },
];

function asText(value: boolean): "true" | "false" {
  return value ? "true" : "false";
}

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

function sdkFor(harness: TestAppHarness): BbSdkAreas {
  return createBbSdk({
    transport: createHttpTransport({
      baseUrl: "http://localhost",
      runtime: "node",
      fetch: async (input, init) => harness.app.fetch(new Request(input, init)),
    }),
  });
}

describe("true-or-false arguments of the SDK against the public routes", () => {
  it("asks the machine for the same kinds of path whether a flag is a boolean or the string", async () => {
    await withTestHarness(async (harness) => {
      const { environment, host, project, session, thread } = seedThreadFixture(
        harness,
        { environment: { path: "/tmp/boolean-like-workspace" } },
      );
      const asked: { includeDirectories: boolean; includeFiles: boolean }[] =
        [];
      registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle: ({ command }) => {
          if (command.type !== "host.list_paths") {
            throw new Error(`Unexpected RPC ${command.type}`);
          }
          asked.push({
            includeDirectories: command.includeDirectories,
            includeFiles: command.includeFiles,
          });
          return { ok: true, result: { paths: [], truncated: false } };
        },
      });
      const sdk = sdkFor(harness);
      const ids = {
        environmentId: environment.id,
        hostId: host.id,
        projectId: project.id,
        threadId: thread.id,
      };

      for (const { call, method } of PATHS_METHODS) {
        for (const [includeFiles, includeDirectories] of [
          [true, false],
          [false, true],
          [true, true],
        ] as const) {
          const label = `${method} files ${includeFiles} directories ${includeDirectories}`;
          asked.length = 0;

          await call(sdk, ids, { includeDirectories, includeFiles });
          await call(sdk, ids, {
            includeDirectories: asText(includeDirectories),
            includeFiles: asText(includeFiles),
          });

          expect(asked, label).toEqual([
            { includeDirectories, includeFiles },
            { includeDirectories, includeFiles },
          ]);
        }

        asked.length = 0;
        const asBooleans = await refusalOf(
          call(sdk, ids, { includeDirectories: false, includeFiles: false }),
        );
        const asStrings = await refusalOf(
          call(sdk, ids, {
            includeDirectories: "false",
            includeFiles: "false",
          }),
        );
        expect(asBooleans, method).toEqual({
          code: "invalid_request",
          message: "HTTP 400: At least one path kind must be included",
          status: 400,
        });
        expect(asStrings, method).toEqual(asBooleans);
        expect(asked, method).toEqual([]);
      }
    });
  });

  it("reads the same timeline whether a flag is a boolean or the string, and a different one for true than for false", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness);
      const turn = {
        environmentId: environment.id,
        providerThreadId: "provider-boolean-like",
        scope: turnScope("turn-boolean-like"),
        threadId: thread.id,
      } as const;
      seedEvent(harness.deps, {
        ...turn,
        data: {},
        sequence: 1,
        type: "turn/started",
      });
      seedEvent(harness.deps, {
        ...turn,
        data: {
          item: {
            aggregatedOutput: `output ${"o".repeat(2_000)}`,
            approvalStatus: null,
            command: "cat big",
            cwd: "/tmp",
            exitCode: 0,
            id: "command-1",
            status: "completed",
            type: "commandExecution",
          },
        },
        sequence: 2,
        type: "item/completed",
      });
      seedEvent(harness.deps, {
        ...turn,
        data: { status: "completed" },
        sequence: 3,
        type: "turn/completed",
      });
      const sdk = sdkFor(harness);
      const threadId = thread.id;

      const reads: {
        label: string;
        read(value: BooleanLike | undefined): Promise<unknown>;
      }[] = [
        {
          label: "threads.timeline includeNestedRows",
          read: (value) =>
            sdk.threads.timeline({ threadId, includeNestedRows: value }),
        },
        {
          label: "threads.timeline deferContent",
          read: (value) =>
            sdk.threads.timeline({
              threadId,
              includeNestedRows: true,
              deferContent: value,
            }),
        },
        {
          label: "threads.timelineTurnSummaryDetails deferContent",
          read: (value) =>
            sdk.threads.timelineTurnSummaryDetails({
              threadId,
              turnId: "turn-boolean-like",
              sourceSeqStart: 1,
              sourceSeqEnd: 3,
              deferContent: value,
            }),
        },
      ];

      for (const { label, read } of reads) {
        const on = await read(true);
        const off = await read(false);

        expect(await read("true"), label).toEqual(on);
        expect(await read("false"), label).toEqual(off);
        expect(await read(undefined), label).toEqual(off);
        expect(on, label).not.toEqual(off);
      }
    });
  });
});
