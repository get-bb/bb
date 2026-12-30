import { describe, expect, it, vi } from "vitest";
import {
  type CommandRegistrar,
  collectLogLines,
  runCommand,
  setupCommandOutputTestEnvironment,
  stubServerApi,
} from "../helpers/command-output-harness.js";
import { defaultAppSettings } from "@bb/domain";
import { registerMachineCommands } from "../../commands/machine.js";
import { registerProjectCommands } from "../../commands/project.js";
import { registerSettingsCommands } from "../../commands/settings.js";
import { registerTerminalCommands } from "../../commands/terminal.js";
import { registerThreadCommands } from "../../commands/thread/index.js";

const register: CommandRegistrar = (program) => {
  const url = () => "http://server";
  registerMachineCommands(program, url);
  registerProjectCommands(program, url);
  registerSettingsCommands(program, url);
  registerTerminalCommands(program, url);
  registerThreadCommands(program, url);
};

const history = [
  {
    id: "phist_1",
    createdAt: 0,
    input: [
      { type: "text", text: "Fix\n日本語 100%", mentions: [] },
      { type: "localFile", name: "spec.md", path: "/tmp/spec.md" },
      { type: "image", url: "data:image/png;base64,hidden" },
    ],
  },
];
const host = {
  id: "host-1",
  name: "builder",
  status: "disconnected",
  type: "persistent",
  kind: null,
  kindOverride: null,
  notifyWhenOffline: null,
  warnWhenOffline: false,
  threadStorageRootPath: "/storage",
  lifecycle: {
    phase: "removing",
    message: "Cleanup pending",
    pendingLog: "start\nstep 2",
    teardown: {
      status: "failed",
      attempt: 2,
      needsRecovery: true,
      blockedByEnvironmentId: "env1",
    },
  },
  os: null,
  route: null,
  lastSeenAt: null,
  createdAt: 0,
  updatedAt: 1,
  maxPermissionMode: "auto",
  machineProviderId: null,
};
const keyboard = {
  bindings: [
    {
      command: "thread.new",
      desktopOnly: true,
      when: { all: [], none: [] },
      shortcut: {
        mod: true,
        shift: true,
        key: "n",
        control: false,
        alt: false,
        meta: false,
      },
    },
  ],
  overrides: [{ command: "thread.new", platform: "linux", shortcut: null }],
};
const config = {
  serverId: "srv_1",
  primaryHostId: null,
  generalSettings: defaultAppSettings,
  appearance: { themeId: "night", customCss: "hidden" },
  experiments: { test: false },
  featureFlags: { timelineWindowEventBudget: 500 },
  keybindings: keyboard.bindings,
  keybindingOverrides: keyboard.overrides,
  requireSignIn: true,
  voiceTranscriptionEnabled: false,
};
const emptyGroup = { total: 0, totalCapped: false, results: [] };
const cases = [
  ...["thread", "project"].map((scope) => ({
    command: scope + " history id --limit 1",
    route: "v1." + scope + "s.:id.prompt-history.$get",
    result: history,
    expected: [
      "phist_1  1970-01-01T00:00:00.000Z  Fix 日本語 100% [file spec.md] [image]",
    ],
  })),
  {
    command: "thread search fix",
    route: "v1.threads.search.$get",
    result: {
      active: emptyGroup,
      archived: {
        total: 50,
        totalCapped: true,
        results: [
          {
            thread: { id: "thr_1", title: "Test", updatedAt: 0 },
            matches: [
              {
                sourceKind: "user_message",
                sourceSeq: 0,
                text: "fix\nthis",
                highlightRanges: [],
              },
            ],
          },
        ],
      },
    },
    expected: ["Archived", "50+", "thr_1", "Test", "#0", "fix this"],
  },
  {
    command: "thread tabs show thr_1",
    route: "v1.threads.:id.tabs.$get",
    result: {
      revision: 0,
      tabs: [{ id: "tab1", kind: "terminal", terminalId: "term1" }],
    },
    expected: ["Revision: 0", "tab1", "terminal", "term1"],
  },
  {
    command: "project branches p --host h",
    route: "v1.projects.:id.branches.$get",
    result: {
      checkout: { kind: "detached", headSha: "abcd" },
      defaultBranch: "main",
      branches: ["main"],
      remoteBranches: ["origin/main"],
      branchesTruncated: false,
      remoteBranchesTruncated: true,
    },
    expected: ["detached", "abcd", "main", "origin/main", "truncated"],
  },
  {
    command: "project paths p",
    route: "v1.projects.:id.paths.$get",
    result: {
      paths: [{ path: "src", kind: "directory", folderPath: "/extra" }],
      truncated: false,
    },
    expected: ["/extra", "src/"],
  },
  {
    command: "project files p",
    route: "v1.projects.:id.files.$get",
    result: {
      files: [{ path: "a  b\nc.ts", name: "a  b\nc.ts" }],
      truncated: true,
    },
    expected: ["a  b\\nc.ts", "truncated"],
  },
  {
    command: "project commands p --provider codex",
    route: "v1.projects.:id.commands.$get",
    result: {
      commands: [
        {
          name: "review",
          source: "skill",
          origin: "project",
          description: "Check\nthis",
          argumentHint: null,
        },
      ],
    },
    expected: ["review", "skill", "project", "Check this"],
  },
  {
    command: "machine show builder",
    route: "v1.hosts.:id.$get",
    result: host,
    expected: [
      "builder",
      "host-1",
      "disconnected",
      "removing",
      "Cleanup pending",
      "/storage",
      "step 2",
      "attempt 2",
      "bb environment cleanup env1 --recover",
      "never",
    ],
  },
  {
    command: "machine provider-cli status builder",
    route: "v1.hosts.:id.provider-clis.status.$get",
    result: {
      test: {
        displayName: "Test",
        installed: true,
        currentVersion: "1.0",
        latestVersion: "1.2",
        needsUpdate: true,
        versionUnsupported: true,
        minimumSupportedVersion: "1.1",
      },
    },
    expected: ["Test", "1.0", "1.2", "unsupported", "1.1"],
  },
  {
    command: "terminal show t",
    route: "v1.terminals.:terminalId.$get",
    result: {
      id: "t",
      title: "shell",
      hostId: "h",
      initialCwd: "/tmp",
      status: "exited",
      cols: 80,
      rows: 24,
      exitCode: 0,
      closeReason: null,
      createdAt: 0,
      updatedAt: 1,
      lastUserInputAt: null,
      threadId: null,
      environmentId: null,
    },
    expected: [
      "shell",
      "/tmp",
      "80x24",
      "exited",
      "Exit code: 0",
      "1970-01-01T00:00:00.000Z",
    ],
  },
  {
    command: "settings show",
    route: "v1.system.config.$get",
    result: config,
    expected: [
      "srv_1",
      "night",
      "showKeyboardHints",
      "timelineWindowEventBudget",
      "500",
    ],
  },
  {
    command: "settings keyboard list",
    route: "v1.system.config.$get",
    result: config,
    json: keyboard,
    expected: ["thread.new", "mod+shift+n", "linux", "disabled"],
  },
  {
    command: "settings usage",
    route: "v1.system.usage-limits.$get",
    result: {
      a: {
        status: "ok",
        planLabel: "Pro",
        windows: [{ label: "Week", usedPercent: 0, resetsAt: null }],
      },
      b: { status: "error", message: "Try again" },
      c: { status: "unauthenticated" },
    },
    expected: ["Pro", "Week", "0%", "Try again", "unauthenticated"],
  },
  {
    command: "settings version",
    route: "v1.system.version.$get",
    result: {
      currentVersion: "0.51",
      latestVersion: "0.52",
      updateAvailable: true,
      upgradeCommand: "bb update",
      isDevelopment: false,
      installKind: "npm",
      currentCommit: null,
    },
    expected: ["0.51", "0.52", "bb update"],
  },
];

