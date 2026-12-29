import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  PromptInput,
  RuntimePermissionPolicy,
} from "@get-bb/plugin/provider-bridge";
import {
  CONTRIBUTED_MCP_TOOL_TIMEOUT_SEC,
  buildCodexConfig,
  buildCodexMcpServersConfig,
  gitWritableRootsForWorkspace,
  resolveCodexInstructionOverrides,
  toCodexDynamicTools,
  toCodexPermissionSettings,
  toCodexServiceTier,
  toCodexThreadPermissionSettings,
  toCodexUserInput,
} from "./session-params.js";
import type { CodexSessionOptions } from "./session-params.js";

const WORKSPACE_ASK_OPTIONS = {
  permissionMode: "accept-edits",
  permissionScope: "workspace",
  approvalReviewer: "user",
  permissionEscalation: "ask",
} satisfies RuntimePermissionPolicy;

const WORKSPACE_DENY_OPTIONS = {
  permissionMode: "accept-edits",
  permissionScope: "workspace",
  approvalReviewer: "user",
  permissionEscalation: "deny",
} satisfies RuntimePermissionPolicy;

const AUTO_ASK_OPTIONS = {
  permissionMode: "auto",
  permissionScope: "workspace",
  approvalReviewer: "automatic",
  permissionEscalation: "ask",
} satisfies RuntimePermissionPolicy;

const AUTO_DENY_OPTIONS = {
  permissionMode: "auto",
  permissionScope: "workspace",
  approvalReviewer: "automatic",
  permissionEscalation: "deny",
} satisfies RuntimePermissionPolicy;

const FULL_OPTIONS = {
  permissionMode: "full",
  permissionScope: "full",
  approvalReviewer: null,
  permissionEscalation: null,
} satisfies RuntimePermissionPolicy;

interface LinkedWorktreeFixture {
  cleanup(): void;
  commonDir: string;
  expectedWritableRoots: string[];
  gitDir: string;
  rootPath: string;
  workspacePath: string;
}

interface OptionalGitRootEscapeCase {
  label: string;
  outsidePrefix: string;
  relativePath: string;
}

interface UnsafeHeadRefCase {
  headContent: string;
  label: string;
}

interface InvalidCommonDirCase {
  label: string;
  setup(fixture: LinkedWorktreeFixture): void;
}

const optionalGitRootEscapeCases: readonly OptionalGitRootEscapeCase[] = [
  {
    label: "refs",
    outsidePrefix: "bb-codex-refs-escape-",
    relativePath: "refs",
  },
  {
    label: "logs refs",
    outsidePrefix: "bb-codex-logs-refs-escape-",
    relativePath: path.join("logs", "refs"),
  },
];

const unsafeHeadRefCases: readonly UnsafeHeadRefCase[] = [
  {
    label: "parent traversal",
    headContent: "ref: refs/heads/../main\n",
  },
  {
    label: "absolute path",
    headContent: "ref: /tmp/bb-main\n",
  },
  {
    label: "empty path segment",
    headContent: "ref: refs/heads//main\n",
  },
];

const invalidCommonDirCases: readonly InvalidCommonDirCase[] = [
  {
    label: "missing commondir",
    setup(fixture) {
      rmSync(path.join(fixture.gitDir, "commondir"), { force: true });
    },
  },
  {
    label: "empty commondir",
    setup(fixture) {
      writeFileSync(path.join(fixture.gitDir, "commondir"), "\n");
    },
  },
];

