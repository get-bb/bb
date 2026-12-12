import { describe, expect, it } from "vitest";
import type {
  TimelineActivityIntent,
  TimelineCommandWorkRow,
  TimelineFileChangeWorkRow,
  TimelineFileReadWorkRow,
  TimelineParentChange,
  TimelineRowBase,
  TimelineRowStatus,
  TimelineSystemRow,
  TimelineWebFetchWorkRow,
  TimelineWebSearchWorkRow,
} from "@bb/server-contract";
import {
  buildTimelineActivityIntentTitles,
  buildTimelineRowTitle,
  type BuildTimelineRowTitleOptions,
  type TimelineViewWorkRow,
} from "../src/index.js";
import type { TimelineWorkSummaryRow } from "../src/timeline-view.js";

const DEFAULT_OPTIONS: BuildTimelineRowTitleOptions = {
  summaryStyle: "bundle",
  workStyle: "default",
};

describe("the title of a call that went on as a background script", () => {
  type CallRow = Extract<TimelineViewWorkRow, { workKind: "delegation" }>;

  function callRow(backgroundScript: CallRow["backgroundScript"]): CallRow {
    return {
      id: "call-1",
      threadId: "thread-1",
      turnId: "turn-1",
      sourceSeqStart: 1,
      sourceSeqEnd: 2,
      startedAt: 1_000,
      createdAt: 1_000,
      kind: "work",
      workKind: "delegation",
      status: "completed",
      callId: "call-1",
      toolName: "codemode",
      childRef: null,
      background: false,
      subagentType: null,
      description: null,
      toolArgs: { code: "await tools.bash({})" },
      output: "Script still running",
      completedAt: 1_400,
      backgroundScript,
      childRows: [],
      presentation: {
        label: { pending: "Running script:", completed: "Ran script:" },
        icon: { glyph: "Code" },
        title: "Running the integration suite",
      },
    };
  }

  function text(row: TimelineViewWorkRow): string {
    return buildTimelineRowTitle(row, DEFAULT_OPTIONS)
      .segments.map((part) => part.text)
      .join(" ");
  }

  it("reads as running in the background, with the time since the call began, while the script runs", () => {
    const title = buildTimelineRowTitle(
      callRow({
        itemId: "job-1",
        jobId: "j_1",
        status: "pending",
        completedAt: null,
      }),
      DEFAULT_OPTIONS,
    );
    expect(title.segments).toMatchObject([
      { text: "Running in background:", shimmer: true },
      { text: "Running the integration suite" },
    ]);
    expect(title.decorations).toEqual([
      { kind: "duration", startedAt: 1_000, completedAt: null, em: false },
    ]);
  });

  it("reads as the call would have, with the script's own end, once the script ended", () => {
    const done = callRow({
      itemId: "job-1",
      jobId: "j_1",
      status: "completed",
      completedAt: 152_000,
    });
    expect(text(done)).toBe("Ran script: Running the integration suite");
    expect(
      buildTimelineRowTitle(done, DEFAULT_OPTIONS).decorations,
    ).toMatchObject([
      { kind: "duration", startedAt: 1_000, completedAt: 152_000 },
    ]);

    const failed = callRow({
      itemId: "job-1",
      jobId: "j_1",
      status: "error",
      completedAt: 152_000,
    });
    expect(
      buildTimelineRowTitle(failed, DEFAULT_OPTIONS).decorations,
    ).toMatchObject([{ kind: "status", status: "error", durationMs: 151_000 }]);
  });

  it("names the script by its presenter's label when the presenter gives no title", () => {
    const labelled = (status: "pending" | "completed"): CallRow => ({
      ...callRow({
        itemId: "job-1",
        jobId: "j_1",
        status,
        completedAt: status === "pending" ? null : 152_000,
      }),
      presentation: {
        label: {
          pending: "Running the integration suite",
          completed: "Running the integration suite",
        },
        icon: { glyph: "Code" },
      },
    });
    expect(text(labelled("pending"))).toBe(
      "Running in background: Running the integration suite",
    );
    expect(text(labelled("completed"))).toBe("Running the integration suite");
  });

  it("reads as any other call when there is no background script", () => {
    expect(text(callRow(null))).toBe(
      "Ran script: Running the integration suite",
    );
  });
});

