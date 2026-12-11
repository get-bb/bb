import { ProtocolErrorCode } from "@modelcontextprotocol/client";
import type { ElicitRequest, ElicitResult } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { Principal } from "../tokens.js";
import { createTestRig, firstText, modernRequest } from "../testing/harness.js";
import type { TestRig } from "../testing/harness.js";
import type { View } from "./gateway.js";

let rig: TestRig | null = null;
afterEach(async () => {
  await rig?.close();
  rig = null;
});

const ERAS = ["modern", "legacy"] as const;
const AGGREGATE: View = { kind: "aggregate" };
const RESTART_WORDING = /interrupted by a restart of bb/u;

const nobody = (tokenId: string): Principal => ({
  tokenId,
  threadId: null,
  projectId: null,
  hostId: null,
});
const inThread = (tokenId: string, threadId: string): Principal => ({
  tokenId,
  threadId,
  projectId: null,
  hostId: null,
});

const inputRequestsSchema = z.record(
  z.string(),
  z.object({ method: z.string(), params: z.looseObject({}) }),
);

function questionsOf(result: Record<string, unknown> | undefined) {
  return inputRequestsSchema.parse(result?.inputRequests);
}

describe("questions across eras: a link to open", () => {
  for (const client of ERAS) {
    for (const server of ERAS) {
      it(`passes a ${server} server's link question to a ${client} client in that client's terms`, async () => {
        rig = createTestRig({ servers: { fake: server }, bridgeTools: true });
        const seen: ElicitRequest["params"][] = [];
        const completed: string[] = [];
        const caller = await rig.connect({
          era: client,
          view: AGGREGATE,
          principal: nobody("alice"),
          urlElicitation: true,
          answer: (params) => {
            seen.push(params);
            return { action: "accept" };
          },
        });
        caller.setNotificationHandler(
          "notifications/elicitation/complete",
          (notification) => {
            completed.push(notification.params.elicitationId);
          },
        );
        const result = await caller.callTool({
          name: "fake__open_link",
          arguments: {},
        });
        expect(firstText(result)).toBe(`link(${server}): accept`);
        expect(seen).toHaveLength(1);
        expect(seen[0]).toMatchObject({
          mode: "url",
          url: "https://connect.example/start",
        });
        const id = seen[0]?.mode === "url" ? seen[0].elicitationId : undefined;
        if (client === "modern") {
          expect(id).toBeUndefined();
        } else {
          expect(typeof id).toBe("string");
          expect(id).not.toBe("");
        }
        if (client === "legacy" && server === "modern") {
          await expect.poll(() => completed).toEqual([id]);
        } else {
          expect(completed).toEqual([]);
        }
      });
    }
  }

  it("does not tell a server that a client which declared only forms can open links", async () => {
    rig = createTestRig({
      servers: { modern: "modern", legacy: "legacy" },
      bridgeTools: true,
    });
    const modern = await modernRequest(rig.gateway, {
      view: AGGREGATE,
      principal: nobody("alice"),
      method: "tools/call",
      params: { name: "modern__open_link", arguments: {} },
    });
    expect(modern.error?.code).toBe(
      ProtocolErrorCode.MissingRequiredClientCapability,
    );
    const legacy = await modernRequest(rig.gateway, {
      view: AGGREGATE,
      principal: nobody("alice"),
      method: "tools/call",
      params: { name: "legacy__open_link", arguments: {} },
    });
    expect(legacy.result?.resultType).not.toBe("input_required");
    expect(legacy.result?.isError).toBe(true);
    const declared = rig.servers.legacy?.received
      .filter((entry) => entry.rpcMethod === "initialize")
      .map((entry) => JSON.stringify(entry.body));
    expect(declared?.some((body) => body.includes('"elicitation"'))).toBe(true);
    expect(declared?.some((body) => body.includes('"url"'))).toBe(false);
  });

  it("turns a legacy server's -32042 into a link question for a modern client and calls again after it", async () => {
    rig = createTestRig({ servers: { fake: "legacy" }, bridgeTools: true });
    const params = { name: "fake__needs_link", arguments: {} };
    const first = await modernRequest(rig.gateway, {
      view: AGGREGATE,
      principal: nobody("alice"),
      method: "tools/call",
      params,
      elicitation: "url",
    });
    expect(first.result?.resultType).toBe("input_required");
    const questions = questionsOf(first.result);
    expect(Object.values(questions)).toEqual([
      {
        method: "elicitation/create",
        params: {
          mode: "url",
          message: "Sign in to the bank first.",
          url: "https://bank.example/sign-in",
        },
      },
    ]);
    const retried = await modernRequest(rig.gateway, {
      view: AGGREGATE,
      principal: nobody("alice"),
      method: "tools/call",
      params: {
        ...params,
        requestState: String(first.result?.requestState),
        inputResponses: Object.fromEntries(
          Object.keys(questions).map((key) => [key, { action: "accept" }]),
        ),
      },
      elicitation: "url",
    });
    expect(JSON.stringify(retried.result?.content)).toContain("linked(legacy)");
    const calls = rig.servers.fake?.received.filter(
      (entry) => entry.rpcMethod === "tools/call",
    );
    expect(calls).toHaveLength(2);
    expect(JSON.stringify(calls?.[1]?.body)).not.toContain("inputResponses");
  });

  it("passes a legacy server's -32042 to a legacy client unchanged", async () => {
    rig = createTestRig({ servers: { fake: "legacy" }, bridgeTools: true });
    const caller = await rig.connect({
      era: "legacy",
      view: AGGREGATE,
      principal: nobody("alice"),
      urlElicitation: true,
      answer: () => ({ action: "accept" }),
    });
    await expect(
      caller.callTool({ name: "fake__needs_link", arguments: {} }),
    ).rejects.toMatchObject({
      code: ProtocolErrorCode.UrlElicitationRequired,
    });
    expect(
      firstText(
        await caller.callTool({ name: "fake__needs_link", arguments: {} }),
      ),
    ).toBe("linked(legacy)");
  });

  it("shows a legacy server's -32042 as bb's card in a thread and calls again after it", async () => {
    const asked: ElicitRequest["params"][] = [];
    rig = createTestRig({
      servers: { fake: "legacy" },
      bridgeTools: true,
      gateway: {
        askUser: ({ params }) => {
          asked.push(params);
          return Promise.resolve({ action: "accept" });
        },
      },
    });
    const caller = await rig.connect({
      era: "modern",
      view: AGGREGATE,
      principal: inThread("t1", "thr_1"),
    });
    const result = await caller.callTool({
      name: "fake__needs_link",
      arguments: {},
    });
    expect(firstText(result)).toBe("linked(legacy)");
    expect(asked).toMatchObject([
      { mode: "url", url: "https://bank.example/sign-in" },
    ]);
  });
});