function createLinkedWorktreeFixture(): LinkedWorktreeFixture {
  const rootPath = realpathSync.native(
    mkdtempSync(path.join(tmpdir(), "bb-codex-worktree-")),
  );
  const workspacePath = path.join(rootPath, "worktree");
  const commonDir = path.join(rootPath, "repo.git");
  const gitDir = path.join(commonDir, "worktrees", "bb1");
  const headRef = "refs/heads/bb/probe";
  const headRefParent = path.join(commonDir, "refs", "heads", "bb");
  const headLogParent = path.join(commonDir, "logs", "refs", "heads", "bb");

  mkdirSync(workspacePath, { recursive: true });
  mkdirSync(gitDir, { recursive: true });
  mkdirSync(path.join(commonDir, "objects"), { recursive: true });
  mkdirSync(headRefParent, { recursive: true });
  mkdirSync(headLogParent, { recursive: true });
  writeFileSync(path.join(workspacePath, ".git"), `gitdir: ${gitDir}\n`);
  writeFileSync(
    path.join(gitDir, "gitdir"),
    `${path.join(workspacePath, ".git")}\n`,
  );
  writeFileSync(path.join(gitDir, "commondir"), "../..\n");
  writeFileSync(path.join(gitDir, "HEAD"), `ref: ${headRef}\n`);

  return {
    cleanup() {
      rmSync(rootPath, { recursive: true, force: true });
    },
    commonDir,
    expectedWritableRoots: [
      gitDir,
      path.join(commonDir, "objects"),
      headRefParent,
      headLogParent,
    ],
    gitDir,
    rootPath,
    workspacePath,
  };
}

function workspaceConfigForCwd(args: {
  cwd: string;
}): ReturnType<typeof buildCodexConfig> {
  return buildCodexConfig({
    supportsAgentsEnabled: true,
    threadId: "bb-thread-1",
    additionalWorkspaceWriteRoots: [],
    gitWritableRoots: gitWritableRootsForWorkspace(args.cwd),
    options: WORKSPACE_ASK_OPTIONS,
  });
}

function expectWorkspaceWriteWritableRootsConfigAbsent(
  config: ReturnType<typeof buildCodexConfig>,
): void {
  expect(config).toEqual(
    expect.not.objectContaining({
      "sandbox_workspace_write.writable_roots": expect.anything(),
    }),
  );
}