interface ParentChangeSystemRowArgs {
  parentChange: TimelineParentChange;
  status?: TimelineRowStatus;
  threadName?: string;
  threadId?: string;
}

const PARENT_CHANGE_VERB: Record<TimelineParentChange["action"], string> = {
  assign: "assigned to",
  release: "released from",
  transfer: "transferred to",
};

function parentChangeFlatTitle(
  parentChange: TimelineParentChange,
  threadName: string,
): string {
  const verb = PARENT_CHANGE_VERB[parentChange.action];
  const parentTitle =
    parentChange.action === "release"
      ? parentChange.previousParentThreadTitle
      : parentChange.nextParentThreadTitle;
  const parent =
    parentTitle !== null && parentTitle.trim().length > 0
      ? parentTitle.trim()
      : "parent";
  return `${threadName} ${verb} ${parent}`;
}

function baseRow(id: string): TimelineRowBase {
  return {
    id,
    threadId: "thread-1",
    turnId: "turn-1",
    sourceSeqStart: 1,
    sourceSeqEnd: 1,
    startedAt: 1,
    createdAt: 1,
  };
}

function commandRow(): TimelineCommandWorkRow {
  return {
    ...baseRow("command-1"),
    kind: "work",
    workKind: "command",
    status: "completed",
    callId: "call-1",
    command: "pnpm exec turbo run test --filter=@bb/app",
    cwd: null,
    description: null,
    source: null,
    output: "",
    exitCode: 0,
    completedAt: 2_101,
    approvalStatus: null,
    activityIntents: [],
  };
}

function fileReadRow(path: string): TimelineFileReadWorkRow {
  return {
    ...baseRow("file-read-1"),
    kind: "work",
    workKind: "file-read",
    status: "completed",
    callId: "file-read-call-1",
    path,
    cmd: null,
    completedAt: 2_101,
  };
}

function readIntent(path: string): TimelineActivityIntent {
  return {
    type: "read",
    command: `cat ${path}`,
    name: path.split("/").pop() ?? path,
    path,
  };
}

function searchIntent(query: string, path: string): TimelineActivityIntent {
  return {
    type: "search",
    command: `rg ${query} ${path}`,
    query,
    path,
  };
}

function deletedFileRow(): TimelineFileChangeWorkRow {
  return {
    ...baseRow("file-1"),
    kind: "work",
    workKind: "file-change",
    status: "completed",
    callId: "file-call-1",
    change: {
      path: "docs/react-perf-audit.md",
      kind: "delete",
      movePath: null,
      diff: "-line 1\n-line 2",
      diffStats: {
        added: 0,
        removed: 2,
      },
    },
    stdout: null,
    stderr: null,
    approvalStatus: null,
  };
}

function createdFileRow(): TimelineFileChangeWorkRow {
  return {
    ...baseRow("file-created-1"),
    kind: "work",
    workKind: "file-change",
    status: "completed",
    callId: "file-call-2",
    change: {
      path: "src/new-file.ts",
      kind: "add",
      movePath: null,
      diff: "first\nsecond\n",
      diffStats: {
        added: 2,
        removed: 0,
      },
    },
    stdout: null,
    stderr: null,
    approvalStatus: null,
  };
}

function editedFileRow(): TimelineFileChangeWorkRow {
  return {
    ...baseRow("file-edited-1"),
    kind: "work",
    workKind: "file-change",
    status: "completed",
    callId: "file-call-3",
    change: {
      path: "src/existing-file.ts",
      kind: "update",
      movePath: null,
      diff: "-before\n+after",
      diffStats: {
        added: 1,
        removed: 1,
      },
    },
    stdout: null,
    stderr: null,
    approvalStatus: null,
  };
}

function webSearchRow(): TimelineWebSearchWorkRow {
  return {
    ...baseRow("web-search-1"),
    kind: "work",
    workKind: "web-search",
    status: "completed",
    callId: "web-search-call-1",
    queries: ["timeline renderer"],
    completedAt: null,
  };
}

