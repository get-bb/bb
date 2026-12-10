import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listen } from "../../helpers/bb-harness.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
} from "../../helpers/seed.js";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../../helpers/test-app.js";

const BASE = "http://127.0.0.1:3334";

const ACTOR_SOURCE = `
  import { defineRpcContract } from "@get-bb/plugin-sdk";
  import { z } from "zod";
  const contract = defineRpcContract({
    whoami: { input: z.null(), output: z.any() },
    whoamiViaSdk: { input: z.null(), output: z.any() },
    ask: {
      input: z.object({ threadId: z.string(), personOnly: z.boolean() }),
      output: z.null(),
    },
    answer: { input: z.null(), output: z.any() },
    respondViaSdk: {
      input: z.object({ threadId: z.string(), interactionId: z.string() }),
      output: z.any(),
    },
  });
  export default function plugin(bb: any) {
    let last: any = null;
    bb.rpc.register(contract, {
      whoami: (_input: any, ctx: any) => ctx.experimental_actor,
      whoamiViaSdk: () =>
        bb.sdk.plugins.callRpc({
          pluginId: bb.pluginId,
          method: "whoami",
          input: null,
          outputSchema: z.any(),
        }),
      ask: ({ threadId, personOnly }: any) => {
        last = null;
        void bb.ui
          .requestInput({
            threadId,
            rendererId: "approve",
            title: "Approve",
            payload: {},
            experimental_personOnly: personOnly,
          })
          .then((result: any) => {
            last = result;
          });
        return null;
      },
      answer: () => last,
      respondViaSdk: async ({ threadId, interactionId }: any) => {
        try {
          await bb.sdk.threads.interactions.respond({
            threadId,
            interactionId,
            value: { approved: true },
          });
          return { ok: true };
        } catch (error: any) {
          return { ok: false, message: String(error?.message ?? error) };
        }
      },
    });
    bb.cli.register({
      name: "actor-fixture",
      summary: "Prints who ran it",
      run: (_argv: any, ctx: any) => ({
        exitCode: 0,
        stdout: JSON.stringify(ctx.experimental_actor ?? null),
      }),
    });
  }
`;

let harness: TestAppHarness;
let stopListening: () => Promise<void>;
let threadId: string;
let otherThreadId: string;

function seedThreadOn(suffix: string): string {
  const { host } = seedHostSession(harness.deps, {
    id: `host-actor-${suffix}`,
  });
  const { project } = seedProjectWithSource(harness.deps, { hostId: host.id });
  const environment = seedEnvironment(harness.deps, {
    hostId: host.id,
    projectId: project.id,
  });
  return seedThread(harness.deps, {
    projectId: project.id,
    environmentId: environment.id,
  }).id;
}

beforeAll(async () => {
  harness = await createTestAppHarness({ devAppPort: 5173 });
  stopListening = await listen(harness);
  const root = join(harness.config.dataDir, "fixtures", "bb-plugin-actor");
  await mkdir(root, { recursive: true });
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({
      name: "bb-plugin-actor",
      version: "0.1.0",
      bb: {
        name: "Actor fixture",
        description: "Reports who made a request.",
        branding: { icon: "Zap" },
        server: "./server.ts",
      },
    }),
  );
  await writeFile(join(root, "server.ts"), ACTOR_SOURCE);
  const entry = await harness.pluginService.installPath(root);
  expect(entry.status).toBe("running");
  threadId = seedThreadOn("a");
  otherThreadId = seedThreadOn("b");
}, 120_000);

afterAll(async () => {
  await stopListening();
  await harness.pluginService.stop();
  await harness.cleanup();
});

type Who =
  | "app"
  | "api"
  | "cli"
  | "own-thread-token"
  | "other-thread-token"
  | "thread-without-token"
  | "thread-with-foreign-token";

function headersOf(who: Who): Record<string, string> {
  const token = (id: string) => harness.deps.threadTokens.issue(id);
  switch (who) {
    case "app":
      return { "x-bb-app-surface": "web" };
    case "api":
      return {};
    case "cli":
      return { "x-bb-cli": "1" };
    case "own-thread-token":
      return {
        "x-bb-cli": "1",
        "x-bb-caller-thread": threadId,
        "x-bb-caller-thread-token": token(threadId),
      };
    case "other-thread-token":
      return {
        "x-bb-cli": "1",
        "x-bb-caller-thread": otherThreadId,
        "x-bb-caller-thread-token": token(otherThreadId),
      };
    case "thread-without-token":
      return { "x-bb-cli": "1", "x-bb-caller-thread": threadId };
    case "thread-with-foreign-token":
      return {
        "x-bb-cli": "1",
        "x-bb-caller-thread": threadId,
        "x-bb-caller-thread-token": token(otherThreadId),
      };
  }
}