describe("gitWritableRootsForWorkspace", () => {
  it("rejects linked worktree git roots that escape canonical containment", () => {
    const fixture = createLinkedWorktreeFixture();
    try {
      writeFileSync(path.join(fixture.workspacePath, ".git"), "gitdir: /\n");

      expect(gitWritableRootsForWorkspace(fixture.workspacePath)).toEqual([]);
      expectWorkspaceWriteWritableRootsConfigAbsent(
        workspaceConfigForCwd({ cwd: fixture.workspacePath }),
      );
    } finally {
      fixture.cleanup();
    }
  });

  it("rejects linked worktree git roots from a foreign workspace", () => {
    const fixture = createLinkedWorktreeFixture();
    const foreignFixture = createLinkedWorktreeFixture();
    try {
      writeFileSync(
        path.join(fixture.workspacePath, ".git"),
        `gitdir: ${foreignFixture.gitDir}\n`,
      );

      expect(gitWritableRootsForWorkspace(fixture.workspacePath)).toEqual([]);
      expectWorkspaceWriteWritableRootsConfigAbsent(
        workspaceConfigForCwd({ cwd: fixture.workspacePath }),
      );
    } finally {
      fixture.cleanup();
      foreignFixture.cleanup();
    }
  });

  it("rejects symlinked workspace .git files", () => {
    const fixture = createLinkedWorktreeFixture();
    const foreignFixture = createLinkedWorktreeFixture();
    try {
      rmSync(path.join(fixture.workspacePath, ".git"), { force: true });
      symlinkSync(
        path.join(foreignFixture.workspacePath, ".git"),
        path.join(fixture.workspacePath, ".git"),
      );

      expect(gitWritableRootsForWorkspace(fixture.workspacePath)).toEqual([]);
      expectWorkspaceWriteWritableRootsConfigAbsent(
        workspaceConfigForCwd({ cwd: fixture.workspacePath }),
      );
    } finally {
      fixture.cleanup();
      foreignFixture.cleanup();
    }
  });

  it("tolerates missing linked worktree ref and reflog dirs", () => {
    const fixture = createLinkedWorktreeFixture();
    const expectedWritableRoots = [
      fixture.gitDir,
      path.join(fixture.commonDir, "objects"),
    ];
    try {
      rmSync(path.join(fixture.commonDir, "refs"), {
        recursive: true,
        force: true,
      });
      rmSync(path.join(fixture.commonDir, "logs"), {
        recursive: true,
        force: true,
      });

      expect(gitWritableRootsForWorkspace(fixture.workspacePath)).toEqual(
        expectedWritableRoots,
      );
      expect(
        workspaceConfigForCwd({ cwd: fixture.workspacePath }),
      ).toMatchObject({
        "sandbox_workspace_write.writable_roots": expectedWritableRoots,
      });
    } finally {
      fixture.cleanup();
    }
  });

  it.each(unsafeHeadRefCases)(
    "skips linked worktree ref/log roots for unsafe HEAD ref: $label",
    (testCase) => {
      const fixture = createLinkedWorktreeFixture();
      const expectedWritableRoots = [
        fixture.gitDir,
        path.join(fixture.commonDir, "objects"),
      ];
      try {
        writeFileSync(path.join(fixture.gitDir, "HEAD"), testCase.headContent);

        expect(gitWritableRootsForWorkspace(fixture.workspacePath)).toEqual(
          expectedWritableRoots,
        );
      } finally {
        fixture.cleanup();
      }
    },
  );

  it("includes branch ref roots for detached HEAD so later branch commits can update refs", () => {
    const fixture = createLinkedWorktreeFixture();
    const expectedWritableRoots = [
      fixture.gitDir,
      path.join(fixture.commonDir, "objects"),
      path.join(fixture.commonDir, "refs", "heads"),
      path.join(fixture.commonDir, "logs", "refs", "heads"),
    ];
    try {
      writeFileSync(
        path.join(fixture.gitDir, "HEAD"),
        "0123456789abcdef0123456789abcdef01234567\n",
      );

      expect(gitWritableRootsForWorkspace(fixture.workspacePath)).toEqual(
        expectedWritableRoots,
      );
      expect(
        workspaceConfigForCwd({ cwd: fixture.workspacePath }),
      ).toMatchObject({
        "sandbox_workspace_write.writable_roots": expectedWritableRoots,
      });
    } finally {
      fixture.cleanup();
    }
  });

  it.each(invalidCommonDirCases)(
    "rejects linked worktree git roots for $label",
    (testCase) => {
      const fixture = createLinkedWorktreeFixture();
      try {
        testCase.setup(fixture);

        expect(gitWritableRootsForWorkspace(fixture.workspacePath)).toEqual([]);
        expectWorkspaceWriteWritableRootsConfigAbsent(
          workspaceConfigForCwd({ cwd: fixture.workspacePath }),
        );
      } finally {
        fixture.cleanup();
      }
    },
  );

  it("rejects linked worktree git roots when objects symlink escapes common dir", () => {
    const fixture = createLinkedWorktreeFixture();
    const outsideObjectsPath = realpathSync.native(
      mkdtempSync(path.join(tmpdir(), "bb-codex-objects-escape-")),
    );
    try {
      rmSync(path.join(fixture.commonDir, "objects"), {
        recursive: true,
        force: true,
      });
      symlinkSync(
        outsideObjectsPath,
        path.join(fixture.commonDir, "objects"),
        "dir",
      );

      const config = workspaceConfigForCwd({ cwd: fixture.workspacePath });

      expect(gitWritableRootsForWorkspace(fixture.workspacePath)).toEqual([]);
      expect(JSON.stringify(config)).not.toContain(outsideObjectsPath);
      expectWorkspaceWriteWritableRootsConfigAbsent(config);
    } finally {
      fixture.cleanup();
      rmSync(outsideObjectsPath, { recursive: true, force: true });
    }
  });

  it("rejects linked worktree git roots when worktrees symlink escapes common dir", () => {
    const fixture = createLinkedWorktreeFixture();
    const outsideWorktreesPath = realpathSync.native(
      mkdtempSync(path.join(tmpdir(), "bb-codex-worktrees-escape-")),
    );
    try {
      rmSync(path.join(fixture.commonDir, "worktrees"), {
        recursive: true,
        force: true,
      });

      const escapedGitDir = path.join(outsideWorktreesPath, "bb1");
      mkdirSync(escapedGitDir, { recursive: true });
      writeFileSync(
        path.join(escapedGitDir, "gitdir"),
        `${path.join(fixture.workspacePath, ".git")}\n`,
      );
      writeFileSync(
        path.join(escapedGitDir, "commondir"),
        `${fixture.commonDir}\n`,
      );
      writeFileSync(
        path.join(escapedGitDir, "HEAD"),
        "ref: refs/heads/bb/probe\n",
      );
      symlinkSync(
        outsideWorktreesPath,
        path.join(fixture.commonDir, "worktrees"),
        "dir",
      );

      const config = workspaceConfigForCwd({ cwd: fixture.workspacePath });

      expect(gitWritableRootsForWorkspace(fixture.workspacePath)).toEqual([]);
      expect(JSON.stringify(config)).not.toContain(outsideWorktreesPath);
      expectWorkspaceWriteWritableRootsConfigAbsent(config);
    } finally {
      fixture.cleanup();
      rmSync(outsideWorktreesPath, { recursive: true, force: true });
    }
  });

  it.each(optionalGitRootEscapeCases)(
    "rejects linked worktree git roots when $label symlink escapes common dir",
    (escapeCase) => {
      const fixture = createLinkedWorktreeFixture();
      const outsidePath = realpathSync.native(
        mkdtempSync(path.join(tmpdir(), escapeCase.outsidePrefix)),
      );
      try {
        const escapePath = path.join(
          fixture.commonDir,
          escapeCase.relativePath,
        );
        rmSync(escapePath, {
          recursive: true,
          force: true,
        });
        symlinkSync(outsidePath, escapePath, "dir");

        const config = workspaceConfigForCwd({ cwd: fixture.workspacePath });

        expect(gitWritableRootsForWorkspace(fixture.workspacePath)).toEqual([]);
        expect(JSON.stringify(config)).not.toContain(outsidePath);
        expectWorkspaceWriteWritableRootsConfigAbsent(config);
      } finally {
        fixture.cleanup();
        rmSync(outsidePath, { recursive: true, force: true });
      }
    },
  );
});