describe("a retry that leaves out the answer", () => {
  it.each(ERAS)(
    "is asked the same question again (%s server)",
    async (server) => {
      rig = createTestRig({ servers: { fake: server } });
      const ask = { name: "fake__ask_color", arguments: {} };
      const first = await modernRequest(rig.gateway, {
        view: AGGREGATE,
        principal: nobody("alice"),
        method: "tools/call",
        params: ask,
      });
      const empty = await modernRequest(rig.gateway, {
        view: AGGREGATE,
        principal: nobody("alice"),
        method: "tools/call",
        params: {
          ...ask,
          requestState: String(first.result?.requestState),
          inputResponses: {},
        },
      });
      expect(empty.result?.resultType).toBe("input_required");
      const questions = questionsOf(empty.result);
      expect(Object.values(questions)).toEqual(
        Object.values(questionsOf(first.result)),
      );
      const answered = await modernRequest(rig.gateway, {
        view: AGGREGATE,
        principal: nobody("alice"),
        method: "tools/call",
        params: {
          ...ask,
          requestState: String(empty.result?.requestState),
          inputResponses: Object.fromEntries(
            Object.keys(questions).map((key) => [
              key,
              { action: "accept", content: { color: "amber" } },
            ]),
          ),
        },
      });
      expect(JSON.stringify(answered.result?.content)).toContain(
        `colour(${server}): amber`,
      );
    },
  );
});