function webFetchRow(): TimelineWebFetchWorkRow {
  return {
    ...baseRow("web-fetch-1"),
    kind: "work",
    workKind: "web-fetch",
    status: "completed",
    callId: "web-fetch-call-1",
    url: "https://example.com/thread-view",
    prompt: null,
    pattern: null,
    completedAt: null,
  };
}

function parentChangeSystemRow({
  parentChange,
  status = "completed",
  threadName = "Worker 3",
  threadId,
}: ParentChangeSystemRowArgs): TimelineSystemRow {
  const base = baseRow(`system-parent-${parentChange.action}`);
  return {
    ...base,
    ...(threadId !== undefined ? { threadId } : {}),
    kind: "system",
    systemKind: "operation",
    operationKind: "parent-change",
    parentChange,
    title: parentChangeFlatTitle(parentChange, threadName),
    detail: null,
    status,
    completedAt: 1,
  };
}

function workSummaryRow(
  children: TimelineViewWorkRow[],
  kind: TimelineWorkSummaryRow["kind"] = "step-summary",
): TimelineWorkSummaryRow {
  return {
    ...baseRow("summary-1"),
    kind,
    status: "completed",
    label: null,
    children,
  };
}

describe("buildTimelineRowTitle", () => {
  it.each([
    {
      action: "assign",
      parentChange: {
        action: "assign" as const,
        previousParentThreadId: null,
        previousParentThreadTitle: null,
        nextParentThreadId: "thr_next",
        nextParentThreadTitle: "Frontend Parent",
      },
      expectedPlain: "Worker 3 assigned to Frontend Parent",
      expectedSegments: ["Worker 3", "assigned to", "Frontend Parent"],
      expectedParentLinkThreadId: "thr_next",
    },
    {
      action: "release",
      parentChange: {
        action: "release" as const,
        previousParentThreadId: "thr_prev",
        previousParentThreadTitle: "Frontend Parent",
        nextParentThreadId: null,
        nextParentThreadTitle: null,
      },
      expectedPlain: "Worker 3 released from Frontend Parent",
      expectedSegments: ["Worker 3", "released from", "Frontend Parent"],
      expectedParentLinkThreadId: "thr_prev",
    },
    {
      action: "transfer",
      parentChange: {
        action: "transfer" as const,
        previousParentThreadId: "thr_prev",
        previousParentThreadTitle: "Frontend Parent",
        nextParentThreadId: "thr_next",
        nextParentThreadTitle: "Backend Parent",
      },
      expectedPlain: "Worker 3 transferred to Backend Parent",
      expectedSegments: ["Worker 3", "transferred to", "Backend Parent"],
      expectedParentLinkThreadId: "thr_next",
    },
  ] satisfies Array<{
    action: TimelineParentChange["action"];
    parentChange: TimelineParentChange;
    expectedPlain: string;
    expectedSegments: string[];
    expectedParentLinkThreadId: string;
  }>)(
    "renders parent change action $action as [thread] verb [parent]",
    ({
      parentChange,
      expectedPlain,
      expectedSegments,
      expectedParentLinkThreadId,
    }) => {
      const title = buildTimelineRowTitle(
        parentChangeSystemRow({ parentChange }),
        DEFAULT_OPTIONS,
      );

      expect(title.plain).toBe(expectedPlain);
      expect(title.segments.map((s) => s.text)).toEqual(expectedSegments);

      const threadSegment = title.segments[0];
      expect(threadSegment?.em).toBe(true);
      expect(threadSegment?.link).toEqual({
        kind: "thread",
        threadId: "thread-1",
      });

      expect(title.segments[1]?.link).toBeUndefined();
      expect(title.segments[1]?.accent).toBe("muted");

      const parentSegment = title.segments[2];
      expect(parentSegment?.em).toBe(true);
      expect(parentSegment?.link).toEqual({
        kind: "thread",
        threadId: expectedParentLinkThreadId,
      });
    },
  );

  it("renders the thread name unlinked when the row carries no thread id", () => {
    const title = buildTimelineRowTitle(
      parentChangeSystemRow({
        threadId: "",
        threadName: "Worker 3",
        parentChange: {
          action: "assign",
          previousParentThreadId: null,
          previousParentThreadTitle: null,
          nextParentThreadId: "thr_next",
          nextParentThreadTitle: "Frontend Parent",
        },
      }),
      DEFAULT_OPTIONS,
    );

    expect(title.plain).toBe("Worker 3 assigned to Frontend Parent");
    expect(title.segments[0]?.text).toBe("Worker 3");
    expect(title.segments[0]?.em).toBe(true);
    expect(title.segments[0]?.link).toBeUndefined();
  });

  it.each([
    {
      action: "assign",
      threadName: "Cleanup assigned to Sam",
      parentChange: {
        action: "assign" as const,
        previousParentThreadId: null,
        previousParentThreadTitle: null,
        nextParentThreadId: "thr_next",
        nextParentThreadTitle: "Frontend Parent",
      },
      expectedSegments: [
        "Cleanup assigned to Sam",
        "assigned to",
        "Frontend Parent",
      ],
    },
    {
      action: "release",
      threadName: "Cleanup released from Sam",
      parentChange: {
        action: "release" as const,
        previousParentThreadId: "thr_prev",
        previousParentThreadTitle: "Frontend Parent",
        nextParentThreadId: null,
        nextParentThreadTitle: null,
      },
      expectedSegments: [
        "Cleanup released from Sam",
        "released from",
        "Frontend Parent",
      ],
    },
    {
      action: "transfer",
      threadName: "Cleanup transferred to Sam",
      parentChange: {
        action: "transfer" as const,
        previousParentThreadId: "thr_prev",
        previousParentThreadTitle: "Frontend Parent",
        nextParentThreadId: "thr_next",
        nextParentThreadTitle: "Backend Parent",
      },
      expectedSegments: [
        "Cleanup transferred to Sam",
        "transferred to",
        "Backend Parent",
      ],
    },
  ] satisfies Array<{
    action: TimelineParentChange["action"];
    expectedSegments: string[];
    parentChange: TimelineParentChange;
    threadName: string;
  }>)(
    "preserves parent-change thread names containing the $action verb phrase",
    ({ expectedSegments, parentChange, threadName }) => {
      const title = buildTimelineRowTitle(
        parentChangeSystemRow({ parentChange, threadName }),
        DEFAULT_OPTIONS,
      );

      expect(title.segments.map((s) => s.text)).toEqual(expectedSegments);
      expect(title.segments[0]?.link).toEqual({
        kind: "thread",
        threadId: "thread-1",
      });
    },
  );

  it("falls back to an unlinked 'parent' segment when the parent title is null", () => {
    const title = buildTimelineRowTitle(
      parentChangeSystemRow({
        threadName: "Worker 3",
        parentChange: {
          action: "assign",
          previousParentThreadId: null,
          previousParentThreadTitle: null,
          nextParentThreadId: null,
          nextParentThreadTitle: null,
        },
      }),
      DEFAULT_OPTIONS,
    );

    expect(title.plain).toBe("Worker 3 assigned to parent");
    expect(title.segments.map((s) => s.text)).toEqual([
      "Worker 3",
      "assigned to",
      "parent",
    ]);
    expect(title.segments[2]?.link).toBeUndefined();
  });

  it("links the parent by id when the parent title is null but the id is present", () => {
    const title = buildTimelineRowTitle(
      parentChangeSystemRow({
        threadName: "Worker 3",
        parentChange: {
          action: "assign",
          previousParentThreadId: null,
          previousParentThreadTitle: null,
          nextParentThreadId: "thr_xyz",
          nextParentThreadTitle: null,
        },
      }),
      DEFAULT_OPTIONS,
    );

    expect(title.segments[2]?.text).toBe("thr_xyz");
    expect(title.segments[2]?.link).toEqual({
      kind: "thread",
      threadId: "thr_xyz",
    });
  });

  it("declares an open-file-diff action on file-change titles using the canonical path", () => {
    const editTitle = buildTimelineRowTitle(editedFileRow(), DEFAULT_OPTIONS);
    expect(editTitle.action).toEqual({
      kind: "open-file-diff",
      path: "src/existing-file.ts",
    });

    const createTitle = buildTimelineRowTitle(
      createdFileRow(),
      DEFAULT_OPTIONS,
    );
    expect(createTitle.action).toEqual({
      kind: "open-file-diff",
      path: "src/new-file.ts",
    });
  });

  it("uses the rename destination as the open-file-diff path", () => {
    const renamedRow: TimelineFileChangeWorkRow = {
      ...editedFileRow(),
      change: {
        path: "src/old-name.ts",
        kind: "update",
        movePath: "src/new-name.ts",
        diff: "-before\n+after",
        diffStats: {
          added: 1,
          removed: 1,
        },
      },
    };

    const title = buildTimelineRowTitle(renamedRow, DEFAULT_OPTIONS);

    expect(title.action).toEqual({
      kind: "open-file-diff",
      path: "src/new-name.ts",
    });
  });

  it("opens files outside the workspace as local files instead of diffs", () => {
    const outsideRow: TimelineFileChangeWorkRow = {
      ...editedFileRow(),
      change: {
        ...editedFileRow().change,
        path: "/Users/me/.bb/thread-storage/thr_1/notes.md",
      },
    };

    expect(buildTimelineRowTitle(outsideRow, DEFAULT_OPTIONS).action).toEqual({
      kind: "open-local-file",
      path: "/Users/me/.bb/thread-storage/thr_1/notes.md",
    });
  });

  it("can render step summaries as bundle titles or muted background summaries", () => {
    const row = workSummaryRow([webSearchRow(), webFetchRow()]);

    const bundleTitle = buildTimelineRowTitle(row, DEFAULT_OPTIONS);
    const backgroundTitle = buildTimelineRowTitle(row, {
      summaryStyle: "background",
      workStyle: "default",
    });

    expect(bundleTitle.plain).toBe("Researched 1 search query, 1 web page");
    expect(bundleTitle.segments[0]?.text).toBe("Researched");
    expect(bundleTitle.segments[1]?.text).toBe("1 search query, 1 web page");
    expect(backgroundTitle.plain).toBe("Researched 1 search query, 1 web page");
    expect(backgroundTitle.segments).toEqual([
      {
        text: "Researched 1 search query, 1 web page",
        em: false,
        shimmer: false,
        truncate: true,
      },
    ]);
    expect(backgroundTitle.tone).toBe("summary");
  });

  it("summarizes file changes by action", () => {
    const title = buildTimelineRowTitle(
      workSummaryRow([createdFileRow(), deletedFileRow(), editedFileRow()]),
      DEFAULT_OPTIONS,
    );

    expect(title.plain).toBe("Edited 3 files");
  });

  it("does not relabel completed summaries as active", () => {
    const title = buildTimelineRowTitle(workSummaryRow([webSearchRow()]), {
      summaryStyle: "bundle",
      workStyle: "default",
    });

    expect(title.plain).toBe("Researched 1 search query");
    expect(title.segments.every((s) => !s.shimmer)).toBe(true);
  });

  it("keeps non-success summary status visible without destructive tone", () => {
    const row = {
      ...workSummaryRow([
        {
          ...commandRow(),
          status: "error",
        },
      ]),
      status: "error",
    } satisfies TimelineWorkSummaryRow;

    const title = buildTimelineRowTitle(row, {
      summaryStyle: "background",
      workStyle: "default",
    });

    expect(title.plain).toBe("Ran 1 command (1 error)");
    expect(title.decorations).toEqual([
      { kind: "summary-status", errorCount: 1, interruptedCount: 0 },
    ]);
    expect(title.tone).toBe("summary");
  });

  it("counts errors and interruptions inside nested folds", () => {
    const inner = {
      ...workSummaryRow(
        [
          { ...commandRow(), id: "inner-error-1", status: "error" },
          { ...commandRow(), id: "inner-error-2", status: "error" },
          { ...commandRow(), id: "inner-interrupted", status: "interrupted" },
        ],
        "bundle-summary",
      ),
      id: "inner",
      status: "error",
    } satisfies TimelineWorkSummaryRow;
    const outer = {
      ...workSummaryRow([]),
      children: [
        inner,
        { ...commandRow(), id: "outer-error", status: "error" },
      ],
      status: "error",
    } satisfies TimelineWorkSummaryRow;

    const title = buildTimelineRowTitle(outer, DEFAULT_OPTIONS);

    expect(title.decorations).toEqual([
      { kind: "summary-status", errorCount: 3, interruptedCount: 1 },
    ]);
  });

  it("uses semantic active wording for mixed bundle summaries", () => {
    const row = {
      ...workSummaryRow(
        [
          {
            ...fileReadRow("/repo/src/app.ts"),
            status: "pending",
          },
          {
            ...commandRow(),
            status: "pending",
          },
        ],
        "bundle-summary",
      ),
      status: "pending",
    } satisfies TimelineWorkSummaryRow;
    const title = buildTimelineRowTitle(row, {
      summaryStyle: "bundle",
      workStyle: "default",
      isActiveLatestBundle: true,
    });

    expect(title.plain).toBe("Exploring 1 file, running 1 command");
    expect(title.segments.some((s) => s.shimmer)).toBe(true);
  });

  it("builds compact exploration intent titles with read de-duping", () => {
    const row = {
      ...commandRow(),
      activityIntents: [
        readIntent("src/app.ts"),
        readIntent("src/app.ts"),
        searchIntent("TODO", "src"),
      ],
    } satisfies TimelineCommandWorkRow;

    const titles = buildTimelineActivityIntentTitles(row);

    expect(titles.map((entry) => entry.title.plain)).toEqual([
      "Read src/app.ts",
      "Searched for TODO in src",
    ]);
    expect(titles[0]?.title.segments[0]?.text).toBe("Read");
    expect(titles[0]?.title.segments[1]?.text).toBe("app.ts");
    expect(
      titles.every((entry) => entry.title.segments.every((s) => !s.em)),
    ).toBe(true);
  });

  it("titles a described command with only its description outside approval states", () => {
    const presentation = {
      label: { pending: "Running command", completed: "Ran command" },
      icon: { glyph: "Terminal" },
      title: "pnpm exec turbo run test --filter=@bb/app",
    };
    const describedRow = (
      overrides: Partial<TimelineCommandWorkRow>,
    ): TimelineCommandWorkRow => ({
      ...commandRow(),
      startedAt: 100,
      description: "Run the app tests",
      presentation,
      ...overrides,
    });

    const cases: [Partial<TimelineCommandWorkRow>, string][] = [
      [{}, "Run the app tests (2s)"],
      [
        { status: "pending", completedAt: null, exitCode: null },
        "Run the app tests",
      ],
      [{ status: "error", exitCode: 127 }, "Run the app tests (2s, error)"],
      [
        { status: "interrupted", exitCode: null },
        "Run the app tests (2s, interrupted)",
      ],
      [
        {
          status: "pending",
          approvalStatus: "waiting_for_approval",
          completedAt: null,
          exitCode: null,
        },
        "Waiting for approval to run pnpm exec turbo run test --filter=@bb/app",
      ],
      [
        { status: "interrupted", approvalStatus: "denied", exitCode: null },
        "Permission denied: pnpm exec turbo run test --filter=@bb/app (2s)",
      ],
      [
        { description: null },
        "Ran pnpm exec turbo run test --filter=@bb/app (2s)",
      ],
      [
        { activityIntents: [searchIntent("TODO", "src")] },
        "Searched for TODO in src",
      ],
    ];
    for (const [overrides, expected] of cases) {
      expect(
        buildTimelineRowTitle(describedRow(overrides), DEFAULT_OPTIONS).plain,
      ).toBe(expected);
    }
    expect(
      buildTimelineRowTitle(
        describedRow({ status: "pending", completedAt: null, exitCode: null }),
        DEFAULT_OPTIONS,
      ).segments,
    ).toEqual([
      expect.objectContaining({ text: "Run the app tests", shimmer: true }),
    ]);
  });
});

