import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import * as domain from "@bb/domain";
import {
  setupCommandOutputTestEnvironment,
  collectLogLines,
  readlineMocks,
  runCommand,
  stubServerApi,
} from "../helpers/command-output-harness.js";
import type { CommandRegistrar } from "../helpers/command-output-harness.js";
import * as fixtures from "../helpers/command-output-fixtures.js";
import { registerThreadCommands } from "../../commands/thread/index.js";

interface RetryRequest {
  param: { id: string };
  json: { turnRequestId: string | null; sendAt: number | null; reason: string };
}

describe("bb thread action command output", () => {
  setupCommandOutputTestEnvironment();

  const register: CommandRegistrar = (program) =>
    registerThreadCommands(program, () => "http://server");

  function stubArchivedThread(threadId: string, archivedAt: number) {
    return vi.fn(async () =>
      fixtures.makeThread({
        id: threadId,
        projectId: "proj-1",
        providerId: "codex",
        status: "idle",
        archivedAt,
      }),
    );
  }

  it("bb thread archive sends the thread id from args", async () => {
    const archivePost = vi.fn(async () => ({
      ok: true,
      archivedThreadIds: ["thread-archive-1"],
    }));
    stubServerApi({
      "v1.threads.:id.archive-all.$post": archivePost,
      "v1.threads.:id.$get": stubArchivedThread("thread-archive-1", 1),
    });

    await runCommand(["thread", "archive", "thread-archive-1"], register);

    expect(archivePost).toHaveBeenCalledWith({
      param: { id: "thread-archive-1" },
    });
    expect(collectLogLines(vi.mocked(console.log))).toContain(
      "Thread thread-archive-1 archived",
    );
  });

  it("bb thread archive reports related threads when cascading", async () => {
    const archivePost = vi.fn(async () => ({
      ok: true,
      archivedThreadIds: ["thread-child-1", "thread-archive-1"],
    }));
    stubServerApi({
      "v1.threads.:id.archive-all.$post": archivePost,
      "v1.threads.:id.$get": stubArchivedThread("thread-archive-1", 1),
    });

    await runCommand(["thread", "archive", "thread-archive-1"], register);

    expect(archivePost).toHaveBeenCalledWith({
      param: { id: "thread-archive-1" },
    });
    expect(collectLogLines(vi.mocked(console.log))).toContain(
      "Thread thread-archive-1 archived (1 related thread also archived)",
    );
  });

  it("bb thread archive says when an already-archived thread was archived", async () => {
    const archivedAt = 1_700_000_000_000;
    stubServerApi({
      "v1.threads.:id.archive-all.$post": vi.fn(async () => ({
        ok: true,
        archivedThreadIds: [],
      })),
      "v1.threads.:id.$get": stubArchivedThread("thread-old-1", archivedAt),
    });

    await runCommand(["thread", "archive", "thread-old-1"], register);

    expect(collectLogLines(vi.mocked(console.log))).toEqual([
      `Thread thread-old-1 was already archived at ${new Date(archivedAt).toLocaleString()}`,
    ]);
  });

  it("bb thread archive --json reports already-archived threads", async () => {
    const archivedAt = 1_700_000_000_000;
    stubServerApi({
      "v1.threads.:id.archive-all.$post": vi.fn(async () => ({
        ok: true,
        archivedThreadIds: ["thread-child-1"],
      })),
      "v1.threads.:id.$get": stubArchivedThread("thread-old-1", archivedAt),
    });

    await runCommand(["thread", "archive", "thread-old-1", "--json"], register);

    expect(
      JSON.parse(collectLogLines(vi.mocked(console.log)).join("\n")),
    ).toEqual({
      ok: true,
      threadId: "thread-old-1",
      alreadyArchived: true,
      archivedAt,
      archivedThreadIds: ["thread-child-1"],
    });
  });

  it("bb thread archive --self resolves from BB_THREAD_ID", async () => {
    vi.stubEnv("BB_THREAD_ID", "thread-archive-2");
    const archivePost = vi.fn(async () => ({
      ok: true,
      archivedThreadIds: ["thread-archive-2"],
    }));
    stubServerApi({
      "v1.threads.:id.archive-all.$post": archivePost,
      "v1.threads.:id.$get": stubArchivedThread("thread-archive-2", 1),
    });

    await runCommand(["thread", "archive", "--self"], register);

    expect(archivePost).toHaveBeenCalledWith({
      param: { id: "thread-archive-2" },
    });
  });

  it("bb thread archive prefixes failures with thread context", async () => {
    const archivePost = vi.fn(async () => {
      throw new Error("HTTP 404: missing");
    });
    stubServerApi({ "v1.threads.:id.archive-all.$post": archivePost });

    await expect(
      runCommand(["thread", "archive", "thread-archive-1"], register),
    ).rejects.toThrow("process.exit:1");

    expect(collectLogLines(vi.mocked(console.error))).toContain(
      "Error: Failed to archive thread thread-archive-1: HTTP 404: missing",
    );
    expect(archivePost).toHaveBeenCalledWith({
      param: { id: "thread-archive-1" },
    });
  });

  it("bb thread unarchive --self resolves from BB_THREAD_ID", async () => {
    vi.stubEnv("BB_THREAD_ID", "thread-unarchive-1");
    const unarchivePost = vi.fn(async () => ({ ok: true }));
    stubServerApi({ "v1.threads.:id.unarchive.$post": unarchivePost });

    await runCommand(["thread", "unarchive", "--self"], register);

    expect(unarchivePost).toHaveBeenCalledWith({
      param: { id: "thread-unarchive-1" },
    });
    expect(collectLogLines(vi.mocked(console.log))).toContain(
      "Thread thread-unarchive-1 unarchived",
    );
  });

  it("bb thread edit-message targets the latest editable message by default", async () => {
    const submitEdit = vi.fn(async () => ({
      ok: true,
      operationId: "edit-op-server",
      requestSequence: 43,
    }));
    stubServerApi({
      "v1.threads.:id.edit-message.$post": submitEdit,
    });

    await runCommand(
      ["thread", "edit-message", "thread-edit-1", "--message", "Replacement"],
      register,
    );

    expect(submitEdit).toHaveBeenCalledWith({
      param: { id: "thread-edit-1" },
      json: {
        operationId: expect.any(String),
        input: [{ type: "text", text: "Replacement", mentions: [] }],
      },
    });
    expect(collectLogLines(vi.mocked(console.log))).toContain(
      "Thread thread-edit-1 message replaced; workspace changes were kept",
    );
  });

  it("bb thread edit-message preserves an agent caller when targeting another thread", async () => {
    vi.stubEnv("BB_THREAD_ID", "thread-agent-caller");
    const submitEdit = vi.fn(async () => ({
      ok: true,
      operationId: "edit-op-server",
      requestSequence: 43,
    }));
    stubServerApi({
      "v1.threads.:id.edit-message.$post": submitEdit,
    });

    await runCommand(
      [
        "thread",
        "edit-message",
        "thread-edit-target",
        "--message",
        "Replacement",
        "--expected-request-sequence",
        "41",
      ],
      register,
    );

    expect(submitEdit).toHaveBeenCalledWith({
      param: { id: "thread-edit-target" },
      json: expect.objectContaining({
        senderThreadId: "thread-agent-caller",
      }),
    });
  });

  it("bb thread edit-message accepts an explicit stale-edit guard", async () => {
    vi.stubEnv("BB_THREAD_ID", "thread-edit-self");
    const submitEdit = vi.fn(async () => ({
      ok: true,
      operationId: "edit-op-server",
      requestSequence: 43,
    }));
    stubServerApi({
      "v1.threads.:id.edit-message.$post": submitEdit,
    });

    await runCommand(
      [
        "thread",
        "edit-message",
        "--self",
        "--message",
        "Replacement",
        "--expected-request-sequence",
        "41",
        "--json",
      ],
      register,
    );

    expect(submitEdit).toHaveBeenCalledWith({
      param: { id: "thread-edit-self" },
      json: expect.objectContaining({ expectedRequestSequence: 41 }),
    });
    expect(
      JSON.parse(collectLogLines(vi.mocked(console.log)).join("\n")),
    ).toMatchObject({
      threadId: "thread-edit-self",
      ok: true,
      requestSequence: 43,
    });
  });

  it("bb thread edit-message rejects a partially numeric request sequence", async () => {
    const submitEdit = vi.fn();
    stubServerApi({ "v1.threads.:id.edit-message.$post": submitEdit });

    await expect(
      runCommand(
        [
          "thread",
          "edit-message",
          "thread-edit-1",
          "--message",
          "Replacement",
          "--expected-request-sequence",
          "41abc",
        ],
        register,
      ),
    ).rejects.toThrow("process.exit:1");

    expect(submitEdit).not.toHaveBeenCalled();
    expect(collectLogLines(vi.mocked(console.error))).toContain(
      "Error: --expected-request-sequence must be a non-negative integer.",
    );
  });

  it("bb thread pin sends the thread id from args", async () => {
    const pinnedThread = fixtures.makeThread({
      id: "thread-pin-1",
      projectId: "proj-1",
      providerId: "codex",
      pinnedAt: 1,
    });
    const pinPost = vi.fn(async () => pinnedThread);
    stubServerApi({ "v1.threads.:id.pin.$post": pinPost });

    await runCommand(["thread", "pin", "thread-pin-1"], register);

    expect(pinPost).toHaveBeenCalledWith({
      param: { id: "thread-pin-1" },
    });
    expect(collectLogLines(vi.mocked(console.log))).toContain(
      "Thread thread-pin-1 pinned",
    );
  });

  it("bb thread unpin --self resolves from BB_THREAD_ID", async () => {
    vi.stubEnv("BB_THREAD_ID", "thread-unpin-1");
    const unpinnedThread = fixtures.makeThread({
      id: "thread-unpin-1",
      projectId: "proj-1",
      providerId: "codex",
      pinnedAt: null,
    });
    const unpinPost = vi.fn(async () => unpinnedThread);
    stubServerApi({ "v1.threads.:id.unpin.$post": unpinPost });

    await runCommand(["thread", "unpin", "--self"], register);

    expect(unpinPost).toHaveBeenCalledWith({
      param: { id: "thread-unpin-1" },
    });
    expect(collectLogLines(vi.mocked(console.log))).toContain(
      "Thread thread-unpin-1 unpinned",
    );
  });

  it("bb thread delete prompts before deleting", async () => {
    const thread: domain.Thread = fixtures.makeThread({
      id: "thread-delete-1",
      projectId: "proj-1",
      providerId: "codex",
      status: "idle",
      title: "Delete me",
      createdAt: 1,
      updatedAt: 1,
    });
    const get = vi.fn(async () => thread);
    const deleteFn = vi.fn(async () => ({ ok: true }));
    stubServerApi({
      "v1.threads.:id.$get": get,
      "v1.threads.:id.$delete": deleteFn,
    });
    readlineMocks.question.mockResolvedValue("yes");

    await runCommand(["thread", "delete", "thread-delete-1"], register);

    expect(get).toHaveBeenCalledWith({
      param: { id: "thread-delete-1" },
    });
    expect(deleteFn).toHaveBeenCalledWith({
      param: { id: "thread-delete-1" },
      json: { childThreadsConfirmed: false },
    });
    expect(readlineMocks.question).toHaveBeenCalled();
    expect(collectLogLines(vi.mocked(console.log))).toContain(
      "Thread thread-delete-1 deleted",
    );
  });

  it("bb thread delete cancels when confirmation is declined", async () => {
    const thread: domain.Thread = fixtures.makeThread({
      id: "thread-delete-2",
      projectId: "proj-1",
      providerId: "codex",
      status: "idle",
      createdAt: 1,
      updatedAt: 1,
    });
    const get = vi.fn(async () => thread);
    const deleteFn = vi.fn(async () => ({ ok: true }));
    stubServerApi({
      "v1.threads.:id.$get": get,
      "v1.threads.:id.$delete": deleteFn,
    });
    readlineMocks.question.mockResolvedValue("no");

    await runCommand(["thread", "delete", "thread-delete-2"], register);

    expect(deleteFn).not.toHaveBeenCalled();
    expect(collectLogLines(vi.mocked(console.log))).toContain(
      "Thread thread-delete-2 deletion cancelled",
    );
  });

  it("bb thread delete --yes skips confirmation (requires explicit id)", async () => {
    const thread: domain.Thread = fixtures.makeThread({
      id: "thread-delete-3",
      projectId: "proj-1",
      providerId: "codex",
      status: "idle",
      createdAt: 1,
      updatedAt: 1,
    });
    const get = vi.fn(async () => thread);
    const deleteFn = vi.fn(async () => ({ ok: true }));
    stubServerApi({
      "v1.threads.:id.$get": get,
      "v1.threads.:id.$delete": deleteFn,
    });

    await runCommand(
      ["thread", "delete", "thread-delete-3", "--yes"],
      register,
    );

    expect(readlineMocks.question).not.toHaveBeenCalled();
    expect(deleteFn).toHaveBeenCalledWith({
      param: { id: "thread-delete-3" },
      json: { childThreadsConfirmed: false },
    });
  });

  it("bb thread delete forwards explicit child-thread confirmation", async () => {
    const thread: domain.Thread = fixtures.makeThread({
      id: "thread-delete-children",
      projectId: "proj-1",
      providerId: "codex",
      status: "idle",
      createdAt: 1,
      updatedAt: 1,
    });
    const get = vi.fn(async () => thread);
    const deleteFn = vi.fn(async () => ({ ok: true }));
    stubServerApi({
      "v1.threads.:id.$get": get,
      "v1.threads.:id.$delete": deleteFn,
    });

    await runCommand(
      [
        "thread",
        "delete",
        "thread-delete-children",
        "--yes",
        "--confirm-child-threads",
      ],
      register,
    );

    expect(deleteFn).toHaveBeenCalledWith({
      param: { id: "thread-delete-children" },
      json: { childThreadsConfirmed: true },
    });
  });

  it.each([
    ["stop", "stop", "stopped"],
    ["compact", "compact", "context compaction requested"],
    ["clear", "context.clear", "context cleared"],
    ["cancel-plan", "plan.cancel", "exited Plan mode"],
    ["clear-goal", "goal.clear", "cleared its Goal"],
  ])(
    "bb thread %s posts its action without reading the thread first",
    async (command, route, output) => {
      const post = vi.fn(async () => ({
        ok: true,
        progress: route === "compact" ? "in-progress" : "complete",
        status: "idle",
      }));
      stubServerApi({ [`v1.threads.:id.${route}.$post`]: post });

      await runCommand(["thread", command, "thread-action"], register);

      expect(post).toHaveBeenCalledTimes(1);
      expect(post).toHaveBeenCalledWith({ param: { id: "thread-action" } });
      expect(collectLogLines(vi.mocked(console.log))).toContain(
        `Thread thread-action ${output}`,
      );
    },
  );

  it("bb thread stop reports a stop that is still in progress and exits 0", async () => {
    stubServerApi({
      "v1.threads.:id.stop.$post": vi.fn(async () => ({
        ok: true,
        progress: "in-progress",
        status: "stopping",
      })),
    });

    await runCommand(["thread", "stop", "thread-action"], register);

    expect(collectLogLines(vi.mocked(console.log))).toEqual([
      "Thread thread-action is still stopping; check it with bb thread show thread-action",
    ]);
  });

  it("bb thread stop fails when the server says the stop did not finish", async () => {
    stubServerApi({
      "v1.threads.:id.stop.$post": vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              code: "thread_stop_unfinished",
              error:
                "Thread thread-action is still active; the stop did not finish",
            }),
            { status: 409, headers: { "content-type": "application/json" } },
          ),
      ),
    });

    await expect(
      runCommand(["thread", "stop", "thread-action", "--json"], register),
    ).rejects.toThrow("process.exit:1");

    expect(
      JSON.parse(String(vi.mocked(console.log).mock.calls[0]?.[0])),
    ).toMatchObject({ ok: false, error: { code: "thread_stop_unfinished" } });
  });

  it("bb thread retry defaults the turn and the reason at the boundary", async () => {
    const retryPost = vi.fn(async () => ({
      ok: true,
      delivery: "sent",
      turnRequestId: "creq_2222222222",
      attempt: 2,
    }));
    stubServerApi({ "v1.threads.:id.retry.$post": retryPost });

    await runCommand(["thread", "retry", "thread-retry-1"], register);

    expect(retryPost).toHaveBeenCalledWith({
      param: { id: "thread-retry-1" },
      json: { turnRequestId: null, sendAt: null, reason: "Retry" },
    });
    expect(collectLogLines(vi.mocked(console.log))).toContain(
      "Thread thread-retry-1 retrying turn creq_2222222222 (attempt 2)",
    );
  });

  it("bb thread retry names the turn, the instant and the reason when asked", async () => {
    const retryPost = vi.fn(async (_request: RetryRequest) => ({
      ok: true,
      delivery: "queued",
      turnRequestId: "creq_3333333333",
      attempt: 3,
      queuedMessageId: "queued_1",
      waitingOn: { kind: "time" },
      sendAt: 1,
    }));
    stubServerApi({ "v1.threads.:id.retry.$post": retryPost });

    await runCommand(
      [
        "thread",
        "retry",
        "thread-retry-2",
        "--turn",
        "creq_3333333333",
        "--send-at",
        "10m",
        "--reason",
        "Rate limited",
      ],
      register,
    );

    const call = retryPost.mock.calls[0]?.[0];
    expect(call?.param).toEqual({ id: "thread-retry-2" });
    expect(call?.json.turnRequestId).toBe("creq_3333333333");
    expect(call?.json.reason).toBe("Rate limited");
    expect(call?.json.sendAt).toBeGreaterThan(Date.now());
    expect(collectLogLines(vi.mocked(console.log)).join("\n")).toContain(
      "retry of turn creq_3333333333 (attempt 3) queued",
    );
  });

  it("bb thread mcp-sign-in prints next steps a terminal can run, quoting the server name", async () => {
    const startPost = vi.fn(async () => ({
      authorizationUrl: "https://auth.example/authorize?state=s1",
    }));
    stubServerApi({ "v1.threads.:id.mcp-sign-in.start.$post": startPost });

    await runCommand(
      ["thread", "mcp-sign-in", "thread-mcp-1", "--server", "work tools"],
      register,
    );

    expect(startPost).toHaveBeenCalledWith({
      param: { id: "thread-mcp-1" },
      json: { server: "work tools", scope: null },
    });
    const output = collectLogLines(vi.mocked(console.log)).join("\n");
    const command = "bb thread mcp-sign-in thread-mcp-1 --server 'work tools'";
    expect(output).toContain(`  ${command} --status`);
    expect(
      output
        .split("\n")
        .some((line) => line.endsWith(` | ${command} --callback-url-file -`)),
    ).toBe(true);
    expect(output).toContain(
      `  ${command} --callback-url-file callback-url.txt`,
    );
  });

  it("bb thread mcp-sign-in finishes with an address saved to a file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bb-mcp-sign-in-cli-"));
    const file = join(dir, "callback-url.txt");
    await writeFile(file, "http://localhost:5/callback?code=c&state=s\n");
    const completePost = vi.fn(async () => ({ signedIn: true }));
    stubServerApi({
      "v1.threads.:id.mcp-sign-in.complete.$post": completePost,
    });

    try {
      await runCommand(
        [
          "thread",
          "mcp-sign-in",
          "thread-mcp-1",
          "--server",
          "work tools",
          "--scope",
          "env-a",
          "--callback-url-file",
          file,
        ],
        register,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }

    expect(completePost).toHaveBeenCalledWith({
      param: { id: "thread-mcp-1" },
      json: {
        server: "work tools",
        scope: "env-a",
        callbackUrl: "http://localhost:5/callback?code=c&state=s",
      },
    });
  });
});