describe("parked calls", () => {
  it("are lost in a restart, and the retry says so in bb's words", async () => {
    rig = createTestRig({ servers: { fake: "legacy" } });
    const ask = { name: "fake__ask_color", arguments: {} };
    const first = await modernRequest(rig.gateway, {
      view: AGGREGATE,
      principal: nobody("alice"),
      method: "tools/call",
      params: ask,
    });
    expect(first.result?.resultType).toBe("input_required");
    rig.restart();
    const late = await modernRequest(rig.gateway, {
      view: AGGREGATE,
      principal: nobody("alice"),
      method: "tools/call",
      params: {
        ...ask,
        requestState: String(first.result?.requestState),
        inputResponses: {
          question: { action: "accept", content: { color: "teal" } },
        },
      },
    });
    expect(late.result?.isError).toBe(true);
    expect(JSON.stringify(late.result?.content)).toMatch(RESTART_WORDING);
    const read = await modernRequest(rig.gateway, {
      view: AGGREGATE,
      principal: nobody("alice"),
      method: "tools/call",
      params: ask,
    });
    expect(read.result?.resultType).toBe("input_required");
  });

  it("carry a modern server's own state across a restart, since bb keeps none", async () => {
    rig = createTestRig({ servers: { fake: "modern" } });
    const ask = { name: "fake__ask_color", arguments: {} };
    const first = await modernRequest(rig.gateway, {
      view: AGGREGATE,
      principal: nobody("alice"),
      method: "tools/call",
      params: ask,
    });
    const key = Object.keys(questionsOf(first.result))[0] ?? "";
    rig.restart();
    const retried = await modernRequest(rig.gateway, {
      view: AGGREGATE,
      principal: nobody("alice"),
      method: "tools/call",
      params: {
        ...ask,
        requestState: String(first.result?.requestState),
        inputResponses: {
          [key]: { action: "accept", content: { color: "teal" } },
        },
      },
    });
    expect(JSON.stringify(retried.result?.content)).toContain(
      "colour(modern): teal",
    );
  });

  it.each(ERAS)(
    "end when their thread is stopped: the card is withdrawn and the server's call ends (%s server)",
    async (server) => {
      const withdrawn: string[] = [];
      rig = createTestRig({
        servers: { fake: server },
        gateway: {
          askUser: ({ threadId, signal }) =>
            new Promise<ElicitResult>((resolve) => {
              signal.addEventListener("abort", () => {
                withdrawn.push(threadId);
                resolve({ action: "cancel" });
              });
            }),
        },
      });
      const one = await rig.connect({
        era: "modern",
        view: AGGREGATE,
        principal: inThread("t1", "thr_1"),
      });
      const other = await rig.connect({
        era: "legacy",
        view: AGGREGATE,
        principal: inThread("t2", "thr_2"),
      });
      const stopped = one.callTool({ name: "fake__ask_color", arguments: {} });
      const kept = other.callTool({ name: "fake__ask_color", arguments: {} });
      await expect.poll(() => rig?.gateway.stopThread("thr_1")).toBe(1);
      expect(firstText(await stopped)).toMatch(/thread was stopped/u);
      expect(withdrawn).toEqual(["thr_1"]);
      await expect.poll(() => rig?.gateway.stopThread("thr_2")).toBe(1);
      expect(firstText(await kept)).toMatch(/thread was stopped/u);
      expect(withdrawn).toEqual(["thr_1", "thr_2"]);
      if (server === "legacy") {
        await expect
          .poll(
            () =>
              rig?.servers.fake?.received.filter(
                (entry) => entry.rpcMethod === "notifications/cancelled",
              ).length,
          )
          .toBe(2);
      }
    },
  );

  it("end when the caller cancels its own request", async () => {
    const withdrawn: string[] = [];
    const asked: string[] = [];
    rig = createTestRig({
      servers: { fake: "legacy" },
      gateway: {
        askUser: ({ threadId, signal }) =>
          new Promise<ElicitResult>((resolve) => {
            asked.push(threadId);
            signal.addEventListener("abort", () => {
              withdrawn.push(threadId);
              resolve({ action: "cancel" });
            });
          }),
      },
    });
    const caller = await rig.connect({
      era: "legacy",
      view: AGGREGATE,
      principal: inThread("t1", "thr_1"),
    });
    const cancel = new AbortController();
    const call = caller.callTool(
      { name: "fake__ask_color", arguments: {} },
      { signal: cancel.signal },
    );
    await expect.poll(() => asked).toEqual(["thr_1"]);
    cancel.abort();
    await expect(call).rejects.toThrow();
    await expect.poll(() => withdrawn).toEqual(["thr_1"]);
  });
});

