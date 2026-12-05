import { describe, expect, it } from "vite-plus/test";

import {
  ThreadId,
  TurnItemId,
  type OrchestrationV2TurnItem,
} from "@bb-box/agents-shared/types";
import * as DateTime from "effect/DateTime";

import {
  liveThoughtLine,
  resolveViewedImageAsset,
  resolveWorkEntryToolPresentation,
  summarizeToolGroup,
  toolGroupAction,
  toolGroupSummaryKind,
  type WorkLogPresentationEntry,
  type WorkLogToolLifecycleStatus,
  workEntryViewedImagePath,
  workEntryIndicatesToolFailure,
  workEntryDisplayIndicatesToolFailure,
} from "./presentation.js";

function commandItem(
  fields: Partial<
    Extract<OrchestrationV2TurnItem, { type: "command_execution" }>
  > = {},
): OrchestrationV2TurnItem {
  return {
    id: TurnItemId.make("command"),
    threadId: ThreadId.make("thread"),
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed",
    title: null,
    startedAt: null,
    completedAt: null,
    updatedAt: DateTime.makeUnsafe("2026-09-08T00:00:00.000Z"),
    type: "command_execution",
    input: 'rg "command not found"',
    exitCode: 0,
    ...fields,
  };
}

describe("workEntryIndicatesToolFailure", () => {
  const base = {
    id: "w1",
    createdAt: "2026-01-01T00:00:00.000Z",
    label: "Read",
  };

  it.each([
    [{ outputIndicatesFailure: true }, true],
    [{ exitCode: 2 }, true],
    [{ output: "sh: missing-command: command not found" }, true],
    [{ output: "Found 3 matches" }, false],
    [{ output: `${"x".repeat(32_768)} command not found` }, false],
    [{}, false],
  ] as const)(
    "preserves command failure state after removing displayed output: %j",
    (fields, failed) => {
      const structuredPayload = commandItem(fields);
      const entry: WorkLogPresentationEntry = {
        ...base,
        tone: "tool",
        itemType: "command_execution",
        toolLifecycleStatus: "completed",
        structuredPayload,
      };
      expect(workEntryDisplayIndicatesToolFailure(entry)).toBe(failed);
    },
  );

  it("ignores failure phrases in reasoning text", () => {
    const entry: WorkLogPresentationEntry = {
      ...base,
      label: "Thinking",
      tone: "thinking",
      itemType: "reasoning",
      toolLifecycleStatus: "completed",
      detail:
        "That exit code 2 is just from listing the deleted directory, which is expected.",
    };
    expect(workEntryIndicatesToolFailure(entry)).toBe(false);
    expect(workEntryDisplayIndicatesToolFailure(entry)).toBe(false);
  });

  it("is true for error tone", () => {
    expect(
      workEntryIndicatesToolFailure({
        ...base,
        tone: "error",
        detail: "nothing special",
      }),
    ).toBe(true);
  });

  it("is true when lifecycle says failed even if detail is empty", () => {
    expect(
      workEntryIndicatesToolFailure({
        ...base,
        tone: "tool",
        toolLifecycleStatus: "failed",
      }),
    ).toBe(true);
  });

  it("detects file-not-found style tool output with completed lifecycle", () => {
    expect(
      workEntryIndicatesToolFailure({
        ...base,
        tone: "tool",
        toolLifecycleStatus: "completed",
        detail: "File not found: C:\\foo\\nonexistent.ts",
      }),
    ).toBe(true);
  });

  it("detects glob no files and PowerShell command errors", () => {
    expect(
      workEntryIndicatesToolFailure({
        ...base,
        label: "Glob",
        tone: "tool",
        detail: "No files found",
      }),
    ).toBe(true);
    expect(
      workEntryIndicatesToolFailure({
        ...base,
        label: "Bash",
        tone: "tool",
        detail:
          "The term 'this_is_not_a_command' is not recognized as the name of a cmdlet, function, script file, or operable program.",
      }),
    ).toBe(true);
  });

  it("is false for successful completed tools", () => {
    expect(
      workEntryIndicatesToolFailure({
        ...base,
        tone: "tool",
        toolLifecycleStatus: "completed",
        detail: "Found 3 matching files",
      }),
    ).toBe(false);
  });

  it("does not treat error text in a command as rendered failure", () => {
    const entry = {
      ...base,
      label: "Ran command",
      tone: "tool",
      toolLifecycleStatus: "completed",
      command: 'rg "file not found"',
      detail: "Found 3 matches",
    } satisfies WorkLogPresentationEntry;

    expect(workEntryDisplayIndicatesToolFailure(entry)).toBe(false);

    expect(workEntryIndicatesToolFailure(entry)).toBe(true);
    expect(
      workEntryDisplayIndicatesToolFailure({
        ...entry,
        detail: "File not found",
      }),
    ).toBe(true);
  });

  it("does not run heuristics on non-tool info rows", () => {
    expect(
      workEntryIndicatesToolFailure({
        ...base,
        label: "Context compacted",
        tone: "info",
        detail: "File not found in conversation",
      }),
    ).toBe(false);
  });
});