function permissionSettings(
  options: CodexSessionOptions,
  additionalWorkspaceWriteRoots: readonly string[] = [],
) {
  return toCodexPermissionSettings({
    additionalWorkspaceWriteRoots,
    gitWritableRoots: [],
    options,
  });
}

describe("contributed MCP servers", () => {
  it("become streamable HTTP servers in Codex config, with headers and room for a call that waits on a person", () => {
    expect(
      buildCodexMcpServersConfig([
        {
          type: "http",
          name: "bb",
          url: "http://127.0.0.1:4100/api/v1/plugins/gateway/http/mcp",
          headers: { "x-gateway-token": "token-1" },
        },
        {
          type: "http",
          name: "docs",
          url: "https://docs.example/mcp",
          headers: {},
        },
      ]),
    ).toEqual({
      "mcp_servers.bb": {
        url: "http://127.0.0.1:4100/api/v1/plugins/gateway/http/mcp",
        http_headers: { "x-gateway-token": "token-1" },
        tool_timeout_sec: CONTRIBUTED_MCP_TOOL_TIMEOUT_SEC,
      },
      "mcp_servers.docs": {
        url: "https://docs.example/mcp",
        http_headers: {},
        tool_timeout_sec: CONTRIBUTED_MCP_TOOL_TIMEOUT_SEC,
      },
    });
    expect(CONTRIBUTED_MCP_TOOL_TIMEOUT_SEC).toBeGreaterThan(600);
    expect(buildCodexMcpServersConfig(undefined)).toEqual({});
  });

  it("read a header that names an environment variable from Codex's environment, so its value never enters the config, and keep that variable out of Codex's tool shells", () => {
    expect(
      buildCodexMcpServersConfig([
        {
          type: "http",
          name: "bb",
          url: "http://127.0.0.1:4100/api/v1/plugins/gateway/http/mcp",
          headers: {
            "x-gateway-token": "token-1",
            Authorization: "Bearer ${BB_LOCAL_ACCESS_TOKEN}",
            "x-key": "${DOCS_KEY}",
            "x-mixed": "prefix ${DOCS_KEY}",
          },
        },
      ]),
    ).toEqual({
      "mcp_servers.bb": {
        url: "http://127.0.0.1:4100/api/v1/plugins/gateway/http/mcp",
        http_headers: {
          "x-gateway-token": "token-1",
          "x-mixed": "prefix ${DOCS_KEY}",
        },
        env_http_headers: { "x-key": "DOCS_KEY" },
        bearer_token_env_var: "BB_LOCAL_ACCESS_TOKEN",
        tool_timeout_sec: CONTRIBUTED_MCP_TOOL_TIMEOUT_SEC,
      },
      "shell_environment_policy.exclude": ["BB_LOCAL_ACCESS_TOKEN", "DOCS_KEY"],
    });
  });
});