type QuestionViewRow = Extract<TimelineViewWorkRow, { workKind: "question" }>;

function questionRow(args: {
  lifecycle: QuestionViewRow["lifecycle"];
  questions: QuestionViewRow["questions"];
  answers?: QuestionViewRow["answers"];
}): QuestionViewRow {
  return {
    ...baseRow("question-1"),
    kind: "work",
    workKind: "question",
    status: "pending",
    interactionId: "pi-1",
    lifecycle: args.lifecycle,
    questions: args.questions,
    answers: args.answers ?? null,
    statusReason: null,
  };
}

const branchQuestion = {
  id: "branch",
  prompt: "Which branch should I update?",
  shortLabel: "Branch",
  multiSelect: false,
  allowFreeText: true,
  required: true,
  options: [
    { value: "main", label: "main" },
    { value: "release", label: "release/1.0" },
  ],
};

const testsQuestion = {
  id: "tests",
  prompt: "Should I run the tests?",
  shortLabel: "Tests",
  multiSelect: false,
  allowFreeText: true,
  required: true,
  options: [
    { value: "yes", label: "Yes" },
    { value: "no", label: "No" },
  ],
};

describe("buildTimelineRowTitle question rows", () => {
  it("appends the chosen answer for a single answered question", () => {
    const title = buildTimelineRowTitle(
      questionRow({
        lifecycle: "answered",
        questions: [branchQuestion],
        answers: { branch: { selected: ["main"] } },
      }),
      DEFAULT_OPTIONS,
    );

    expect(title.plain).toBe("Answered Which branch should I update? — main");
  });

  it("summarizes the count for multiple questions instead of only the first", () => {
    const pending = buildTimelineRowTitle(
      questionRow({
        lifecycle: "pending",
        questions: [branchQuestion, testsQuestion],
      }),
      DEFAULT_OPTIONS,
    );

    expect(pending.plain).toBe("Waiting for answers to 2 questions");
    expect(pending.plain).not.toContain("Which branch");

    const answered = buildTimelineRowTitle(
      questionRow({
        lifecycle: "answered",
        questions: [branchQuestion, testsQuestion],
        answers: {
          branch: { selected: ["main"] },
          tests: { selected: ["yes"] },
        },
      }),
      DEFAULT_OPTIONS,
    );

    expect(answered.plain).toBe("Answered 2 questions");
  });
});