describe("a legacy server that withdraws its question", () => {
  it("withdraws bb's card in the thread", async () => {
    const withdrawn: string[] = [];
    rig = createTestRig({
      servers: { fake: "legacy" },
      bridgeTools: true,
      gateway: {
        askUser: ({ threadId, signal }) =>
          new Promise<ElicitResult>((resolve) => {
            signal.addEventListener("abort", () => {
              withdrawn.push(threadId);
              resolve({ action: "cancel" });
            });
          }),
      },
    });
    const caller = await rig.connect({
      era: "modern",
      view: AGGREGATE,
      principal: inThread("t1", "thr_1"),
    });
    const result = await caller.callTool({
      name: "fake__ask_then_withdraw",
      arguments: { afterMs: 100 },
    });
    expect(firstText(result)).toBe("withdrawn(legacy)");
    expect(withdrawn).toEqual(["thr_1"]);
  });

  it("voids the question of a parked call, which then finishes without it", async () => {
    rig = createTestRig({ servers: { fake: "legacy" }, bridgeTools: true });
    const params = {
      name: "fake__ask_then_withdraw",
      arguments: { afterMs: 100 },
    };
    const first = await modernRequest(rig.gateway, {
      view: AGGREGATE,
      principal: nobody("alice"),
      method: "tools/call",
      params,
    });
    expect(first.result?.resultType).toBe("input_required");
    await new Promise((resolve) => setTimeout(resolve, 300));
    const retried = await modernRequest(rig.gateway, {
      view: AGGREGATE,
      principal: nobody("alice"),
      method: "tools/call",
      params: {
        ...params,
        requestState: String(first.result?.requestState),
        inputResponses: {
          question: { action: "accept", content: { color: "late" } },
        },
      },
    });
    expect(JSON.stringify(retried.result?.content)).toContain(
      "withdrawn(legacy)",
    );
  });
});