describe("summarizeToolGroup", () => {
  const entry = (
    id: string,
    overrides: Partial<WorkLogPresentationEntry>,
  ): WorkLogPresentationEntry => ({
    id,
    createdAt: "2026-09-01T00:00:00Z",
    label: "Tool call",
    tone: "tool",
    ...overrides,
  });

  it("excludes reasoning from mixed tool counts and icons", () => {
    const thought = entry("thought", {
      itemType: "reasoning",
      tone: "thinking",
      detail: "Check the source",
    });
    const command = entry("command", {
      itemType: "command_execution",
      command: "vp test run",
    });
    expect(
      summarizeToolGroup([thought, command, { ...thought, id: "thought-2" }]),
    ).toEqual({
      summary: "Ran 1 command",
      hasFailure: false,
    });
    expect(toolGroupSummaryKind([thought, command])).toBe("command");
    expect(summarizeToolGroup([thought]).summary).toBe("Thought");
    expect(
      summarizeToolGroup([thought, { ...thought, id: "thought-2" }]).summary,
    ).toBe("Thought (×2)");
    expect(toolGroupSummaryKind([thought])).toBe("reasoning");
  });

  it("counts created threads alongside adjacent commands", () => {
    expect(
      summarizeToolGroup([
        entry("command", {
          itemType: "command_execution",
          command: "vp test run",
        }),
        entry("created", {
          itemType: "thread_created",

          label: "Created thread",
        }),
      ]).summary,
    ).toBe("Ran 1 command and created 1 thread");
  });

  it("deduplicates named sources ahead of ordinary actions", () => {
    const source = {
      key: "browser-use:chrome",
      name: "Chrome",
      kind: "integration" as const,
    };
    expect(
      summarizeToolGroup([
        entry("open", { label: "Open page", toolSource: source }),
        entry("inspect", { label: "Inspect page", toolSource: source }),
        entry("command", {
          label: "Ran command",
          itemType: "command_execution",
          command: "git status",
        }),
      ]).summary,
    ).toBe("Used Chrome integration and ran 1 command");
  });

  it.each([
    [["Foo", "Foo"], "Used Foo integration and ran 1 command"],
    [["Foo", "Bar", "Foo"], "Used Foo and Bar integrations and ran 1 command"],
  ] as const)(
    "uses the displayed source names for integration plurality: %j",
    (names, expected) => {
      expect(
        summarizeToolGroup([
          ...names.map((name, index) =>
            entry(`integration-${index}`, {
              toolSource: {
                key: `integration-${index}`,
                name,
                kind: "integration",
              },
            }),
          ),
          entry("command", {
            itemType: "command_execution",
            command: "git status",
          }),
        ]).summary,
      ).toBe(expected);
    },
  );

  it("omits the integration suffix for special browser and computer sources", () => {
    expect(
      summarizeToolGroup([
        entry("inspect", {
          label: "Inspect page",
          toolSource: { key: "browser-use", name: "Browser", kind: "browser" },
        }),
        entry("click", {
          label: "Click",
          toolSource: {
            key: "computer-use",
            name: "Computer Use",
            kind: "computer",
          },
        }),
      ]).summary,
    ).toBe("Used Browser and Computer Use");
  });

  it("names Computer Use once when native-app and fallback sources share its label", () => {
    expect(
      summarizeToolGroup([
        entry("inspect-app", {
          label: "Inspect app",
          toolSource: {
            key: "native-app:com.example.app",
            name: "Computer Use",
            kind: "computer",
          },
        }),
        entry("failed-sky", {
          label: "Restrict the breakpoint to Git actions",
          toolSource: {
            key: "computer-use",
            name: "Computer Use",
            kind: "computer",
          },
        }),
      ]).summary,
    ).toBe("Used Computer Use");
  });
});

