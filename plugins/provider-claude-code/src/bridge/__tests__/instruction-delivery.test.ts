import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BRIDGE_REQUEST_METHODS,
  THREAD_DELTA_NOTIFICATION_METHOD,
} from "@get-bb/plugin-sdk/provider-bridge";
import {
  experimental_createBridgeJsonRpcTestHarness as createBridgeJsonRpcTestHarness,
  type BridgeJsonRpcOutputMessage,
} from "@get-bb/plugin-sdk/provider-bridge/testing";
import { handleLine } from "../bridge.js";

function countOccurrences(text: string, needle: string): number {
  let count = 0;
  let index = 0;
  while ((index = text.indexOf(needle, index)) !== -1) {
    count += 1;
    index += needle.length;
  }
  return count;
}

function isTurnCompleted(
  message: BridgeJsonRpcOutputMessage,
  threadId: string,
): boolean {
  if (message.method !== THREAD_DELTA_NOTIFICATION_METHOD) {
    return false;
  }
  const params = message.params as
    | { threadId?: string; deltas?: { kind?: string }[] }
    | undefined;
  return (
    params?.threadId === threadId &&
    Array.isArray(params.deltas) &&
    params.deltas.some((delta) => delta.kind === "turn.boundary")
  );
}

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

describe("Claude Code <dataDir>/AGENTS.md instruction delivery", () => {
  for (const layout of ["nested", "outside"] as const) {
    it(`delivers <dataDir>/AGENTS.md once to main session and native subagent (${layout} worktree)`, async () => {
      const root = realpathSync(
        mkdtempSync(join(tmpdir(), `bb-claude-inst-${layout}-`)),
      );
      const home = join(root, "home");
      const dataDir = join(home, ".bb");
      const claudeConfigDir = join(home, ".claude");
      const source = join(home, "source");
      mkdirSync(dataDir, { recursive: true });
      mkdirSync(claudeConfigDir, { recursive: true });
      mkdirSync(source, { recursive: true });

      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: source, stdio: "pipe" });
      git("init", "-q");
      git(
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "--allow-empty",
        "-qm",
        "init",
      );

      const cwd =
        layout === "nested"
          ? join(
              dataDir,
              "plugins",
              "environment-git-worktree",
              "host-data",
              "worktrees",
              "thr_inst_1",
              "repo",
            )
          : join(home, "outside-worktree", "repo");
      mkdirSync(join(cwd, ".."), { recursive: true });
      git("worktree", "add", "--detach", cwd, "HEAD");

      const marker = `BB_DATADIR_RULE_MARKER_${layout}`;
      writeFileSync(join(dataDir, "AGENTS.md"), `# Global Rules\n${marker}\n`);
      const userInstructions = `The following user instructions come from <dataDir>/AGENTS.md:\n\n# Global Rules\n${marker}`;

      let seq = 0;
      let parentToolCalled = false;
      const counts: { main?: number; child?: number } = {};

      const server = createServer((req, res) => {
        void (async () => {
          const chunks: Buffer[] = [];
          for await (const chunk of req) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          }
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
            model: string;
            stream?: boolean;
            system?: unknown;
            messages?: unknown;
          };
          const sysText = JSON.stringify(body.system ?? "");
          const msgText = JSON.stringify(body.messages ?? "");

          const isChild =
            !msgText.includes("parent-ping") && msgText.includes("child-ping");
          const isParentInitial =
            !isChild && !parentToolCalled && msgText.includes("parent-ping");

          if (isParentInitial) {
            counts.main =
              countOccurrences(sysText, marker) +
              countOccurrences(msgText, marker);
            parentToolCalled = true;
          } else if (isChild && counts.child === undefined) {
            counts.child =
              countOccurrences(sysText, marker) +
              countOccurrences(msgText, marker);
          }

          const input = {
            description: "Subagent instruction check",
            subagent_type: "general-purpose",
            prompt: "child-ping",
          };
          const block = isParentInitial
            ? {
                type: "tool_use",
                id: "toolu_inst_probe",
                name: "Agent",
                input,
              }
            : { type: "text", text: "ok" };
          const stopReason = isParentInitial ? "tool_use" : "end_turn";
          const usage = { input_tokens: 10, output_tokens: 5 };
          const message = {
            id: `msg_inst_${++seq}`,
            type: "message",
            role: "assistant",
            model: body.model,
            usage,
            stop_reason: stopReason,
            stop_sequence: null,
            content: [block],
          };

          if (!body.stream) {
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify(message));
            return;
          }

          res.setHeader("Content-Type", "text/event-stream");
          const send = (type: string, data: Record<string, unknown> = {}) =>
            res.write(
              `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`,
            );
          send("message_start", {
            message: { ...message, content: [], stop_reason: null },
          });
          send("content_block_start", {
            index: 0,
            content_block: isParentInitial
              ? { ...block, input: {} }
              : { type: "text", text: "" },
          });
          send("content_block_delta", {
            index: 0,
            delta: isParentInitial
              ? {
                  type: "input_json_delta",
                  partial_json: JSON.stringify(input),
                }
              : { type: "text_delta", text: "ok" },
          });
          send("content_block_stop", { index: 0 });
          send("message_delta", {
            delta: { stop_reason: stopReason, stop_sequence: null },
            usage,
          });
          send("message_stop");
          res.end();
        })();
      });

      await new Promise<void>((resolveListen, rejectListen) => {
        server
          .once("error", rejectListen)
          .listen(0, "127.0.0.1", resolveListen);
      });
      const address = server.address();
      if (!address || typeof address === "string") {
        throw new Error("Expected TCP server address");
      }

      const harness = createBridgeJsonRpcTestHarness(handleLine);
      const threadId = `thr_inst_${layout}`;

      cleanups.push(async () => {
        const startedResult = harness.messages.find(
          (m) => m.id === 1 && m.result !== undefined,
        );
        const providerThreadId = (
          startedResult?.result as { providerThreadId?: string } | undefined
        )?.providerThreadId;
        if (providerThreadId) {
          harness.sendRequest(3, BRIDGE_REQUEST_METHODS.threadStop, {
            threadId,
            providerThreadId,
            intent: "release",
            activeTurnId: null,
          });
          await vi
            .waitFor(
              () => expect(harness.messages.some((m) => m.id === 3)).toBe(true),
              { timeout: 5_000 },
            )
            .catch(() => {});
        }
        harness.restore();
        server.close();
        server.closeAllConnections();
        await rm(root, { recursive: true, force: true, maxRetries: 3 });
      });

      const envVars: Record<string, string> = {
        HOME: home,
        PATH:
          process.platform === "win32"
            ? (process.env.PATH ?? "")
            : "/usr/bin:/bin",
        BB_DATA_DIR: dataDir,
        CLAUDE_CONFIG_DIR: claudeConfigDir,
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${address.port}`,
        ANTHROPIC_API_KEY: "local-test-only",
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        DISABLE_AUTOUPDATER: "1",
      };

      harness.sendRequest(1, BRIDGE_REQUEST_METHODS.threadStart, {
        threadId,
        cwd,
        instructionMode: "append",
        options: {
          model: "claude-sonnet-4-6",
          permissionMode: "full",
          permissionScope: "full",
          approvalReviewer: null,
          permissionEscalation: null,
          instructions: userInstructions,
          userInstructions,
          envVars,
          providerOptions: {
            sandboxEnabled: false,
          },
        },
      });

      await vi.waitFor(
        () => expect(harness.messages.some((m) => m.id === 1)).toBe(true),
        { timeout: 20_000 },
      );
      const startResponse = harness.messages.find((m) => m.id === 1);
      expect(startResponse?.error).toBeUndefined();
      const providerThreadId = (
        startResponse?.result as { providerThreadId: string }
      ).providerThreadId;

      harness.sendRequest(2, BRIDGE_REQUEST_METHODS.turnStart, {
        threadId,
        providerThreadId,
        clientRequestId: "creq_23456789ab",
        input: [{ type: "text", text: "parent-ping" }],
        options: {
          model: "claude-sonnet-4-6",
          permissionMode: "full",
          permissionScope: "full",
          approvalReviewer: null,
          permissionEscalation: null,
          envVars,
          providerOptions: {
            sandboxEnabled: false,
          },
        },
      });

      await vi.waitFor(
        () =>
          expect(
            harness.messages.some((m) => isTurnCompleted(m, threadId)),
          ).toBe(true),
        { timeout: 25_000 },
      );

      expect(counts).toEqual({ main: 1, child: 1 });
    }, 45_000);
  }
});
