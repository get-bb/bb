import { describe, expect, it, vi } from "vitest";
import * as domain from "@bb/domain";
import type { ThreadGitDiffResponse } from "bb-plugin-bb--git/contract";
import type {
  EnvironmentPullRequest,
  PullRequest,
} from "bb-plugin-bb--github-pr-status/contract";
import {
  setupCommandOutputTestEnvironment,
  collectLogLines,
  createClientMock,
  runCommand,
  stubServerApi,
  type CommandRegistrar,
} from "../helpers/command-output-harness.js";
import * as fixtures from "../helpers/command-output-fixtures.js";
import { registerThreadCommands } from "../../commands/thread/index.js";

describe("bb thread show command output", () => {
  setupCommandOutputTestEnvironment();

  const register: CommandRegistrar = (program) =>
    registerThreadCommands(program, () => "http://server");

  function stubPullRequestRpc(
    environmentId: string,
    row: EnvironmentPullRequest,
  ): { urls: string[]; bodies: unknown[] } {
    const urls: string[] = [];
    const bodies: unknown[] = [];
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      urls.push(String(input));
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(
        JSON.stringify({ ok: true, result: { [environmentId]: row } }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    return { urls, bodies };
  }

  function stubGitRpc(result: unknown): { urls: string[]; bodies: unknown[] } {
    const urls: string[] = [];
    const bodies: unknown[] = [];
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      const body: unknown = JSON.parse(String(init?.body));
      if (url.includes("/plugins/bb--git/")) {
        urls.push(url);
        bodies.push(body);
        return new Response(JSON.stringify({ ok: true, result }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({ ok: true, result: { "": { outcome: "absent" } } }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    return { urls, bodies };
  }

  function makePullRequest(overrides: Partial<PullRequest> = {}): PullRequest {
    return {
      number: 42,
      title: "Review thread show",
      state: "open",
      url: "https://github.com/example/bb/pull/42",
      baseRefName: "main",
      headRefName: "bb/thread-show-pr",
      updatedAt: "2026-06-24T12:00:00.000Z",
      autoMerge: false,
      inMergeQueue: false,
      checks: {
        state: "passing",
        totalCount: 3,
        passedCount: 3,
        failedCount: 0,
        pendingCount: 0,
      },
      review: {
        state: "review_required",
        reviewRequestCount: 1,
      },
      mergeability: {
        state: "mergeable",
        mergeStateStatus: "CLEAN",
        mergeable: "MERGEABLE",
      },
      attention: "ready_to_merge",
      ...overrides,
    };
  }

  it("bb thread show prints the provider, and the model and reasoning level the next turn uses", async () => {
    const thread = fixtures.makeThreadResponse({
      id: "thread-execution-1",
      projectId: "proj-1",
      providerId: "claude-code",
      status: "idle",
    });
    const executionOptions: domain.ResolvedThreadExecutionOptions = {
      model: "claude-haiku-5-5",
      reasoningLevel: "low",
      serviceTier: "default",
      permissionMode: "auto",
      source: "client/turn/requested",
    };
    const executionOptionsGet =
      fixtures.makeDefaultExecutionOptionsGetMock(executionOptions);
    stubServerApi({
      "v1.threads.:id.$get": vi.fn(async () => thread),
      "v1.threads.:id.head-state.$get": fixtures.makeEmptyHeadStateGetMock(),
      "v1.threads.:id.default-execution-options.$get": executionOptionsGet,
    });

    await runCommand(["thread", "show", "thread-execution-1"], register);

    expect(executionOptionsGet).toHaveBeenCalledWith({
      param: { id: "thread-execution-1" },
    });
    const lines = collectLogLines(vi.mocked(console.log));
    expect(lines).toEqual(
      expect.arrayContaining([
        "  Provider: claude-code",
        "  Model: claude-haiku-5-5",
        "  Reasoning level: low",
      ]),
    );

    vi.mocked(console.log).mockClear();
    await runCommand(
      ["thread", "show", "thread-execution-1", "--json"],
      register,
    );

    expect(
      JSON.parse(String(vi.mocked(console.log).mock.calls[0]?.[0])),
    ).toMatchObject({ thread, executionOptions });
  });

  it("bb thread show reports a failed turn and whether a retry is queued", async () => {
    const thread = fixtures.makeThreadResponse({
      id: "thread-failed-turn",
      projectId: "proj-1",
      providerId: "claude-code",
      status: "error",
      failedTurn: {
        turnRequestId: "creq_failed",
        inputAccepted: false,
        retryQueued: false,
      },
    });
    const get = vi.fn(async () => thread);
    stubServerApi({
      "v1.threads.:id.$get": get,
      "v1.threads.:id.head-state.$get": fixtures.makeEmptyHeadStateGetMock(),
      "v1.threads.:id.default-execution-options.$get":
        fixtures.makeDefaultExecutionOptionsGetMock(),
    });

    await runCommand(["thread", "show", "thread-failed-turn"], register);
    expect(collectLogLines(vi.mocked(console.log))).toContain(
      "  Failed turn: creq_failed (the agent never received it; retry with bb thread retry thread-failed-turn)",
    );

    vi.mocked(console.log).mockClear();
    get.mockResolvedValue({
      ...thread,
      failedTurn: {
        turnRequestId: "creq_failed",
        inputAccepted: true,
        retryQueued: true,
      },
    });
    await runCommand(["thread", "show", "thread-failed-turn"], register);
    expect(collectLogLines(vi.mocked(console.log))).toContain(
      "  Failed turn: creq_failed (the agent received it; a retry is queued)",
    );
  });

  it("bb thread show names the pending interaction a thread waits on and how to answer it", async () => {
    const thread = fixtures.makeThreadResponse({
      id: "thread-question",
      projectId: "proj-1",
      providerId: "claude-code",
      status: "active",
      experimental_pendingInteraction: { id: "pint_q", kind: "user_question" },
    });
    stubServerApi({
      "v1.threads.:id.$get": async () => thread,
      "v1.threads.:id.head-state.$get": fixtures.makeEmptyHeadStateGetMock(),
      "v1.threads.:id.default-execution-options.$get":
        fixtures.makeDefaultExecutionOptionsGetMock(),
    });

    await runCommand(["thread", "show", "thread-question"], register);

    const lines = collectLogLines(vi.mocked(console.log));
    expect(lines).toContain("  Waiting on: user question pint_q");
    expect(lines).toContain(
      "    Read it with `bb thread interactions show pint_q thread-question`, then answer it with `bb thread interactions answer pint_q thread-question --choice <questionId>=<option value>` (or `--text <questionId>=<text>`), or ask the user.",
    );
  });

  it("bb thread show --self resolves from BB_THREAD_ID", async () => {
    vi.stubEnv("BB_THREAD_ID", "thread-show-self");
    const thread = fixtures.makeThreadResponse({
      id: "thread-show-self",
      projectId: "proj-1",
      providerId: "codex",
      status: "idle",
      createdAt: 1,
      updatedAt: 2,
    });
    const get = vi.fn(async () => thread);
    const headStateGet = fixtures.makeEmptyHeadStateGetMock();
    stubServerApi({
      "v1.threads.:id.$get": get,
      "v1.threads.:id.head-state.$get": headStateGet,
      "v1.threads.:id.default-execution-options.$get":
        fixtures.makeDefaultExecutionOptionsGetMock(),
    });

    await runCommand(["thread", "show", "--self"], register);

    expect(get).toHaveBeenCalledWith({
      param: { id: "thread-show-self" },
    });
    expect(collectLogLines(vi.mocked(console.error))).toEqual([]);
  });

  it("bb thread show --work-status prints non-git environment message", async () => {
    const thread = fixtures.makeThreadResponse({
      id: "thread-show-work-status",
      projectId: "proj-1",
      providerId: "codex",
      environmentId: "env-work-status",
      status: "idle",
      createdAt: 1,
      updatedAt: 2,
    });
    const environment = fixtures.makeEnvironment({
      id: "env-work-status",
      projectId: "proj-1",
      hostId: "host-1",
      isGitRepo: false,
      createdAt: 1,
      updatedAt: 2,
    });
    const get = vi.fn(async () => thread);
    const environmentGet = vi.fn(async () => environment);
    const rpc = stubGitRpc({
      outcome: "not_applicable",
      reason: "non_git_environment",
      message: "Workspace is not a Git repository.",
    });
    const headStateGet = fixtures.makeEmptyHeadStateGetMock();
    stubServerApi({
      "v1.environments.:id.$get": environmentGet,
      "v1.threads.:id.$get": get,
      "v1.threads.:id.head-state.$get": headStateGet,
      "v1.threads.:id.default-execution-options.$get":
        fixtures.makeDefaultExecutionOptionsGetMock(),
    });

    await runCommand(
      ["thread", "show", "thread-show-work-status", "--work-status"],
      register,
    );

    expect(rpc.urls).toEqual([
      "http://server/api/v1/plugins/bb--git/rpc/workspaceStatus",
    ]);
    expect(rpc.bodies).toEqual([
      { environmentId: "env-work-status", mergeBaseBranch: "main" },
    ]);
    expect(collectLogLines(vi.mocked(console.log))).toContain(
      "Work status: Workspace is not a Git repository.",
    );
    expect(collectLogLines(vi.mocked(console.error))).toEqual([
      "bb thread show --work-status is deprecated and will be removed. Use:\n  bb git status env-work-status --merge-base-branch main",
    ]);
  });

  it("bb thread show rejects combining a thread id with --self", async () => {
    vi.stubEnv("BB_THREAD_ID", "thread-show-self");

    await expect(
      runCommand(["thread", "show", "thread-explicit", "--self"], register),
    ).rejects.toThrow("process.exit:1");

    expect(collectLogLines(vi.mocked(console.error))).toContain(
      "Error: Cannot combine a thread ID argument with --self.",
    );
    expect(createClientMock).not.toHaveBeenCalled();
  });

  it("bb thread show --git-diff uses the environment base branch before the repository default", async () => {
    const thread = fixtures.makeThreadResponse({
      id: "thread-show-diff-base",
      projectId: "proj-1",
      providerId: "codex",
      environmentId: "env-diff-base",
      status: "idle",
      createdAt: 1,
      updatedAt: 2,
    });
    const environment = fixtures.makeEnvironment({
      id: "env-diff-base",
      projectId: "proj-1",
      hostId: "host-1",
      baseBranch: "release",
      defaultBranch: "main",
      mergeBaseBranch: null,
      createdAt: 1,
      updatedAt: 2,
    });
    const gitDiff: ThreadGitDiffResponse = {
      diff: "",
      files: "M\tsrc/file.ts\n",
      mergeBaseRef: "abc1234",
      shortstat: " 1 file changed, 1 insertion(+)",
      truncated: false,
    };
    const get = vi.fn(async () => thread);
    const environmentGet = vi.fn(async () => environment);
    const rpc = stubGitRpc({ outcome: "available", diff: gitDiff });
    const headStateGet = fixtures.makeEmptyHeadStateGetMock();
    stubServerApi({
      "v1.environments.:id.$get": environmentGet,
      "v1.threads.:id.$get": get,
      "v1.threads.:id.head-state.$get": headStateGet,
      "v1.threads.:id.default-execution-options.$get":
        fixtures.makeDefaultExecutionOptionsGetMock(),
    });

    await runCommand(
      ["thread", "show", "thread-show-diff-base", "--git-diff"],
      register,
    );

    expect(rpc.bodies).toEqual([
      {
        environmentId: "env-diff-base",
        target: { type: "all", mergeBaseBranch: "release" },
      },
    ]);
    expect(collectLogLines(vi.mocked(console.error))).toEqual([
      "bb thread show --git-diff is deprecated and will be removed. Use:\n  bb git diff env-diff-base --target all --merge-base-branch release",
    ]);
  });

  it("bb thread show names the bb git commands for every deprecated git flag", async () => {
    const thread = fixtures.makeThreadResponse({
      id: "thread-show-deprecated",
      projectId: "proj-1",
      providerId: "codex",
      environmentId: "env-deprecated",
      status: "idle",
      createdAt: 1,
      updatedAt: 2,
    });
    const environment = fixtures.makeEnvironment({
      id: "env-deprecated",
      projectId: "proj-1",
      hostId: "host-1",
      mergeBaseBranch: "develop",
      createdAt: 1,
      updatedAt: 2,
    });
    stubGitRpc({
      outcome: "not_applicable",
      reason: "non_git_environment",
      message: "Workspace is not a Git repository.",
    });
    stubServerApi({
      "v1.environments.:id.$get": vi.fn(async () => environment),
      "v1.threads.:id.$get": vi.fn(async () => thread),
      "v1.threads.:id.head-state.$get": fixtures.makeEmptyHeadStateGetMock(),
      "v1.threads.:id.default-execution-options.$get":
        fixtures.makeDefaultExecutionOptionsGetMock(),
    });

    await runCommand(
      [
        "thread",
        "show",
        "thread-show-deprecated",
        "--work-status",
        "--git-diff",
        "--diff-target",
        "commit",
        "--diff-sha",
        "abc1234",
        "--json",
      ],
      register,
    );

    expect(collectLogLines(vi.mocked(console.error))).toEqual([
      [
        "bb thread show --work-status, --git-diff, --diff-target, --diff-sha are deprecated and will be removed. Use:",
        "  bb git status env-deprecated --merge-base-branch develop --json",
        "  bb git diff env-deprecated --target commit --sha abc1234 --json",
      ].join("\n"),
    ]);
    const payload: unknown = JSON.parse(
      String(vi.mocked(console.log).mock.calls[0]?.[0]),
    );
    expect(payload).toMatchObject({ workStatus: null, gitDiff: null });
  });

  it("bb thread show --git-diff renders an available uncommitted diff response", async () => {
    const thread = fixtures.makeThreadResponse({
      id: "thread-show-uncommitted-diff",
      projectId: "proj-1",
      providerId: "codex",
      environmentId: "env-uncommitted-diff",
      status: "idle",
      createdAt: 1,
      updatedAt: 2,
    });
    const environment = fixtures.makeEnvironment({
      id: "env-uncommitted-diff",
      projectId: "proj-1",
      hostId: "host-1",
      createdAt: 1,
      updatedAt: 2,
    });
    const rpc = stubGitRpc({
      outcome: "available",
      diff: {
        diff: "diff --git a/smoke.txt b/smoke.txt\nnew file mode 100644\n",
        files: "A\tsmoke.txt\n",
        mergeBaseRef: null,
        shortstat: "1 file changed\n",
        truncated: false,
      },
    });
    const get = vi.fn(async () => thread);
    const environmentGet = vi.fn(async () => environment);
    const headStateGet = fixtures.makeEmptyHeadStateGetMock();
    stubServerApi({
      "v1.environments.:id.$get": environmentGet,
      "v1.threads.:id.$get": get,
      "v1.threads.:id.head-state.$get": headStateGet,
      "v1.threads.:id.default-execution-options.$get":
        fixtures.makeDefaultExecutionOptionsGetMock(),
    });

    await runCommand(
      [
        "thread",
        "show",
        "thread-show-uncommitted-diff",
        "--git-diff",
        "--diff-target",
        "uncommitted",
      ],
      register,
    );

    expect(rpc.bodies).toEqual([
      {
        environmentId: "env-uncommitted-diff",
        target: { type: "uncommitted" },
      },
    ]);
    const output = collectLogLines(vi.mocked(console.log)).join("\n");
    expect(output).toContain("Git diff:");
    expect(output).toContain("A\tsmoke.txt");
    expect(output).toContain("Summary: 1 file changed");
    expect(output).toContain("diff --git a/smoke.txt b/smoke.txt");
  });

  it("bb thread show prints pull request details for the thread environment", async () => {
    const thread = fixtures.makeThreadResponse({
      id: "thread-show-pr",
      projectId: "proj-1",
      providerId: "codex",
      environmentId: "env-show-pr",
      status: "idle",
      createdAt: 1,
      updatedAt: 2,
    });
    const environment = fixtures.makeEnvironment({
      id: "env-show-pr",
      projectId: "proj-1",
      hostId: "host-1",
      branchName: "bb/thread-show-pr",
      createdAt: 1,
      updatedAt: 2,
    });
    const pullRequest = makePullRequest({
      title: "Show pull requests in thread show",
      attention: "ready_to_merge",
    });
    const get = vi.fn(async () => thread);
    const environmentGet = vi.fn(async () => environment);
    const rpc = stubPullRequestRpc("env-show-pr", {
      outcome: "available",
      pullRequest,
    });
    const headStateGet = fixtures.makeEmptyHeadStateGetMock();
    stubServerApi({
      "v1.environments.:id.$get": environmentGet,
      "v1.threads.:id.$get": get,
      "v1.threads.:id.head-state.$get": headStateGet,
      "v1.threads.:id.default-execution-options.$get":
        fixtures.makeDefaultExecutionOptionsGetMock(),
    });

    await runCommand(["thread", "show", "thread-show-pr"], register);

    expect(rpc.urls).toEqual([
      "http://server/api/v1/plugins/bb--github-pr-status/rpc/pullRequests",
    ]);
    expect(rpc.bodies).toEqual([{ keys: ["env-show-pr"] }]);
    const output = collectLogLines(vi.mocked(console.log)).join("\n");
    expect(output.indexOf("Environment:")).toBeLessThan(
      output.indexOf("Pull request:"),
    );
    expect(output).toContain(
      "Pull request: #42 open - Show pull requests in thread show",
    );
    expect(output).toContain("#42 open - Show pull requests in thread show");
    expect(output).toContain("https://github.com/example/bb/pull/42");
    expect(output).toContain("Branch:       bb/thread-show-pr -> main");
    expect(output).toContain(
      "Checks:       passing (3 passed, 0 failed, 0 pending, 3 total)",
    );
    expect(output).toContain("Review:       review_required (1 requested)");
    expect(output).toContain("Merge:        mergeable");
  });

  it("bb thread show lists each environment a server thread made with its own pull request", async () => {
    const thread = fixtures.makeThreadResponse({
      id: "thread-show-work-env",
      projectId: "proj-1",
      providerId: "bb-harness",
      status: "idle",
      createdAt: 1,
      updatedAt: 2,
      workEnvironmentIds: ["env-made-newest", "env-made-older"],
    });
    const pullRequest = makePullRequest({ title: "Made by a server thread" });
    const environmentGet = vi.fn();
    const rpc = stubPullRequestRpc("env-made-newest", {
      outcome: "available",
      pullRequest,
    });
    stubServerApi({
      "v1.environments.:id.$get": environmentGet,
      "v1.threads.:id.$get": vi.fn(async () => thread),
      "v1.threads.:id.head-state.$get": fixtures.makeEmptyHeadStateGetMock(),
      "v1.threads.:id.default-execution-options.$get":
        fixtures.makeDefaultExecutionOptionsGetMock(),
    });

    await runCommand(["thread", "show", "thread-show-work-env"], register);

    expect(rpc.bodies).toEqual([
      { keys: ["env-made-newest"] },
      { keys: ["env-made-older"] },
    ]);
    const lines = collectLogLines(vi.mocked(console.log));
    expect(lines.some((line) => line.startsWith("  Environment:"))).toBe(false);
    const newest = lines.indexOf("  Work environment: env-made-newest");
    const older = lines.indexOf("  Work environment: env-made-older");
    expect(newest).toBeGreaterThan(-1);
    expect(lines[newest + 1]).toBe(
      "    Pull request: #42 open - Made by a server thread",
    );
    expect(older).toBeGreaterThan(newest);
    expect(lines[older + 1]).toBe("    Pull request: none");
  });

  it("bb thread show reports a failed pull request lookup distinctly from none", async () => {
    const thread = fixtures.makeThreadResponse({
      id: "thread-show-pr-down",
      projectId: "proj-1",
      providerId: "codex",
      environmentId: "env-show-pr-down",
      status: "idle",
      createdAt: 1,
      updatedAt: 2,
    });
    const environment = fixtures.makeEnvironment({
      id: "env-show-pr-down",
      projectId: "proj-1",
      hostId: "host-1",
      createdAt: 1,
      updatedAt: 2,
    });
    const get = vi.fn(async () => thread);
    const environmentGet = vi.fn(async () => environment);
    stubPullRequestRpc("env-show-pr-down", {
      outcome: "unavailable",
      message: "gh pr view failed: authentication required",
    });
    const headStateGet = fixtures.makeEmptyHeadStateGetMock();
    stubServerApi({
      "v1.environments.:id.$get": environmentGet,
      "v1.threads.:id.$get": get,
      "v1.threads.:id.head-state.$get": headStateGet,
      "v1.threads.:id.default-execution-options.$get":
        fixtures.makeDefaultExecutionOptionsGetMock(),
    });

    await runCommand(["thread", "show", "thread-show-pr-down"], register);

    const output = collectLogLines(vi.mocked(console.log)).join("\n");
    expect(output).toContain("Pull request: unavailable");
    expect(output).toContain("gh pr view failed: authentication required");
    expect(output).not.toContain("Pull request: none");
  });

  it("bb thread show --json includes pull request details", async () => {
    const thread = fixtures.makeThreadResponse({
      id: "thread-json-show-pr",
      projectId: "proj-1",
      providerId: "codex",
      environmentId: "env-json-show-pr",
      status: "idle",
      createdAt: 1,
      updatedAt: 2,
    });
    const environment = fixtures.makeEnvironment({
      id: "env-json-show-pr",
      projectId: "proj-1",
      hostId: "host-1",
      createdAt: 1,
      updatedAt: 2,
    });
    const pullRequest = makePullRequest();
    const get = vi.fn(async () => thread);
    const environmentGet = vi.fn(async () => environment);
    stubPullRequestRpc("env-json-show-pr", {
      outcome: "available",
      pullRequest,
    });
    const headStateGet = fixtures.makeEmptyHeadStateGetMock();
    stubServerApi({
      "v1.environments.:id.$get": environmentGet,
      "v1.threads.:id.$get": get,
      "v1.threads.:id.head-state.$get": headStateGet,
      "v1.threads.:id.default-execution-options.$get":
        fixtures.makeDefaultExecutionOptionsGetMock(),
    });

    await runCommand(
      ["thread", "show", "thread-json-show-pr", "--json"],
      register,
    );

    expect(
      JSON.parse(String(vi.mocked(console.log).mock.calls[0]?.[0])),
    ).toEqual({
      thread,
      executionOptions: null,
      environment: {
        ...environment,
        pullRequest: {
          status: "available",
          pullRequest,
        },
      },
      workEnvironments: [],
      pendingTodos: null,
    });
  });

  it("bb thread show --json prints the thread in status payload format", async () => {
    const thread = fixtures.makeThreadResponse({
      id: "thread-json-show",
      projectId: "proj-1",
      providerId: "codex",
      status: "idle",
      createdAt: 1,
      updatedAt: 2,
    });
    const get = vi.fn(async () => thread);
    const headStateGet = fixtures.makeEmptyHeadStateGetMock();
    stubServerApi({
      "v1.threads.:id.$get": get,
      "v1.threads.:id.head-state.$get": headStateGet,
      "v1.threads.:id.default-execution-options.$get":
        fixtures.makeDefaultExecutionOptionsGetMock(),
    });

    await runCommand(
      ["thread", "show", "thread-json-show", "--json"],
      register,
    );

    expect(
      JSON.parse(String(vi.mocked(console.log).mock.calls[0]?.[0])),
    ).toEqual({
      thread,
      executionOptions: null,
      environment: null,
      workEnvironments: [],
      pendingTodos: null,
    });
  });
});