describe("known tools", () => {
  const known = (
    toolTitle: string,
    fields: Partial<WorkLogPresentationEntry> = {},
  ): WorkLogPresentationEntry => ({
    id: toolTitle,
    createdAt: "2026-09-08T00:00:00.000Z",
    label: toolTitle,
    toolTitle,
    tone: "tool",
    itemType: "dynamic_tool",
    ...fields,
  });

  it.each([
    ["inProgress", "Asking for a secret"],
    ["completed", "Asked for a secret"],
    ["failed", "Failed to ask for a secret"],
    ["declined", "Declined to ask for a secret"],
    ["stopped", "Stopped asking for a secret"],
  ] as const)(
    "names request_secret by its %s state, with Agents' mark",
    (status, label) => {
      expect(
        resolveWorkEntryToolPresentation(
          known("request_secret", {
            toolLifecycleStatus: status as WorkLogToolLifecycleStatus,
          }),
        ),
      ).toEqual({ displayName: label, icon: "agents" });
    },
  );

  it("sums up secrets asked for, and leaves other tools to the generic renderer", () => {
    expect(
      summarizeToolGroup([
        known("request_secret", { toolLifecycleStatus: "completed" }),
        known("request_secret", {
          id: "second",
          toolLifecycleStatus: "completed",
        }),
      ]).summary,
    ).toBe("Asked for 2 secrets");
    expect(resolveWorkEntryToolPresentation(known("visual"))).toBeNull();
  });
});

describe("workEntryViewedImagePath", () => {
  const entry = {
    id: "entry-1",
    createdAt: "2026-01-01T00:00:00Z",
    label: "Read",
    tone: "tool",
  } as const;

  it("returns a single image path from supported read entries", () => {
    expect(
      workEntryViewedImagePath({
        ...entry,
        requestKind: "file-read",
        detail: " assets/a.png ",
      }),
    ).toBe("assets/a.png");
    expect(
      workEntryViewedImagePath({
        ...entry,
        itemType: "dynamic_tool",
        toolTitle: "Read file",
        detail: "C:\\workspace\\a.webp",
      }),
    ).toBe("C:\\workspace\\a.webp");
    expect(
      workEntryViewedImagePath({
        ...entry,
        itemType: "dynamic_tool",
        detail: 'Read: {"file_path":"truncated..."}',
        viewedImagePath: " /workspace/reference image.webp ",
      }),
    ).toBe("/workspace/reference image.webp");
  });

  it("rejects non-image, multi-line, and non-read details", () => {
    expect(
      workEntryViewedImagePath({
        ...entry,
        requestKind: "file-read",
        detail: "a.txt",
      }),
    ).toBeNull();
    expect(
      workEntryViewedImagePath({
        ...entry,
        requestKind: "file-read",
        detail: "a.png\nb.png",
      }),
    ).toBeNull();
    expect(workEntryViewedImagePath({ ...entry, detail: "a.png" })).toBeNull();
  });
});

