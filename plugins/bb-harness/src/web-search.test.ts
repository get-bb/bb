import type { Credential } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import { describe, expect, it } from "vitest";
import {
  CLAUDE_SEARCH_MODEL,
  CODEX_SEARCH_MODEL,
  createWebSearchTool,
  OPENROUTER_SEARCH_MODEL,
  WEB_CLOSING_LINE,
  type WebSearchArgs,
} from "./web-search.js";

interface Sent {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}
interface Answer {
  status: number;
  body: unknown;
  hang?: boolean;
}
interface Outcome {
  isError: boolean;
  text: string;
  details: unknown;
  usage: unknown;
}

const CODEX = "https://chatgpt.com/";
const ANTHROPIC = "https://api.anthropic.com/";
const OPENROUTER = "https://openrouter.ai/";
const EXA = "https://mcp.exa.ai/";
const POOL = "http://127.0.0.1:38886/api/v1/plugins/account-pool/http";

function world(options: Partial<WebSearchArgs> = {}) {
  const sent: Sent[] = [];
  const answers = new Map<string, Answer>();
  const signedIn = new Map<string, Credential>();
  const asked: string[] = [];
  const tool = createWebSearchTool({
    signIn: async (providerId) => {
      asked.push(providerId);
      return signedIn.get(providerId);
    },
    fetch: async (url, init) => {
      sent.push({
        url,
        headers: Object.fromEntries(new Headers(init.headers)),
        body: JSON.parse(String(init.body)) as Record<string, unknown>,
      });
      const base = [...answers.keys()].find((start) => url.startsWith(start));
      const answer = base === undefined ? undefined : answers.get(base);
      if (answer === undefined) {
        return new Response("nothing stands in here", { status: 599 });
      }
      if (answer.hang === true) {
        return new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => {
            reject(init.signal?.reason);
          });
        });
      }
      if (typeof answer.body === "string") {
        return new Response(answer.body, { status: answer.status });
      }
      return Response.json(answer.body, { status: answer.status });
    },
    ...options,
  });
  async function search(query: string, signal?: AbortSignal): Promise<Outcome> {
    const result = (await tool.tool.execute(
      { query } as never,
      {} as never,
      { abortSignal: signal } as never,
    )) as {
      isError?: boolean;
      output: { text: string }[];
      details?: unknown;
      usage?: unknown;
    };
    return {
      isError: result.isError === true,
      text: result.output.map((part) => part.text).join(""),
      details: result.details,
      usage: result.usage,
    };
  }
  return { tool, sent, answers, signedIn, asked, search };
}

const oauth = (
  access: string,
  extra: Record<string, unknown> = {},
): Credential => ({
  type: "oauth",
  access,
  refresh: "refresh",
  expires: Date.now() + 3_600_000,
  ...extra,
});

const codexStream = (...events: unknown[]) =>
  events
    .map((event) => `event: x\ndata: ${JSON.stringify(event)}\n\n`)
    .join("");

const exaAnswer = (text: string): Answer => ({
  status: 200,
  body: `event: message\ndata: ${JSON.stringify({
    result: { content: [{ type: "text", text }] },
  })}\n\n`,
});

