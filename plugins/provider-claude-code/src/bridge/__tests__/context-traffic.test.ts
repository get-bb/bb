import { query } from "@anthropic-ai/claude-agent-sdk";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { readIsolatedClaudeContextUsage } from "../context-usage-probe.js";

async function measure(withReport: boolean) {
  const cwd = await mkdtemp(join(tmpdir(), "bb-context-traffic-"));
  const counts = { messages: 0, tokenCounts: 0 };
  const server = createServer((req, res) => {
    req.resume();
    const path = req.url?.split("?")[0];
    if (path === "/v1/messages/count_tokens") {
      counts.tokenCounts++;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ input_tokens: 40 }));
      return;
    }
    if (path !== "/v1/messages") {
      res.writeHead(404).end();
      return;
    }
    counts.messages++;
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (type: string, data = {}) =>
      res.write(
        "event: " +
          type +
          "\ndata: " +
          JSON.stringify({ type, ...data }) +
          "\n\n",
      );
    send("message_start", {
      message: {
        id: "msg_synthetic",
        type: "message",
        role: "assistant",
        model: "claude-sonnet-4-5",
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 40, output_tokens: 1 },
      },
    });
    send("content_block_start", {
      index: 0,
      content_block: { type: "text", text: "" },
    });
    send("content_block_delta", {
      index: 0,
      delta: { type: "text_delta", text: "ok" },
    });
    send("content_block_stop", { index: 0 });
    send("message_delta", {
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: 2 },
    });
    send("message_stop");
    res.end();
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Expected a loopback port");
    const sessionOptions = {
      cwd,
      model: "claude-sonnet-4-5",
      systemPrompt: "Return only ok.",
      allowBypassPermissions: false,
      settings: { disableAllHooks: true },
      env: {
        PATH: process.env.PATH,
        HOME: cwd,
        CLAUDE_CONFIG_DIR: join(cwd, ".claude"),
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        ANTHROPIC_BASE_URL: "http://127.0.0.1:" + address.port,
        ANTHROPIC_API_KEY: "synthetic-test-key",
      },
    };
    const session = query({
      prompt: "Say ok.",
      options: {
        ...sessionOptions,
        strictMcpConfig: true,
        settingSources: [],
        maxTurns: 1,
        tools: [],
      },
    });
    let sessionId: string | undefined;
    try {
      for await (const message of session) {
        if (message.type !== "result") continue;
        expect(message.subtype).toBe("success");
        sessionId = message.session_id;
      }
    } finally {
      session.close();
    }
    if (!sessionId) throw new Error("No completed turn");
    const beforeReport = { ...counts };
    if (withReport) {
      const report = await readIsolatedClaudeContextUsage({
        sessionOptions,
        providerSessionId: sessionId,
        dynamicTools: [],
        signal: AbortSignal.timeout(15_000),
      });
      expect(report).toHaveProperty("totalTokens");
    }
    return { beforeReport, afterReport: counts };
  } finally {
    server.closeAllConnections();
    server.close();
    await rm(cwd, { recursive: true, force: true, maxRetries: 3 });
  }
}

it.runIf(process.env.BB_RUN_CLAUDE_USAGE_EXPERIMENT === "1")(
  "measures count_tokens for the same turn with and without a context report",
  async () => {
    const baseline = await measure(false);
    const reporting = await measure(true);
    console.info(JSON.stringify({ baseline, reporting }));
    expect(baseline.afterReport.messages).toBe(1);
    expect(reporting.afterReport.messages).toBe(1);
  },
  60_000,
);