describe("toolGroupAction", () => {
  it("groups legacy Claude image reads with other reads", () => {
    expect(
      toolGroupAction({
        id: "legacy-read",
        createdAt: "2026-09-01T00:00:00Z",
        label: "Tool call",
        tone: "tool",
        itemType: "dynamic_tool",
        viewedImagePath: "/workspace/reference.png",
      }),
    ).toBe("read");
  });

  it("groups Claude Read and Grep from toolName, not file contents", () => {
    expect(
      toolGroupAction({
        id: "read",
        createdAt: "2026-09-01T00:00:00Z",
        label: "Read",
        tone: "tool",
        itemType: "dynamic_tool",
        toolTitle: "Read",
        toolData: { input: { file_path: "src/env.ts" } },
        structuredPayload: {
          type: "dynamic_tool",
          toolName: "Read",
          input: { file_path: "src/env.ts" },
        } as NonNullable<WorkLogPresentationEntry["structuredPayload"]>,
      }),
    ).toBe("read");
    expect(
      toolGroupAction({
        id: "grep",
        createdAt: "2026-09-01T00:00:00Z",
        label: "Grep",
        tone: "tool",
        itemType: "dynamic_tool",
        toolTitle: "Grep",
        toolData: { input: { pattern: "TODO", path: "apps/web" } },
        structuredPayload: {
          type: "dynamic_tool",
          toolName: "Grep",
          input: { pattern: "TODO", path: "apps/web" },
        } as NonNullable<WorkLogPresentationEntry["structuredPayload"]>,
      }),
    ).toBe("code-search");
  });
});

describe("resolveViewedImageAsset", () => {
  const threadId = ThreadId.make("thread-1");

  it("serves attachment paths in place like any other host path", () => {
    const path =
      "/Users/demo/.agents/dev/attachments/11111111-1111-4111-8111-111111111111.png";
    expect(
      resolveViewedImageAsset(path, { threadId, workspaceRoot: "/workspace" }),
    ).toEqual({
      resource: { _tag: "media-file", threadId, path },
      alt: "11111111-1111-4111-8111-111111111111.png",
      srcFragment: "",
    });
  });

  it("normalizes workspace image sources", () => {
    expect(
      resolveViewedImageAsset("screens/logo.svg?v=2#mark", {
        threadId,
        workspaceRoot: "/workspace",
      }),
    ).toEqual({
      resource: {
        _tag: "media-file",
        threadId,
        path: "/workspace/screens/logo.svg",
      },
      alt: "logo.svg",
      srcFragment: "#mark",
    });
    expect(
      resolveViewedImageAsset("https://example.com/logo.png", { threadId }),
    ).toBeNull();
  });
});

describe("liveThoughtLine", () => {
  it("keeps the first sentence, including a closing quote", () => {
    expect(
      liveThoughtLine(
        'Found the cause: the repo has no commits, so `git worktree add` fails with "invalid reference: main." Now checking the UI.',
      ),
    ).toBe(
      'Found the cause: the repo has no commits, so git worktree add fails with "invalid reference: main."',
    );
  });

  it("does not cut at dots inside file names or long dashes", () => {
    expect(
      liveThoughtLine(
        "I read ThreadLaunchService.ts \u2014 it skips the fetch. Next step.",
      ),
    ).toBe("I read ThreadLaunchService.ts \u2014 it skips the fetch.");
  });

  it("uses a bold-only opening line as the whole line", () => {
    expect(
      liveThoughtLine(
        "**Narrowing dispatch files**\n\nI should check the adapter. Then more.",
      ),
    ).toBe("Narrowing dispatch files");
    expect(
      liveThoughtLine(
        "**Narrowing dispatch files**\r\n\r\nI should check the adapter.",
      ),
    ).toBe("Narrowing dispatch files");
  });

  it("returns unpunctuated text whole and flattens markdown", () => {
    expect(
      liveThoughtLine("- Checking [the docs](https://x.dev) for **limits**"),
    ).toBe("Checking the docs for limits");
    expect(
      liveThoughtLine("This is *really* ~~not~~ _fine_ in snake_case_names."),
    ).toBe("This is really not fine in snake_case_names.");
    expect(liveThoughtLine("   ")).toBe("");
  });
});