describe("buildTimelineRowTitle reasoning rows", () => {
  it("uses the latest thinking heading while pending and falls back to Thinking… when empty", () => {
    const pendingWithHeading = buildTimelineRowTitle(
      {
        ...baseRow("reasoning-1"),
        kind: "system",
        systemKind: "operation",
        operationKind: "reasoning",
        title: "Thinking",
        detail: "**Step one**\n\nDetails.\n\n**Step two**\n\nMore details.",
        status: "pending",
        completedAt: null,
      },
      DEFAULT_OPTIONS,
    );
    expect(pendingWithHeading.plain).toBe("Step two");

    const pendingEmpty = buildTimelineRowTitle(
      {
        ...baseRow("reasoning-2"),
        kind: "system",
        systemKind: "operation",
        operationKind: "reasoning",
        title: "Thinking",
        detail: null,
        status: "pending",
        completedAt: null,
      },
      DEFAULT_OPTIONS,
    );
    expect(pendingEmpty.plain).toBe("Thinking…");

    const completed = buildTimelineRowTitle(
      {
        ...baseRow("reasoning-3"),
        kind: "system",
        systemKind: "operation",
        operationKind: "reasoning",
        title: "Thought",
        detail: "**Step two**",
        status: "completed",
        startedAt: 1_000,
        completedAt: 4_000,
      },
      DEFAULT_OPTIONS,
    );
    expect(completed.plain).toBe("Thought (3s)");
  });
});