describe("readable CLI inspection output", () => {
  setupCommandOutputTestEnvironment();
  it.each([
    [
      "thread history t",
      "v1.threads.:id.prompt-history.$get",
      [],
      "No prompt history",
    ],
    [
      "thread search foo",
      "v1.threads.search.$get",
      { active: emptyGroup, archived: emptyGroup },
      "No threads",
    ],
    [
      "thread tabs show t",
      "v1.threads.:id.tabs.$get",
      { revision: 2, tabs: [] },
      "No tabs",
    ],
    [
      "project files p",
      "v1.projects.:id.files.$get",
      { files: [], truncated: false },
      "No files",
    ],
    [
      "project paths p",
      "v1.projects.:id.paths.$get",
      { paths: [], truncated: false },
      "No paths",
    ],
    [
      "project commands p --provider codex",
      "v1.projects.:id.commands.$get",
      { commands: [] },
      "No commands",
    ],
    ["settings usage", "v1.system.usage-limits.$get", {}, "No usage"],
    [
      "settings version",
      "v1.system.version.$get",
      {
        currentVersion: "dev",
        latestVersion: null,
        isDevelopment: true,
        updateAvailable: false,
      },
      "unknown",
    ],
  ] as const)(
    "handles empty results for %s",
    async (command, route, result, expected) => {
      stubServerApi({ [route]: async () => result });
      await runCommand(command.split(" "), register);
      const output = collectLogLines(vi.mocked(console.log)).join("\n");
      expect(output).toContain(expected);
      expect(output).not.toMatch(/undefined|truncated|Update available/u);
    },
  );

  it("keeps history ordered and escapes terminal controls without clipping long prompts", async () => {
    const long = "x".repeat(1024);
    stubServerApi({
      "v1.threads.:id.prompt-history.$get": async () => [
        {
          id: "p2",
          createdAt: 1,
          input: [
            { type: "text", text: long + "\u001b[0m\nend", mentions: [] },
          ],
        },
        {
          id: "p1",
          createdAt: 0,
          input: [{ type: "localImage", path: "/tmp/hidden.png" }],
        },
      ],
    });
    await runCommand(["thread", "history", "t"], register);
    expect(collectLogLines(vi.mocked(console.log))).toEqual([
      "p2  1970-01-01T00:00:00.001Z  " + long + "\\u001b[0m end",
      "p1  1970-01-01T00:00:00.000Z  [image]",
    ]);
  });

  it.each(cases)(
    "$command prints a summary and preserves the full --json response",
    async (entry) => {
      stubServerApi({
        "v1.hosts.$get": async () => [host],
        [entry.route]: async () => entry.result,
      });
      const args = entry.command.split(" ");
      await runCommand([...args, "--json"], register);
      expect(vi.mocked(console.log).mock.calls).toEqual([
        [JSON.stringify("json" in entry ? entry.json : entry.result, null, 2)],
      ]);
      vi.mocked(console.log).mockClear();
      await runCommand(args, register);
      const text = collectLogLines(vi.mocked(console.log)).join("\n");
      expect(text.trim()).not.toMatch(/^(?:\{|\[)/u);
      expect(text).not.toMatch(/hidden|undefined|\[object Object\]/u);
      for (const value of entry.expected) expect(text).toContain(value);
    },
  );
});