describe("codex permission settings", () => {
  it("defaults full permission scope to unreviewed danger-full-access", () => {
    expect(permissionSettings(FULL_OPTIONS)).toEqual({
      approvalPolicy: "never",
      approvalsReviewer: "user",
      sandbox: "danger-full-access",
      sandboxPolicy: { type: "dangerFullAccess" },
    });
    expect(
      resolveCodexInstructionOverrides({
        instructionMode: "append",
        options: {},
      }),
    ).toEqual({});
  });

  it("keeps automatic review on-request under deny escalation", () => {
    expect(permissionSettings(AUTO_DENY_OPTIONS)).toMatchObject({
      approvalPolicy: "on-request",
      approvalsReviewer: "auto_review",
    });
  });

  it("maps deny escalation to no approval prompts while staying workspace-write", () => {
    expect(
      toCodexThreadPermissionSettings(WORKSPACE_DENY_OPTIONS),
    ).toMatchObject({
      approvalPolicy: "never",
      sandbox: "workspace-write",
    });
  });

  it("maps workspace-write to the full workspaceWrite sandbox policy", () => {
    expect(permissionSettings(WORKSPACE_ASK_OPTIONS)).toEqual({
      approvalPolicy: "on-request",
      approvalsReviewer: "user",
      sandbox: "workspace-write",
      sandboxPolicy: {
        type: "workspaceWrite",
        writableRoots: [],
        networkAccess: true,
        excludeTmpdirEnvVar: false,
        excludeSlashTmp: false,
      },
    });
  });

  it("passes additional workspace-write roots through in order", () => {
    expect(
      permissionSettings(WORKSPACE_ASK_OPTIONS, [
        "/repo/.git/worktrees/bb13",
        "/repo/.git/objects",
        "/repo/.git/refs",
        "/repo/.git/logs",
      ]).sandboxPolicy,
    ).toMatchObject({
      type: "workspaceWrite",
      writableRoots: [
        "/repo/.git/worktrees/bb13",
        "/repo/.git/objects",
        "/repo/.git/refs",
        "/repo/.git/logs",
      ],
    });
  });

  describe("linked worktree packed-refs write roots", () => {
    const originalPlatform = process.platform;
    let tempRoot = "";
    let commonGitDir = "";
    let roots: string[] = [];

    beforeEach(() => {
      tempRoot = realpathSync(
        mkdtempSync(path.join(tmpdir(), "bb-codex-writable-roots-")),
      );
      commonGitDir = path.join(tempRoot, ".git");
      mkdirSync(path.join(commonGitDir, "refs"), { recursive: true });
      writeFileSync(
        path.join(commonGitDir, "packed-refs"),
        "# pack-refs with: peeled fully-peeled\n",
      );
      roots = [
        path.join(commonGitDir, "refs"),
        path.join(commonGitDir, "packed-refs"),
        path.join(commonGitDir, "packed-refs.lock"),
      ];
    });

    afterEach(() => {
      Object.defineProperty(process, "platform", { value: originalPlatform });
      rmSync(tempRoot, { recursive: true, force: true });
    });

    function sentWritableRoots() {
      const sandboxPolicy = permissionSettings(
        AUTO_ASK_OPTIONS,
        roots,
      ).sandboxPolicy;
      const config = buildCodexConfig({
        supportsAgentsEnabled: true,
        threadId: "bb-thread-1",
        additionalWorkspaceWriteRoots: roots,
        gitWritableRoots: [],
        options: AUTO_ASK_OPTIONS,
      });
      return {
        sandboxPolicy:
          sandboxPolicy.type === "workspaceWrite"
            ? sandboxPolicy.writableRoots
            : null,
        config: config?.["sandbox_workspace_write.writable_roots"],
      };
    }

    it("drops an existing file root on Linux, where bubblewrap aborts on it", () => {
      Object.defineProperty(process, "platform", { value: "linux" });
      const expected = [
        path.join(commonGitDir, "refs"),
        path.join(commonGitDir, "packed-refs.lock"),
      ];
      expect(sentWritableRoots()).toEqual({
        sandboxPolicy: expected,
        config: expected,
      });
    });

    it("keeps file roots on macOS, where git needs them to delete refs", () => {
      Object.defineProperty(process, "platform", { value: "darwin" });
      expect(sentWritableRoots()).toEqual({
        sandboxPolicy: roots,
        config: roots,
      });
    });
  });

  it("maps auto to automatic workspace review", () => {
    expect(permissionSettings(AUTO_ASK_OPTIONS)).toMatchObject({
      approvalPolicy: "on-request",
      approvalsReviewer: "auto_review",
      sandboxPolicy: {
        type: "workspaceWrite",
        networkAccess: true,
      },
    });
  });
});

