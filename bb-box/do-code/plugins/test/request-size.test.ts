import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createModelAccessPlugin } from "../model-access/server.ts";
import { type Bb, deployment } from "./helpers.ts";

type Body = {
  system?: { text: string }[];
  tools?: { name: string }[];
  messages?: { role: string; content: unknown }[];
  thread?: { type: string; previous_message_id?: string };
};

/** Anthropic's stream of an answer that calls one tool. */
function callingTool(name: string, input: object): Response {
  const events = [
    {
      type: "message_start",
      message: {
        id: "msg_1",
        type: "message",
        role: "assistant",
        model: "claude-opus-5-5",
        content: [],
        stop_reason: null,
        usage: { input_tokens: 10, output_tokens: 1 },
      },
    },
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "tool_use", id: "toolu_1", name, input: {} },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "input_json_delta", partial_json: JSON.stringify(input) },
    },
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: { stop_reason: "tool_use" },
      usage: { output_tokens: 5 },
    },
    { type: "message_stop" },
  ];
  return new Response(
    events
      .map(
        (event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
      )
      .join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

const turnedDown = () =>
  Response.json(
    {
      type: "error",
      error: { type: "invalid_request_error", message: "Turned down." },
    },
    { status: 400 },
  );

/**
 * What a thread's first request to Anthropic weighs, read from the request a fresh thread makes
 * (turned down here, so nothing is asked of Anthropic). Each request after it carries the same
 * prefix, so a few hundred characters here are paid in every request of every thread.
 *
 * Measured on 2026-10-20, in characters of the JSON sent: before tools were deferred and their
 * descriptions shortened, system 11,341, tools 34,785, the whole body 46,843; after, system
 * 12,162, tools 19,506, the whole body 32,396. The budget leaves a little room above that: a
 * change that goes past it should be one that was meant to.
 */
const BUDGET = { system: 13_500, tools: 21_000, total: 35_000 };

describe("the first request of a thread", () => {
  let bb: Bb;
  beforeAll(async () => {
    bb = await deployment({ DOCODE_TITLE_MODEL: "off" }, [
      createModelAccessPlugin(),
    ]);
    await bb.api("sawyer", "PUT", "/api/v1/model-access/sign-ins/key", {
      scope: "personal",
      provider: "anthropic",
      key: "sk-ant-api-sawyer",
    });
  });
  afterAll(() => bb.close());

  it("stays within its budget, and leaves out the tools that are loaded on demand", async () => {
    const bodies: Body[] = [];
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith("https://api.anthropic.com/"))
        return real(input, init);
      bodies.push(JSON.parse(String(init?.body)) as Body);
      return Response.json(
        {
          type: "error",
          error: { type: "invalid_request_error", message: "Turned down." },
        },
        { status: 400 },
      );
    }) as typeof fetch);
    try {
      const thread = await bb.api<{ id: string }>(
        "sawyer",
        "POST",
        "/api/v1/threads",
        {
          model: "anthropic/claude-opus-5-5",
        },
      );
      await bb.api("sawyer", "POST", `/api/v1/threads/${thread.id}/messages`, {
        text: "hello",
        requestId: "size-1",
      });
      await bb.follow(
        "sawyer",
        thread.id,
        (state) => !state.busy && bodies.length > 0,
      );
    } finally {
      vi.unstubAllGlobals();
    }
    const body = bodies[0]!;
    const system = (body.system ?? [])
      .map((block) => block.text)
      .join("\n").length;
    const tools = JSON.stringify(body.tools ?? []).length;
    const total = JSON.stringify(body).length;
    expect(system).toBeLessThanOrEqual(BUDGET.system);
    expect(tools).toBeLessThanOrEqual(BUDGET.tools);
    expect(total).toBeLessThanOrEqual(BUDGET.total);
    const names = (body.tools ?? []).map((tool) => tool.name);
    expect(names).toContain("load_tools");
    expect(names).toContain("bash");
    for (const deferred of [
      "visual",
      "panel",
      "schedule",
      "skill",
      "extension",
      "request_secret",
      "save_attachment",
    ]) {
      expect(names).not.toContain(deferred);
    }
  });

  it("sends a tool loaded mid-thread as an addition, leaving the cached list of tools as it was", async () => {
    const bodies: Body[] = [];
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith("https://api.anthropic.com/"))
        return real(input, init);
      bodies.push(JSON.parse(String(init?.body)) as Body);
      return bodies.length === 1
        ? callingTool("load_tools", { names: ["visual"] })
        : turnedDown();
    }) as typeof fetch);
    try {
      const thread = await bb.api<{ id: string }>(
        "sawyer",
        "POST",
        "/api/v1/threads",
        {
          model: "anthropic/claude-opus-5-5",
        },
      );
      await bb.api("sawyer", "POST", `/api/v1/threads/${thread.id}/messages`, {
        text: "draw me something",
        requestId: "size-2",
      });
      await bb.follow(
        "sawyer",
        thread.id,
        (state) => !state.busy && bodies.length > 1,
      );
    } finally {
      vi.unstubAllGlobals();
    }
    const [first, second] = bodies as [Body, Body];
    // The second request continues the first's message thread, so the server keeps the list of
    // tools it was given, which the cache holds; the new tool comes after it, as an addition.
    expect(first.tools?.length).toBeGreaterThan(0);
    expect(first.thread).toEqual({ type: "create" });
    expect(second.thread?.type).toBe("continue");
    expect(second.tools).toBeUndefined();
    const later = JSON.stringify(second.messages);
    expect(later).toContain('"type":"tool_addition"');
    expect(later).toContain('"name":"visual"');
    expect(later).toContain("page-style");
  });
});
