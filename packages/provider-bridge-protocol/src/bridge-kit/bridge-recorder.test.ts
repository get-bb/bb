import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it, onTestFinished } from "vitest";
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

  it.each([
    {
      label: "an approved callback",
      callbackUrl:
        "http://localhost:53682/callback?code=SECRET-APPROVED-7f3a&state=SECRET-STATE-91c2",
      secrets: ["SECRET-APPROVED-7f3a", "SECRET-STATE-91c2"],
    },
    {
      label: "a denial callback",
      callbackUrl:
        "http://localhost:53682/callback?error=access_denied&error_description=SECRET-DENIAL-44d1&state=SECRET-STATE-0b9e",
      secrets: ["SECRET-DENIAL-44d1", "SECRET-STATE-0b9e"],
    },
    {
      label: "clipboard junk",
      callbackUrl: "meeting notes SECRET-CLIPBOARD-e2c7 call me back",
      secrets: ["SECRET-CLIPBOARD-e2c7"],
    },
  ])(
    "never records the pasted callback field: $label",
    ({ callbackUrl, secrets }) => {
      const { dir, readLane, recorder } = recordingFixture();
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      recorder.recordChildIo({ stdin, stdout }, { threadId: "thr_mcp" });
      const unrelated =
        "See https://example.com/docs?code=keep-this&state=and-this for setup.";

      recorder.recordRuntimeLine(
        "runtime→bridge",
        JSON.stringify({
          jsonrpc: "2.0",
          id: 7,
          method: "thread/mcpSignIn/complete",
          params: { threadId: "thr_mcp", server: "exa", callbackUrl },
        }),
      );
      stdin.write(
        `${JSON.stringify({
          type: "control_request",
          request_id: "r1",
          request: {
            subtype: "mcp_oauth_callback_url",
            serverName: "exa",
            callbackUrl,
          },
        })}\n`,
      );
      stdout.write(
        `${JSON.stringify({
          type: "control_response",
          response: {
            subtype: "error",
            request_id: "r1",
            error: `Rejected ${callbackUrl}`,
          },
        })}\n`,
      );
      recorder.recordRuntimeLine(
        "bridge→runtime",
        JSON.stringify({
          jsonrpc: "2.0",
          id: 7,
          error: { code: -32000, message: `exa refused ${callbackUrl}` },
        }),
      );
      recorder.recordRuntimeLine(
        "bridge→runtime",
        JSON.stringify({
          jsonrpc: "2.0",
          method: "thread/delta",
          params: { threadId: "thr_mcp", text: unrelated },
        }),
      );
      recorder.close();

      const recorded = readdirSync(dir, { recursive: true })
        .map(String)
        .filter((path) => path.endsWith(".ndjson"))
        .map((path) => readFileSync(join(dir, path), "utf8"))
        .join("\n");
      for (const secret of secrets) {
        expect(recorded).not.toContain(secret);
      }
      expect(readLane("thr_mcp", "runtime→bridge")[0]?.line).toContain(
        '"callbackUrl":"[callback address not recorded]"',
      );
      expect(readLane("thr_mcp", "bridge→provider")[0]?.line).toContain(
        "mcp_oauth_callback_url",
      );
      expect(recorded).toContain(JSON.stringify(unrelated).slice(1, -1));
    },
  );

  it("drops an oversized line instead of holding it", () => {
    const lines: string[] = [];
    const splitter = createRecordingLineSplitter((line) => lines.push(line), 8);
    splitter.push("short\n");
    splitter.push("this line is far too long");
    splitter.push(" and keeps going\nafter\n");
    expect(lines).toEqual(["short", "after"]);
  });
});