function configFor(options: CodexSessionOptions) {
  return buildCodexConfig({
    supportsAgentsEnabled: true,
    threadId: "bb-thread-1",
    additionalWorkspaceWriteRoots: [],
    gitWritableRoots: [],
    options,
  });
}

describe("buildCodexConfig", () => {
  it("disables provider user-input requests without overriding web search", () => {
    const config = configFor(FULL_OPTIONS);

    expect(config).toMatchObject({});
    expect(JSON.stringify(config)).not.toContain("tools.web_search");
  });

  it("disables Codex memory recall and generation", () => {
    expect(configFor({ ...FULL_OPTIONS, memoryEnabled: false })).toMatchObject({
      "memories.generate_memories": false,
      "memories.use_memories": false,
    });
  });

  it("disables Codex native subagents", () => {
    const config = configFor({
      ...FULL_OPTIONS,
      providerSubagentsEnabled: false,
    });

    expect(config).toMatchObject({
      "agents.enabled": false,
      "features.multi_agent_v2": false,
    });
    expect(config).not.toHaveProperty("features.multi_agent");
    expect(config).not.toHaveProperty(
      "features.multi_agent_v2.max_concurrent_threads_per_session",
    );
  });

  it.each([true, undefined])(
    "preserves native subagent configuration when enabled is %s",
    (providerSubagentsEnabled) => {
      const config = configFor({ ...FULL_OPTIONS, providerSubagentsEnabled });

      expect(config).not.toHaveProperty("agents.enabled");
      expect(config).not.toHaveProperty("features.multi_agent_v2");
    },
  );

  it("forces only bb's context variables past Codex's shell_environment_policy", () => {
    const config = configFor({
      ...FULL_OPTIONS,
      envVars: {
        BB_THREAD_ID: "bb-thread-1",
        BB_PROJECT_ID: "proj_1",
        BB_ENVIRONMENT_ID: "env_1",
        BB_THREAD_STORAGE: "/data/thread-storage/bb-thread-1",
        BB_CLI: "/data/bin/bb",
        BB_SERVER_URL: "http://127.0.0.1:3334",
        BB_HOST_DAEMON_PORT: "3335",
        QA_PROJECT_VAR: "project-value",
        CODEX_OPENAI_BASE_URL: "http://127.0.0.1:3334/pool/v1",
        CODEX_POOL_AUTH_TOKEN: "pool-hub-token",
        BB_ACCOUNT_POOL_PARENT_TOKEN: "pool-hub-token",
        GH_TOKEN: "gh-token",
        PLUGIN_API_URL: "http://127.0.0.1:3334/plugins/example/auth",
      },
    });

    expect(
      Object.entries(config ?? {}).filter(([key]) =>
        key.startsWith("shell_environment_policy."),
      ),
    ).toEqual([
      ["shell_environment_policy.set.BB_PROJECT_ID", "proj_1"],
      ["shell_environment_policy.set.BB_ENVIRONMENT_ID", "env_1"],
      [
        "shell_environment_policy.set.BB_THREAD_STORAGE",
        "/data/thread-storage/bb-thread-1",
      ],
      ["shell_environment_policy.set.BB_CLI", "/data/bin/bb"],
      ["shell_environment_policy.set.BB_SERVER_URL", "http://127.0.0.1:3334"],
      ["shell_environment_policy.set.BB_HOST_DAEMON_PORT", "3335"],
      ["shell_environment_policy.set.BB_THREAD_ID", "bb-thread-1"],
    ]);
    expect(JSON.stringify(config)).not.toContain("pool-hub-token");
    expect(JSON.stringify(config)).not.toContain("gh-token");
    expect(JSON.stringify(config)).not.toContain("project-value");
  });

  it("maps the reasoning level onto model_reasoning_effort", () => {
    expect(
      configFor({ ...FULL_OPTIONS, reasoningLevel: "high" }),
    ).toMatchObject({ model_reasoning_effort: "high" });
    expect(configFor({ ...FULL_OPTIONS, reasoningLevel: "max" })).toMatchObject(
      {
        model_reasoning_effort: "max",
      },
    );
    expect(
      configFor({ ...FULL_OPTIONS, reasoningLevel: "ultra" }),
    ).toMatchObject({ model_reasoning_effort: "ultra" });
    expect(
      configFor({ ...FULL_OPTIONS, reasoningLevel: "persistent" }),
    ).toMatchObject({ model_reasoning_effort: "persistent" });
    expect(() =>
      configFor({ ...FULL_OPTIONS, reasoningLevel: "ultracode" }),
    ).toThrow("Codex does not support the ultracode reasoning level.");
    expect(
      configFor({ ...FULL_OPTIONS, reasoningLevel: "none" }),
    ).toMatchObject({ model_reasoning_effort: "none" });
  });

  it("omits the writable-roots key for a full-access session", () => {
    expectWorkspaceWriteWritableRootsConfigAbsent(
      buildCodexConfig({
        supportsAgentsEnabled: true,
        threadId: "bb-thread-1",
        additionalWorkspaceWriteRoots: ["/repo/.git/objects"],
        gitWritableRoots: [],
        options: FULL_OPTIONS,
      }),
    );
  });
});