describe("routing a legacy server's questions to the right thread", () => {
  it("keeps the interleaved questions of two threads on one legacy server apart", async () => {
    const pending: {
      threadId: string;
      message: string;
      answer: (result: ElicitResult) => void;
    }[] = [];
    rig = createTestRig({
      servers: { fake: "legacy" },
      gateway: {
        askUser: ({ threadId, params }) =>
          new Promise<ElicitResult>((resolve) => {
            pending.push({
              threadId,
              message: params.message,
              answer: resolve,
            });
          }),
      },
    });
    const one = await rig.connect({
      era: "modern",
      view: AGGREGATE,
      principal: inThread("t1", "thr_1"),
    });
    const two = await rig.connect({
      era: "legacy",
      view: AGGREGATE,
      principal: inThread("t2", "thr_2"),
    });
    const first = one.callTool({ name: "fake__ask_twice", arguments: {} });
    const second = two.callTool({ name: "fake__ask_twice", arguments: {} });
    const answerNext = async (threadId: string, color: string) => {
      await expect
        .poll(() => pending.some((entry) => entry.threadId === threadId))
        .toBe(true);
      const index = pending.findIndex((entry) => entry.threadId === threadId);
      const [entry] = pending.splice(index, 1);
      entry?.answer({ action: "accept", content: { color } });
      return entry?.message;
    };
    expect(await answerNext("thr_2", "two-a")).toBe("First colour?");
    expect(await answerNext("thr_1", "one-a")).toBe("First colour?");
    expect(await answerNext("thr_1", "one-b")).toBe("Second colour?");
    expect(await answerNext("thr_2", "two-b")).toBe("Second colour?");
    expect(firstText(await first)).toBe("colours(legacy): one-a, one-b");
    expect(firstText(await second)).toBe("colours(legacy): two-a, two-b");
  });

  it("keeps the interleaved questions of two clients without a thread on one legacy server apart", async () => {
    const current = createTestRig({ servers: { fake: "legacy" } });
    rig = current;
    const gates: Record<string, () => void> = {};
    const client = (name: string) =>
      current.connect({
        era: "legacy",
        view: AGGREGATE,
        principal: nobody(name),
        answer: async (params) => {
          await new Promise<void>((resolve) => {
            gates[`${name}:${params.message}`] = resolve;
          });
          return {
            action: "accept",
            content: { color: `${name}-${params.message.slice(0, 5)}` },
          };
        },
      });
    const alice = await client("alice");
    const bob = await client("bob");
    const first = alice.callTool({ name: "fake__ask_twice", arguments: {} });
    const second = bob.callTool({ name: "fake__ask_twice", arguments: {} });
    for (const gate of [
      "bob:First colour?",
      "alice:First colour?",
      "alice:Second colour?",
      "bob:Second colour?",
    ]) {
      await expect.poll(() => gate in gates).toBe(true);
      gates[gate]?.();
    }
    expect(firstText(await first)).toBe(
      "colours(legacy): alice-First, alice-Secon",
    );
    expect(firstText(await second)).toBe(
      "colours(legacy): bob-First, bob-Secon",
    );
  });
});

const ASKED = "test.example/asked";
const ANSWERED = "test.example/answered";
const metaSchema = z.looseObject({ _meta: z.unknown() });
const textSchema = z.looseObject({
  content: z.array(
    z.looseObject({ type: z.string(), text: z.string().optional() }),
  ),
});

function answeredMeta(meta: unknown): Record<string, string> {
  return {
    [ANSWERED]: z.looseObject({ [ASKED]: z.string() }).parse(meta)[ASKED],
  };
}

function elicitAnswer(params: ElicitRequest["params"]): ElicitResult {
  return params.mode === "url"
    ? { action: "accept", _meta: answeredMeta(params._meta) }
    : {
        action: "accept",
        content: { color: "red" },
        _meta: answeredMeta(params._meta),
      };
}

function inputAnswer(method: string, params: Record<string, unknown>) {
  const _meta = answeredMeta(params._meta);
  if (method === "sampling/createMessage") {
    return {
      role: "assistant",
      content: { type: "text", text: "Hi." },
      model: "fake-model",
      _meta,
    };
  }
  if (method === "roots/list") return { roots: [], _meta };
  return params.mode === "url"
    ? { action: "accept", _meta }
    : { action: "accept", content: { color: "red" }, _meta };
}