describe("the web_search tool", () => {
  it("asks OpenRouter to search and answer with the newest Haiku, and passes on the answer with its sources and what it cost", async () => {
    const here = world();
    here.signedIn.set("openrouter", { type: "api_key", key: "sk-or-test" });
    here.answers.set(OPENROUTER, {
      status: 200,
      body: {
        choices: [
          {
            message: {
              content: "The ferry runs every 20 minutes until 01:40.",
              annotations: [
                {
                  type: "url_citation",
                  url_citation: {
                    url: "https://ttsl.pt/horarios",
                    title: "Horários",
                  },
                },
                {
                  type: "url_citation",
                  url_citation: {
                    url: "https://ttsl.pt/horarios",
                    title: "Again",
                  },
                },
                {
                  type: "url_citation",
                  url_citation: { url: "https://example.org/guide" },
                },
              ],
            },
          },
        ],
        usage: { prompt_tokens: 1200, completion_tokens: 60, cost: 0.0123 },
      },
    });
    const found = await here.search(
      "  When does the Cacilhas ferry stop running?  ",
    );
    expect(found.isError).toBe(false);
    expect(found.text).toBe(
      [
        "The ferry runs every 20 minutes until 01:40.",
        "Sources:\n1. Horários\n   https://ttsl.pt/horarios\n2. https://example.org/guide\n   https://example.org/guide",
        WEB_CLOSING_LINE,
      ].join("\n\n"),
    );
    expect(here.sent).toHaveLength(1);
    const sent = here.sent[0]!;
    expect(sent.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(sent.headers.authorization).toBe("Bearer sk-or-test");
    expect(sent.body).toMatchObject({
      model: "anthropic/claude-haiku-5.5",
      plugins: [{ id: "web", max_results: 6 }],
      usage: { include: true },
    });
    expect(
      (sent.body.messages as { role: string; content: string }[]).at(-1),
    ).toEqual({
      role: "user",
      content: "When does the Cacilhas ferry stop running?",
    });
    expect(found.usage).toEqual({
      input: 1200,
      output: 60,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 1260,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.0123 },
    });
    expect(found.details).toEqual({
      via: "OpenRouter",
      sources: [
        { url: "https://ttsl.pt/horarios", title: "Horários" },
        {
          url: "https://example.org/guide",
          title: "https://example.org/guide",
        },
      ],
    });
    expect(JSON.stringify(found)).not.toContain("sk-or-test");
  });

  it("searches with an OpenRouter subscription sign-in too, with the key it holds", async () => {
    const here = world({ keyless: false });
    here.signedIn.set("openrouter", oauth("sk-or-from-oauth"));
    here.answers.set(OPENROUTER, {
      status: 200,
      body: { choices: [{ message: { content: "An answer." } }] },
    });
    const found = await here.search("anything");
    expect(found.isError).toBe(false);
    expect(found.text).toContain("No sources were returned.");
    expect(here.sent[0]?.headers.authorization).toBe("Bearer sk-or-from-oauth");
  });

  it("treats an answer that was cut off as a failed search, and asks the next route", async () => {
    const here = world({ keyless: false });
    here.signedIn.set("anthropic", oauth("claude-token"));
    here.answers.set(ANTHROPIC, {
      status: 200,
      body: {
        stop_reason: "max_tokens",
        content: [{ type: "text", text: "The first three models are" }],
      },
    });
    expect(await here.search("Which models came out?")).toMatchObject({
      isError: true,
      text: "The search failed. Claude: the answer was cut off before it was complete",
    });

    here.signedIn.set("openrouter", { type: "api_key", key: "sk-or-test" });
    here.answers.set(OPENROUTER, {
      status: 200,
      body: { choices: [{ message: { content: "All five of them." } }] },
    });
    const found = await here.search("Which models came out?");
    expect(found.isError).toBe(false);
    expect(found.text).toContain("All five of them.");
    expect(found.text).not.toContain("The first three");

    here.answers.set(OPENROUTER, {
      status: 200,
      body: {
        choices: [
          { finish_reason: "length", message: { content: "All five" } },
        ],
      },
    });
    here.signedIn.set("openai-codex", oauth("codex-token"));
    here.answers.set(CODEX, {
      status: 200,
      body: codexStream(
        { type: "response.output_text.delta", delta: "All" },
        { type: "response.incomplete" },
      ),
    });
    const cutOff = await here.search("Which models came out?");
    expect(cutOff.isError).toBe(true);
    expect(cutOff.text.match(/cut off/gu)).toHaveLength(3);
  });

  it("tells every model that searches what day it is", async () => {
    const here = world({
      keyless: false,
      now: () => new Date("2026-12-29T23:30:00Z"),
    });
    here.signedIn.set("openai-codex", oauth("codex-token"));
    here.signedIn.set("anthropic", oauth("claude-token"));
    here.signedIn.set("openrouter", { type: "api_key", key: "sk-or-test" });
    await here.search("What is new?");
    expect(here.sent).toHaveLength(3);
    for (const sent of here.sent) {
      expect(JSON.stringify(sent.body)).toContain(
        "Today's date is 2026-12-29 (UTC).",
      );
    }
  });

  it("reports a refused or empty search as a failure the agent can read, and sends nothing for an empty or overlong question", async () => {
    const here = world({ keyless: false });
    here.signedIn.set("openrouter", { type: "api_key", key: "sk-or-test" });
    here.answers.set(OPENROUTER, {
      status: 402,
      body: { error: { message: "Insufficient credits" } },
    });
    expect(await here.search("anything")).toMatchObject({
      isError: true,
      text: "The search failed. OpenRouter: HTTP 402: Insufficient credits",
    });
    here.answers.set(OPENROUTER, {
      status: 200,
      body: { choices: [{ message: { content: "  " } }] },
    });
    expect(await here.search("anything")).toMatchObject({
      isError: true,
      text: "The search failed. OpenRouter: came back empty",
    });
    here.sent.length = 0;
    expect(await here.search("   ")).toMatchObject({
      isError: true,
      text: "Give a question to search for.",
    });
    expect(await here.search("x".repeat(1_001))).toMatchObject({
      isError: true,
      text: "That is too long to search for. Ask one question.",
    });
    expect(here.sent).toEqual([]);
  });

  it("searches with the ChatGPT subscription first, with the newest Luna, at no cost to the thread", async () => {
    const here = world();
    here.signedIn.set(
      "openai-codex",
      oauth("codex-token", { accountId: "acct-1" }),
    );
    here.signedIn.set("anthropic", oauth("claude-token"));
    here.signedIn.set("openrouter", { type: "api_key", key: "sk-or-test" });
    here.answers.set(CODEX, {
      status: 200,
      body: codexStream(
        {
          type: "response.output_item.done",
          item: {
            type: "web_search_call",
            action: { sources: [{ url: "https://seen.example" }] },
          },
        },
        { type: "response.output_text.delta", delta: "Bun 1.4.4 came out " },
        { type: "response.output_text.delta", delta: "on October 22." },
        {
          type: "response.output_item.done",
          item: {
            type: "message",
            content: [
              {
                annotations: [
                  { url: "https://bun.sh/blog", title: "Bun blog" },
                ],
              },
            ],
          },
        },
        {
          type: "response.completed",
          response: { usage: { input_tokens: 900, output_tokens: 40 } },
        },
      ),
    });
    const found = await here.search("What is the latest Bun?");
    expect(found.isError).toBe(false);
    expect(found.text).toBe(
      [
        "Bun 1.4.4 came out on October 22.",
        "Sources:\n1. Bun blog\n   https://bun.sh/blog",
        WEB_CLOSING_LINE,
      ].join("\n\n"),
    );
    expect(here.sent.map((sent) => sent.url)).toEqual([
      "https://chatgpt.com/backend-api/codex/responses",
    ]);
    const sent = here.sent[0]!;
    expect(sent.headers.authorization).toBe("Bearer codex-token");
    expect(sent.headers["chatgpt-account-id"]).toBe("acct-1");
    expect(sent.headers.originator).toBe("pi");
    expect(sent.body).toMatchObject({
      model: "gpt-6-luna",
      tools: [{ type: "web_search" }],
      store: false,
      stream: true,
    });
    expect(found.usage).toMatchObject({
      input: 900,
      output: 40,
      cost: { total: 0 },
    });
    expect(JSON.stringify(found)).not.toContain("codex-token");
  });

  it("lists the sources ChatGPT saw when it cited none, and reads the account from the token", async () => {
    const here = world();
    const claims = btoa(
      JSON.stringify({
        "https://api.openai.com/auth": { chatgpt_account_id: "acct-jwt" },
      }),
    );
    here.signedIn.set("openai-codex", oauth(`head.${claims}.sig`));
    here.answers.set(CODEX, {
      status: 200,
      body: codexStream(
        {
          type: "response.output_item.done",
          item: {
            action: {
              sources: [
                { url: "https://a.example", title: "A" },
                { name: "finance" },
              ],
            },
          },
        },
        { type: "response.output_text.delta", delta: "Up 2%." },
      ),
    });
    const found = await here.search("How did the index do?");
    expect(found.text).toContain(
      "Sources:\n1. A\n   https://a.example\n2. OpenAI's finance data",
    );
    expect(here.sent[0]?.headers["chatgpt-account-id"]).toBe("acct-jwt");
  });

  it("searches with a Claude subscription, as Claude Code does, with the newest Haiku", async () => {
    const here = world();
    here.signedIn.set("anthropic", oauth("claude-token"));
    here.answers.set(ANTHROPIC, {
      status: 200,
      body: {
        content: [
          { type: "server_tool_use", name: "web_search" },
          { type: "web_search_tool_result", content: [] },
          {
            type: "text",
            text: "Snowdon, at 1,085 m.",
            citations: [
              {
                url: "https://en.wikipedia.org/wiki/Snowdon",
                title: "Snowdon",
              },
            ],
          },
        ],
        usage: { input_tokens: 3000, output_tokens: 20 },
      },
    });
    const found = await here.search("What is the tallest mountain in Wales?");
    expect(found.isError).toBe(false);
    expect(found.text).toContain("Snowdon, at 1,085 m.");
    expect(found.text).toContain(
      "1. Snowdon\n   https://en.wikipedia.org/wiki/Snowdon",
    );
    const sent = here.sent[0]!;
    expect(sent.url).toBe("https://api.anthropic.com/v1/messages");
    expect(sent.headers.authorization).toBe("Bearer claude-token");
    expect(sent.headers["anthropic-beta"]).toContain("oauth-2025-04-20");
    expect(sent.headers["user-agent"]).toMatch(/^claude-cli\//u);
    expect(sent.body).toMatchObject({
      model: "claude-haiku-5-5",
      tools: [{ type: "web_search_20250305", name: "web_search" }],
    });
    expect((sent.body.system as { text: string }[])[0]?.text).toContain(
      "Claude Code",
    );
    expect(found.usage).toMatchObject({ input: 3000, output: 20 });
  });

  it("searches through the Account Pooler with its token, and lets the pool pick the ChatGPT account", async () => {
    const here = world();
    here.signedIn.set(
      "account-pool-codex",
      oauth("pool-token", { baseUrl: `${POOL}/v1` }),
    );
    here.answers.set(POOL, {
      status: 200,
      body: codexStream(
        { type: "response.output_text.delta", delta: "Pooled answer." },
        {
          type: "response.completed",
          response: { usage: { input_tokens: 10, output_tokens: 2 } },
        },
      ),
    });
    const found = await here.search("anything");
    expect(found.isError).toBe(false);
    expect(found.details).toMatchObject({
      via: "ChatGPT through Account Pooler",
    });
    const sent = here.sent[0]!;
    expect(sent.url).toBe(`${POOL}/v1/responses`);
    expect(sent.headers.authorization).toBe("Bearer pool-token");
    expect(sent.headers["chatgpt-account-id"]).toBeUndefined();
    expect(sent.body).toMatchObject({ model: "gpt-6-luna", stream: true });
  });

  it("searches through the Account Pooler's Claude accounts as Claude Code does", async () => {
    const here = world();
    here.signedIn.set(
      "account-pool-claude",
      oauth("pool-token", { baseUrl: POOL }),
    );
    here.answers.set(POOL, {
      status: 200,
      body: { content: [{ type: "text", text: "Pooled answer." }] },
    });
    const found = await here.search("anything");
    expect(found.isError).toBe(false);
    expect(found.details).toMatchObject({
      via: "Claude through Account Pooler",
    });
    const sent = here.sent[0]!;
    expect(sent.url).toBe(`${POOL}/v1/messages`);
    expect(sent.headers.authorization).toBe("Bearer pool-token");
    expect(sent.headers["anthropic-beta"]).toContain("oauth-2025-04-20");
    expect(sent.body).toMatchObject({ model: "claude-haiku-5-5" });
  });

  it("skips an Account Pooler sign-in that holds no route", async () => {
    const here = world();
    here.signedIn.set("account-pool-codex", oauth("pool-token"));
    here.answers.set(EXA, exaAnswer("Title: T\nURL: https://t.example\nText"));
    expect((await here.search("anything")).isError).toBe(false);
    expect(here.sent.map((sent) => new URL(sent.url).host)).toEqual([
      "mcp.exa.ai",
    ]);
  });

  it("does not search with an API key sign-in to OpenAI or Anthropic, only a subscription", async () => {
    const here = world();
    here.signedIn.set("anthropic", { type: "api_key", key: "sk-ant" });
    here.signedIn.set("openai-codex", { type: "api_key", key: "sk-oa" });
    here.answers.set(EXA, exaAnswer("Title: T\nURL: https://t.example\nText"));
    expect((await here.search("anything")).isError).toBe(false);
    expect(here.sent.map((sent) => new URL(sent.url).host)).toEqual([
      "mcp.exa.ai",
    ]);
  });

  it("tries the routes in Do Code's order and asks the sign-ins for each", async () => {
    const here = world();
    here.signedIn.set("openai-codex", oauth("codex-token"));
    here.signedIn.set("anthropic", oauth("claude-token"));
    here.signedIn.set("openrouter", { type: "api_key", key: "sk-or-test" });
    here.answers.set(CODEX, { status: 500, body: "down" });
    here.answers.set(ANTHROPIC, {
      status: 529,
      body: { error: { message: "Overloaded" } },
    });
    here.answers.set(OPENROUTER, {
      status: 200,
      body: { choices: [{ message: { content: "  " } }] },
    });
    here.answers.set(
      EXA,
      exaAnswer("Title: Found\nURL: https://f.example\nok"),
    );
    const found = await here.search("anything");
    expect(found.isError).toBe(false);
    expect(found.details).toMatchObject({ via: "Exa" });
    expect(here.asked).toEqual([
      "openai-codex",
      "account-pool-codex",
      "anthropic",
      "account-pool-claude",
      "openrouter",
    ]);
    expect(here.sent.map((sent) => new URL(sent.url).host)).toEqual([
      "chatgpt.com",
      "api.anthropic.com",
      "openrouter.ai",
      "mcp.exa.ai",
    ]);
  });

  it("tries the next way when one fails, gives Exa's results as they are, and says what each said when all fail", async () => {
    const here = world();
    here.signedIn.set("openai-codex", oauth("codex-token"));
    here.answers.set(CODEX, { status: 429, body: "usage limit reached" });
    here.answers.set(
      EXA,
      exaAnswer(
        "Title: Snowdon\nURL: https://snowdon.example\nHighlights:\n1,085 m",
      ),
    );
    const found = await here.search("What is the tallest mountain in Wales?");
    expect(found.isError).toBe(false);
    expect(found.text).toBe(
      [
        "Title: Snowdon\nURL: https://snowdon.example\nHighlights:\n1,085 m",
        WEB_CLOSING_LINE,
      ].join("\n\n"),
    );
    expect(found.details).toEqual({
      via: "Exa",
      sources: [{ url: "https://snowdon.example", title: "Snowdon" }],
    });
    expect(found.usage).toMatchObject({ totalTokens: 0, cost: { total: 0 } });
    const body = here.sent[1]!.body;
    expect(body).toMatchObject({
      method: "tools/call",
      params: {
        name: "web_search_exa",
        arguments: {
          query: "What is the tallest mountain in Wales?",
          numResults: 6,
        },
      },
    });

    here.answers.set(EXA, { status: 503, body: "busy" });
    expect(await here.search("anything")).toMatchObject({
      isError: true,
      text: "The search failed. ChatGPT: HTTP 429: usage limit reached; Exa: HTTP 503: busy",
    });
  });

  it("reads Exa's plain JSON answer, its errors, and cuts a long one short", async () => {
    const here = world();
    here.answers.set(EXA, {
      status: 200,
      body: {
        result: { content: [{ type: "text", text: "y".repeat(13_000) }] },
      },
    });
    const long = await here.search("long");
    expect(long.text).toContain(`${"y".repeat(12_000)}\n[Cut short.]`);
    here.answers.set(EXA, {
      status: 200,
      body: { error: { message: "rate limited" } },
    });
    expect((await here.search("again")).text).toBe(
      "The search failed. Exa: rate limited",
    );
    here.answers.set(EXA, {
      status: 200,
      body: {
        result: {
          isError: true,
          content: [{ type: "text", text: "bad query" }],
        },
      },
    });
    expect((await here.search("again")).text).toBe(
      "The search failed. Exa: bad query",
    );
  });

  it("gives up on a way that takes too long and goes on to the next", async () => {
    const here = world({ timeoutMs: 50 });
    here.signedIn.set("anthropic", oauth("claude-token"));
    here.answers.set(ANTHROPIC, { status: 200, body: {}, hang: true });
    here.answers.set(EXA, exaAnswer("Title: Late\nURL: https://l.example\nok"));
    const found = await here.search("anything");
    expect(found.isError).toBe(false);
    expect(found.details).toMatchObject({ via: "Exa" });

    here.answers.set(EXA, { status: 200, body: {}, hang: true });
    expect((await here.search("anything")).text).toBe(
      "The search failed. Claude: The operation timed out; Exa: The operation timed out",
    );
  });

  it("stops at once when the call is aborted, and tries no other way", async () => {
    const here = world();
    here.signedIn.set("anthropic", oauth("claude-token"));
    here.answers.set(ANTHROPIC, { status: 200, body: {}, hang: true });
    here.answers.set(EXA, exaAnswer("Title: X\nURL: https://x.example\nok"));
    const stop = new AbortController();
    const searching = here.search("anything", stop.signal);
    await new Promise((resolve) => setTimeout(resolve, 20));
    stop.abort(new Error("stopped"));
    await expect(searching).rejects.toThrow("stopped");
    expect(here.sent.map((sent) => new URL(sent.url).host)).toEqual([
      "api.anthropic.com",
    ]);
  });

  it("skips a sign-in that cannot be had, such as one that could not be renewed", async () => {
    const here = world({
      signIn: async (providerId) => {
        if (providerId === "anthropic") {
          throw new Error("refresh failed");
        }
        return undefined;
      },
    });
    here.answers.set(EXA, exaAnswer("Title: X\nURL: https://x.example\nok"));
    expect((await here.search("anything")).details).toMatchObject({
      via: "Exa",
    });
  });

  it("says so when there is nothing to search with", async () => {
    const here = world({ keyless: false });
    expect(await here.search("anything")).toMatchObject({
      isError: true,
      text: "There is nothing to search the web with here.",
    });
    expect(here.sent).toEqual([]);
  });
});

describe("the models web search asks for", () => {
  it("are in pi-ai's catalog for their providers", () => {
    expect(CODEX_SEARCH_MODEL).toBe("gpt-6-luna");
    expect(CLAUDE_SEARCH_MODEL).toBe("claude-haiku-5-5");
    expect(OPENROUTER_SEARCH_MODEL).toBe("anthropic/claude-haiku-5.5");
    const ids = (provider: { getModels(): readonly { id: string }[] }) =>
      provider.getModels().map((model) => model.id);
    expect(ids(openaiCodexProvider())).toContain(CODEX_SEARCH_MODEL);
    expect(ids(anthropicProvider())).toContain(CLAUDE_SEARCH_MODEL);
    expect(ids(openrouterProvider())).toContain(OPENROUTER_SEARCH_MODEL);
  });
});