async function call(
  path: string,
  body: unknown,
  who: Who,
): Promise<{ status: number; body: any }> {
  const response = await harness.app.request(`${BASE}/api/v1${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headersOf(who) },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

async function rpc(method: string, input: unknown, who: Who = "app") {
  const { status, body } = await call(
    `/plugins/actor/rpc/${method}`,
    input,
    who,
  );
  expect(status, JSON.stringify(body)).toBe(200);
  return body.result;
}

async function pendingInteractionId(): Promise<string> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const response = await harness.app.request(
      `${BASE}/api/v1/threads/${threadId}/interactions`,
    );
    const rows = (await response.json()) as { id: string; status: string }[];
    const pending = rows.find((row) => row.status === "pending");
    if (pending !== undefined) return pending.id;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("no pending interaction");
}

async function answered(): Promise<any> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const result = await rpc("answer", null);
    if (result !== null) return result;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("the form was not answered");
}

function respond(interactionId: string, who: Who) {
  return call(
    `/threads/${threadId}/interactions/${interactionId}/respond`,
    { value: { approved: true } },
    who,
  );
}

describe("plugins are told who made a request", () => {
  it.each([
    ["app", () => ({ kind: "person", via: "app" })],
    ["api", () => ({ kind: "person", via: "api" })],
    ["cli", () => ({ kind: "person", via: "cli" })],
    ["own-thread-token", () => ({ kind: "agent", threadId, verified: true })],
    [
      "thread-without-token",
      () => ({ kind: "agent", threadId, verified: false }),
    ],
    [
      "thread-with-foreign-token",
      () => ({ kind: "agent", threadId, verified: false }),
    ],
  ] as const)("rpc from %s", async (who, expected) => {
    expect(await rpc("whoami", null, who)).toEqual(expected());
  });

  it("rpc from a plugin through bb.sdk is that plugin", async () => {
    expect(await rpc("whoamiViaSdk", null)).toEqual({
      kind: "plugin",
      pluginId: "actor",
    });
  });

  it("a CLI command gets the actor in its context", async () => {
    const run = async (who: Who, sentThreadId: string | null = threadId) => {
      const response = await harness.app.request(
        `${BASE}/api/v1/plugins/actor/cli`,
        {
          method: "POST",
          headers: { "content-type": "application/json", ...headersOf(who) },
          body: JSON.stringify({
            argv: [],
            ...(sentThreadId === null ? {} : { threadId: sentThreadId }),
          }),
        },
      );
      const text = await response.text();
      const line = text
        .split("\n")
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0)
        .map((entry) => JSON.parse(entry) as { stdout?: string })
        .find((entry) => typeof entry.stdout === "string");
      return JSON.parse(line?.stdout ?? "null");
    };
    expect(await run("own-thread-token")).toEqual({
      kind: "agent",
      threadId,
      verified: true,
    });
    expect(await run("cli", null)).toEqual({ kind: "person", via: "cli" });
    expect(await run("api")).toEqual({
      kind: "agent",
      threadId,
      verified: false,
    });
  });

  it("a submitted form says who answered it", async () => {
    await rpc("ask", { threadId, personOnly: false });
    const id = await pendingInteractionId();
    expect((await respond(id, "own-thread-token")).status).toBe(200);
    expect(await answered()).toEqual({
      outcome: "submitted",
      value: { approved: true },
      experimental_answeredBy: { kind: "agent", threadId, verified: true },
    });
  });

  it.each([
    "own-thread-token",
    "other-thread-token",
    "thread-without-token",
  ] as const)(
    "a person-only form refuses an answer from %s and stays open",
    async (who) => {
      await rpc("ask", { threadId, personOnly: true });
      const id = await pendingInteractionId();
      const refused = await respond(id, who);
      expect(refused.status).toBe(403);
      expect(refused.body.code).toBe("interaction_needs_person");
      expect(refused.body.message).toContain("The form is still open");
      expect(await rpc("answer", null)).toBeNull();
      expect(await pendingInteractionId()).toBe(id);
      expect((await respond(id, "app")).status).toBe(200);
      expect(await answered()).toMatchObject({
        outcome: "submitted",
        experimental_answeredBy: { kind: "person", via: "app" },
      });
    },
  );

  it("a person-only form refuses an answer from a plugin through bb.sdk", async () => {
    await rpc("ask", { threadId, personOnly: true });
    const id = await pendingInteractionId();
    const viaSdk = await rpc("respondViaSdk", { threadId, interactionId: id });
    expect(viaSdk.ok).toBe(false);
    expect(viaSdk.message).toContain("Only the person can answer this form");
    expect(await pendingInteractionId()).toBe(id);
    expect((await respond(id, "cli")).status).toBe(200);
    expect(await answered()).toMatchObject({
      experimental_answeredBy: { kind: "person", via: "cli" },
    });
  });
});