function answerMetaSeenBy(current: TestRig): unknown[] {
  const bodySchema = z.looseObject({
    params: z
      .looseObject({ inputResponses: z.record(z.string(), metaSchema) })
      .optional(),
    result: metaSchema.optional(),
  });
  return (current.servers.fake?.received ?? []).flatMap((entry) => {
    const body = bodySchema.safeParse(entry.body);
    if (!body.success) return [];
    const answers =
      body.data.params?.inputResponses === undefined
        ? body.data.result === undefined
          ? []
          : [body.data.result]
        : Object.values(body.data.params.inputResponses);
    return answers.map((answer) => answer._meta);
  });
}

function answeredText(server: "modern" | "legacy", keys: string[]): string {
  return server === "modern"
    ? "answered(modern)"
    : `answered(legacy): ${JSON.stringify(Object.fromEntries(keys.map((key) => [key, { [ANSWERED]: key }])))}`;
}

describe("_meta on questions and answers across eras", () => {
  const MODERN_ASKS = ["form", "link", "sample", "roots"];
  const LEGACY_ASKS = ["form", "link"];

  for (const server of ERAS) {
    const ask = server === "modern" ? MODERN_ASKS : LEGACY_ASKS;

    it(`keeps _meta both ways between a modern client and a ${server} server`, async () => {
      rig = createTestRig({ servers: { fake: server }, bridgeTools: true });
      const asked: unknown[] = [];
      let params: Record<string, unknown> = {
        name: "fake__ask_meta",
        arguments: { ask },
      };
      let finished: string | null = null;
      for (
        let round = 0;
        round <= ask.length && finished === null;
        round += 1
      ) {
        const reply = await modernRequest(rig.gateway, {
          view: AGGREGATE,
          principal: nobody("alice"),
          method: "tools/call",
          params,
          elicitation: "url",
          capabilities: { sampling: {}, roots: {} },
        });
        if (reply.result?.resultType !== "input_required") {
          finished = firstText(textSchema.parse(reply.result));
          continue;
        }
        const questions = questionsOf(reply.result);
        asked.push(
          ...Object.values(questions).map((question) => question.params._meta),
        );
        params = {
          ...params,
          requestState: reply.result.requestState,
          inputResponses: Object.fromEntries(
            Object.entries(questions).map(([key, question]) => [
              key,
              inputAnswer(question.method, question.params),
            ]),
          ),
        };
      }
      expect(finished).toBe(answeredText(server, ask));
      expect(asked).toEqual(ask.map((key) => ({ [ASKED]: key })));
      expect(answerMetaSeenBy(rig)).toEqual(
        ask.map((key) => ({ [ANSWERED]: key })),
      );
    });

    it(`keeps _meta both ways between a legacy client and a ${server} server`, async () => {
      rig = createTestRig({ servers: { fake: server }, bridgeTools: true });
      const asked: unknown[] = [];
      const caller = await rig.connect({
        era: "legacy",
        view: AGGREGATE,
        principal: nobody("alice"),
        urlElicitation: true,
        answer: (params) => {
          asked.push(params._meta);
          return elicitAnswer(params);
        },
      });
      const result = await caller.callTool({
        name: "fake__ask_meta",
        arguments: { ask: LEGACY_ASKS },
      });
      expect(firstText(result)).toBe(answeredText(server, LEGACY_ASKS));
      expect(asked).toEqual(LEGACY_ASKS.map((key) => ({ [ASKED]: key })));
      expect(answerMetaSeenBy(rig)).toEqual(
        LEGACY_ASKS.map((key) => ({ [ANSWERED]: key })),
      );
    });
  }
});

describe("a legacy client's answer to a modern server's form", () => {
  it("reaches the server as given, which judges it against its own schema", async () => {
    rig = createTestRig({ servers: { fake: "modern" } });
    const caller = await rig.connect({
      era: "legacy",
      view: AGGREGATE,
      principal: nobody("alice"),
      answer: () => ({ action: "accept", content: { shade: "red" } }),
    });
    const result = await caller.callTool({
      name: "fake__ask_color",
      arguments: {},
    });
    expect(result.isError).not.toBe(true);
    expect(firstText(result)).toBe("no colour (accept)");
  });
});