describe("resolveCodexInstructionOverrides", () => {
  it("appends instructions as developer instructions", () => {
    const overrides = resolveCodexInstructionOverrides({
      instructionMode: "append",
      options: { instructions: "Focus on the failing tests first." },
    });

    expect(overrides).toEqual({
      developerInstructions: "Focus on the failing tests first.",
    });
    expect(overrides).not.toHaveProperty("baseInstructions");
  });

  it("replaces instructions as base instructions", () => {
    const overrides = resolveCodexInstructionOverrides({
      instructionMode: "replace",
      options: { instructions: "Use this as the complete base prompt." },
    });

    expect(overrides).toEqual({
      baseInstructions: "Use this as the complete base prompt.",
    });
    expect(overrides).not.toHaveProperty("developerInstructions");
  });
});

describe("toCodexServiceTier", () => {
  it("forwards every tier except default as given", () => {
    expect(toCodexServiceTier("fast")).toBe("fast");
    expect(toCodexServiceTier("ultrafast")).toBe("ultrafast");
    expect(toCodexServiceTier("default")).toBeNull();
    expect(toCodexServiceTier(undefined)).toBeUndefined();
  });
});

describe("toCodexDynamicTools", () => {
  it("passes dynamic tool specs through with their input schema intact", () => {
    expect(
      toCodexDynamicTools(
        [
          {
            name: "bb_test_ping",
            description: "Ping the host",
            inputSchema: {
              type: "object",
              properties: {
                ping: { type: "boolean" },
              },
              required: ["ping"],
            },
          },
        ],
        false,
      ),
    ).toEqual([
      {
        type: "function",
        name: "bb_test_ping",
        description: "Ping the host",
        inputSchema: {
          type: "object",
          properties: {
            ping: { type: "boolean" },
          },
          required: ["ping"],
        },
      },
    ]);
    expect(toCodexDynamicTools(undefined, true)).toBeUndefined();
  });

  const tool = (name: string) => ({
    name,
    description: `Runs ${name}`,
    inputSchema: { type: "object" },
  });
  const spec = (name: string) => ({ type: "function", ...tool(name) });

  it("defers tools as one named group and keeps always-listed tools in full", () => {
    const tools = [
      tool("bb_first"),
      { ...tool("bb_ask"), alwaysListed: true as const },
      tool("bb_second"),
    ];
    expect(toCodexDynamicTools(tools, true)).toEqual([
      spec("bb_ask"),
      {
        type: "namespace",
        name: "bb_plugins",
        description: "Tools that bb's plugins add: bb_first, bb_second.",
        tools: [
          { ...spec("bb_first"), deferLoading: true },
          { ...spec("bb_second"), deferLoading: true },
        ],
      },
    ]);
    expect(toCodexDynamicTools(tools, false)).toEqual([
      spec("bb_first"),
      spec("bb_ask"),
      spec("bb_second"),
    ]);
    expect(toCodexDynamicTools(tools.slice(1, 2), true)).toEqual([
      spec("bb_ask"),
    ]);
  });

  it("names as many deferred tools as Codex shows and counts the rest", () => {
    const names = Array.from(
      { length: 20 },
      (_, index) => `bb_tool_no_${index}`,
    );
    const group = toCodexDynamicTools(names.map(tool), true)?.[0];
    expect(group?.description.length).toBeLessThanOrEqual(250);
    expect(group?.description).toMatch(
      /^Tools that bb's plugins add: bb_tool_no_0, .* and \d+ more\.$/u,
    );
    expect(
      toCodexDynamicTools([tool("x".repeat(400))], true)?.[0]?.description,
    ).toBe("Tools that bb's plugins add.");
  });
});

