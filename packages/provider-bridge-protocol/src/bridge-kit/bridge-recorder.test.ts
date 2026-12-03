import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  BRIDGE_RECORDING_PROCESS_SCOPE,
  createBridgeRecorder,
  createRecordingLineSplitter,
  type BridgeRecordingEntry,
} from "./bridge-recorder.js";

function recordingFixture() {
  const dir = mkdtempSync(join(tmpdir(), "bb-bridge-recorder-"));
  const recorder = createBridgeRecorder({ dir });
  onTestFinished(() => {
    recorder.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const readLane = (scope: string, direction: string): BridgeRecordingEntry[] =>
    readFileSync(join(dir, scope, `${direction}.ndjson`), "utf8")
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as BridgeRecordingEntry);
  return { dir, readLane, recorder };
}

describe("bridge recorder", () => {
  it("routes responses to the scope of the request they answer", () => {
    const { dir, readLane, recorder } = recordingFixture();

    recorder.recordRuntimeLine(
      "runtime→bridge",
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {},
      }),
    );
    recorder.recordRuntimeLine(
      "bridge→runtime",
      JSON.stringify({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } }),
    );
    recorder.recordRuntimeLine(
      "runtime→bridge",
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "thread/start",
        params: { threadId: "thr_a" },
      }),
    );
    recorder.recordRuntimeLine(
      "bridge→runtime",
      JSON.stringify({
        jsonrpc: "2.0",
        id: "br-7",
        method: "interaction/request",
        params: { threadId: "thr_a" },
      }),
    );
    recorder.recordRuntimeLine(
      "runtime→bridge",
      JSON.stringify({
        jsonrpc: "2.0",
        id: "br-7",
        result: { decision: "allow" },
      }),
    );
    recorder.recordRuntimeLine(
      "bridge→runtime",
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        result: { providerThreadId: "p" },
      }),
    );
    recorder.recordRuntimeLine(
      "bridge→runtime",
      JSON.stringify({
        jsonrpc: "2.0",
        method: "thread/delta",
        params: { threadId: "thr_a", deltas: [] },
      }),
    );
    recorder.close();

    expect(readdirSync(dir).sort()).toEqual([
      BRIDGE_RECORDING_PROCESS_SCOPE,
      "thr_a",
    ]);
    expect(
      readLane(BRIDGE_RECORDING_PROCESS_SCOPE, "runtime→bridge").map(
        (entry) => JSON.parse(entry.line).method,
      ),
    ).toEqual(["initialize"]);
    expect(
      readLane(BRIDGE_RECORDING_PROCESS_SCOPE, "bridge→runtime").map(
        (entry) => JSON.parse(entry.line).id,
      ),
    ).toEqual([1]);
    expect(
      readLane("thr_a", "runtime→bridge").map(
        (entry) => JSON.parse(entry.line).id,
      ),
    ).toEqual([2, "br-7"]);
    const outbound = readLane("thr_a", "bridge→runtime");
    expect(outbound.map((entry) => JSON.parse(entry.line).id)).toEqual([
      "br-7",
      2,
      undefined,
    ]);
    const all = [
      ...readLane(BRIDGE_RECORDING_PROCESS_SCOPE, "runtime→bridge"),
      ...readLane(BRIDGE_RECORDING_PROCESS_SCOPE, "bridge→runtime"),
      ...readLane("thr_a", "runtime→bridge"),
      ...outbound,
    ]
      .sort((left, right) => left.seq - right.seq)
      .map((entry) => entry.seq);
    expect(all).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("tees a child's stdout and stdin writes as provider lanes", () => {
    const { readLane, recorder } = recordingFixture();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    recorder.recordChildIo({ stdin, stdout }, { threadId: "thr_b" });

    stdin.write('{"jsonrpc":"2.0","id":1,"method":"initialize"}\n');
    stdout.write('{"jsonrpc":"2.0",');
    stdout.write(
      '"id":1,"result":{}}\n{"jsonrpc":"2.0","method":"turn/started"}\n',
    );
    recorder.close();

    expect(
      readLane("thr_b", "bridge→provider").map((entry) => entry.line),
    ).toEqual(['{"jsonrpc":"2.0","id":1,"method":"initialize"}']);
    expect(
      readLane("thr_b", "provider→bridge").map((entry) => entry.line),
    ).toEqual([
      '{"jsonrpc":"2.0","id":1,"result":{}}',
      '{"jsonrpc":"2.0","method":"turn/started"}',
    ]);
  });

  it("records every MCP sign-in frame as a stub with its method, id and outcome", () => {
    const { dir, readLane, recorder } = recordingFixture();
    const codexStdin = new PassThrough();
    const codexStdout = new PassThrough();
    recorder.recordChildIo(
      { stdin: codexStdin, stdout: codexStdout },
      { threadId: "thr_mcp" },
    );
    const claudeStdin = new PassThrough();
    const claudeStdout = new PassThrough();
    recorder.recordChildIo(
      { stdin: claudeStdin, stdout: claudeStdout },
      { threadId: "thr_claude" },
    );
    const authorizationUrl =
      "https://auth.example/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A53682%2Fcallback&state=SECRET-STATE-91c2";
    const denial =
      "http://localhost:53682/callback?error=access_denied&error_description=SECRET-DENIAL-44d1&state=SECRET-STATE-91c2";
    const runtime = (
      direction: "runtime→bridge" | "bridge→runtime",
      message: unknown,
    ) => recorder.recordRuntimeLine(direction, JSON.stringify(message));
    const line = (message: unknown) => `${JSON.stringify(message)}\n`;
    const ordinary = {
      jsonrpc: "2.0",
      method: "thread/delta",
      params: {
        threadId: "thr_mcp",
        text: "See https://example.com/docs?code=keep-this&state=and-this",
      },
    };

    runtime("runtime→bridge", {
      jsonrpc: "2.0",
      id: 3,
      method: "thread/mcpSignIn/start",
      params: { threadId: "thr_mcp", server: "exa", scope: null },
    });
    codexStdin.write(
      line({
        id: 11,
        method: "mcpServer/oauth/login",
        params: { name: "exa", threadId: "codex-1" },
      }),
    );
    codexStdout.write(
      line({ id: 11, result: { authorizationUrl, loginId: "login-1" } }),
    );
    runtime("bridge→runtime", {
      jsonrpc: "2.0",
      id: 3,
      result: { authorizationUrl },
    });
    runtime("runtime→bridge", {
      jsonrpc: "2.0",
      id: 7,
      method: "thread/mcpSignIn/complete",
      params: { threadId: "thr_mcp", server: "exa", callbackUrl: denial },
    });
    codexStdout.write(
      line({
        method: "mcpServer/oauthLogin/completed",
        params: {
          name: "exa",
          loginId: "login-1",
          success: false,
          error: "OAuth provider returned `access_denied`: SECRET-DENIAL-44d1",
        },
      }),
    );
    runtime("bridge→runtime", {
      jsonrpc: "2.0",
      id: 7,
      error: {
        code: -32000,
        message: "exa didn't accept the sign-in: SECRET-DENIAL-44d1",
      },
    });
    claudeStdin.write(
      line({
        type: "control_request",
        request_id: "r1",
        request: { subtype: "mcp_authenticate", serverName: "exa" },
      }),
    );
    claudeStdout.write(
      line({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: "r1",
          response: { authUrl: authorizationUrl, requiresUserAction: true },
        },
      }),
    );
    claudeStdin.write(
      line({
        type: "control_request",
        request_id: "r2",
        request: {
          subtype: "mcp_oauth_callback_url",
          serverName: "exa",
          callbackUrl: denial,
        },
      }),
    );
    claudeStdout.write(
      line({
        type: "control_response",
        response: {
          subtype: "error",
          request_id: "r2",
          error: "OAuth error: access_denied SECRET-DENIAL-44d1",
        },
      }),
    );
    runtime("bridge→runtime", ordinary);
    recorder.close();

    const files = readdirSync(dir, { recursive: true })
      .map(String)
      .filter((path) => path.endsWith(".ndjson"));
    const recorded = files
      .map((path) => readFileSync(join(dir, path), "utf8"))
      .join("\n");
    expect(recorded).not.toContain("SECRET-");
    const lines = (scope: string, direction: string) =>
      readLane(scope, direction).map((entry) => JSON.parse(entry.line));
    const payload = "MCP sign-in payload not recorded";
    expect(lines("thr_mcp", "runtime→bridge")).toEqual([
      { jsonrpc: "2.0", id: 3, method: "thread/mcpSignIn/start", payload },
      { jsonrpc: "2.0", id: 7, method: "thread/mcpSignIn/complete", payload },
    ]);
    expect(lines("thr_mcp", "bridge→runtime")).toEqual([
      {
        jsonrpc: "2.0",
        id: 3,
        answers: "thread/mcpSignIn/start",
        ok: true,
        payload,
      },
      {
        jsonrpc: "2.0",
        id: 7,
        answers: "thread/mcpSignIn/complete",
        ok: false,
        error: { code: -32000 },
        payload,
      },
      ordinary,
    ]);
    expect(lines("thr_mcp", "bridge→provider")).toEqual([
      { id: 11, method: "mcpServer/oauth/login", payload },
    ]);
    expect(lines("thr_mcp", "provider→bridge")).toEqual([
      { id: 11, answers: "mcpServer/oauth/login", ok: true, payload },
      { method: "mcpServer/oauthLogin/completed", payload },
    ]);
    expect(lines("thr_claude", "bridge→provider")).toEqual([
      {
        type: "control_request",
        request_id: "r1",
        request: { subtype: "mcp_authenticate" },
        payload,
      },
      {
        type: "control_request",
        request_id: "r2",
        request: { subtype: "mcp_oauth_callback_url" },
        payload,
      },
    ]);
    expect(lines("thr_claude", "provider→bridge")).toEqual([
      {
        type: "control_response",
        response: { subtype: "success", request_id: "r1" },
        answers: "mcp_authenticate",
        ok: true,
        payload,
      },
      {
        type: "control_response",
        response: { subtype: "error", request_id: "r2" },
        answers: "mcp_oauth_callback_url",
        ok: false,
        payload,
      },
    ]);
    expect(readLane("thr_mcp", "bridge→runtime")[2]?.line).toBe(
      JSON.stringify(ordinary),
    );
  });

  it("keeps ids and error codes intact when a short paste matches the request id", () => {
    const { readLane, recorder } = recordingFixture();

    recorder.recordRuntimeLine(
      "runtime→bridge",
      JSON.stringify({
        jsonrpc: "2.0",
        id: 7,
        method: "thread/mcpSignIn/complete",
        params: { threadId: "thr_mcp", server: "exa", callbackUrl: "7" },
      }),
    );
    recorder.recordRuntimeLine(
      "bridge→runtime",
      JSON.stringify({
        jsonrpc: "2.0",
        id: 7,
        method: "interaction/request",
        params: { threadId: "thr_mcp", step: 7 },
      }),
    );
    recorder.recordRuntimeLine(
      "runtime→bridge",
      JSON.stringify({ jsonrpc: "2.0", id: 7, result: { answer: 7 } }),
    );
    recorder.recordRuntimeLine(
      "bridge→runtime",
      JSON.stringify({
        jsonrpc: "2.0",
        id: 7,
        error: {
          code: -32602,
          message: "That address isn't on this computer.",
        },
      }),
    );
    recorder.close();

    expect(
      readLane("thr_mcp", "runtime→bridge").map((entry) =>
        JSON.parse(entry.line),
      ),
    ).toEqual([
      {
        jsonrpc: "2.0",
        id: 7,
        method: "thread/mcpSignIn/complete",
        payload: "MCP sign-in payload not recorded",
      },
      { jsonrpc: "2.0", id: 7, result: { answer: 7 } },
    ]);
    expect(
      readLane("thr_mcp", "bridge→runtime").map((entry) =>
        JSON.parse(entry.line),
      ),
    ).toEqual([
      {
        jsonrpc: "2.0",
        id: 7,
        method: "interaction/request",
        params: { threadId: "thr_mcp", step: 7 },
      },
      {
        jsonrpc: "2.0",
        id: 7,
        answers: "thread/mcpSignIn/complete",
        ok: false,
        error: { code: -32602 },
        payload: "MCP sign-in payload not recorded",
      },
    ]);
  });

  it("parses each ordinary frame once", () => {
    const { recorder } = recordingFixture();
    const stdout = new PassThrough();
    recorder.recordChildIo({ stdout }, { threadId: "thr_a" });
    const frame = JSON.stringify({
      jsonrpc: "2.0",
      method: "thread/delta",
      params: { threadId: "thr_a", text: "x".repeat(64) },
    });
    const parse = vi.spyOn(JSON, "parse");
    onTestFinished(() => parse.mockRestore());

    for (let index = 0; index < 100; index += 1) {
      recorder.recordRuntimeLine("bridge→runtime", frame);
      stdout.write(`${frame}\n`);
    }

    expect(parse).toHaveBeenCalledTimes(200);
  });

  it("drops an oversized line instead of holding it", () => {
    const lines: string[] = [];
    const splitter = createRecordingLineSplitter((line) => lines.push(line), 8);
    splitter.push("short\n");
    splitter.push("this line is far too long");
    splitter.push(" and keeps going\nafter\n");
    expect(lines).toEqual(["short", "after"]);
  });
});