describe("toCodexUserInput", () => {
  it.each(["/", "$"] as const)(
    "delivers selected %s skills by path without interpreting unselected commands",
    (trigger) => {
      const input: PromptInput[] = [
        {
          type: "text",
          text: `${trigger}teach /plan`,
          mentions: [
            {
              start: 0,
              end: 6,
              resource: {
                kind: "command",
                trigger,
                name: "teach",
                source: "skill",
                origin: "project",
                label: "teach",
                argumentHint: null,
              },
            },
          ],
        },
      ];
      expect(
        toCodexUserInput(input, [
          { name: "teach", path: "/workspace/.agents/skills/teach/SKILL.md" },
        ]),
      ).toEqual([
        { type: "text", text: `${trigger}teach /plan`, text_elements: [] },
        {
          type: "skill",
          name: "teach",
          path: "/workspace/.agents/skills/teach/SKILL.md",
        },
      ]);
      expect(
        toCodexUserInput(input, [
          {
            name: "lesson-planner",
            path: "/workspace/.agents/skills/teach/SKILL.md",
          },
        ]),
      ).toContainEqual({
        type: "skill",
        name: "lesson-planner",
        path: "/workspace/.agents/skills/teach/SKILL.md",
      });
      expect(toCodexUserInput(input, [])).toEqual([
        { type: "text", text: `${trigger}teach /plan`, text_elements: [] },
      ]);
      expect(
        toCodexUserInput([
          { type: "text", text: "/teach /plan", mentions: [] },
        ]),
      ).toEqual([{ type: "text", text: "/teach /plan", text_elements: [] }]);
    },
  );

  it("maps every prompt input variant, rendering local files as text", () => {
    const input: PromptInput[] = [
      { type: "text", text: "hello", mentions: [] },
      { type: "image", url: "https://example.com/a.png" },
      { type: "localImage", path: "/tmp/shot.png" },
      { type: "localFile", path: "/tmp/notes.md" },
      { type: "localFile", path: "/tmp/paste.txt", name: "Pasted text 2.txt" },
    ];

    expect(toCodexUserInput(input)).toEqual([
      { type: "text", text: "hello", text_elements: [] },
      { type: "image", url: "https://example.com/a.png" },
      { type: "localImage", path: "/tmp/shot.png" },
      {
        type: "text",
        text: "[Attached file: /tmp/notes.md]",
        text_elements: [],
      },
      {
        type: "text",
        text: '[Attached file "Pasted text 2.txt": /tmp/paste.txt]',
        text_elements: [],
      },
    ]);
  });
});
