import path from "node:path";
import { pendingInteractionPayloadSchema } from "@bb/domain";
import { describe, expect, it } from "vitest";
import { GROK_ACP_DIALECT } from "./dialect.js";
import {
  acpSessionGrantKey,
  buildAcpApprovalDecisions,
  buildAcpPermissionInteractionPayload,
} from "./interactions.js";
import type { AcpToolCallUpdateEvent } from "./wire.js";

const allowDenyOptions = [
  { kind: "allow_once" },
  { kind: "reject_once" },
] as const;

describe("buildAcpPermissionInteractionPayload", () => {
  it("uses the tool call command when present", () => {
    const payload = buildAcpPermissionInteractionPayload({
      toolCall: {
        toolCallId: "call-1",
        title: "Run command",
        kind: "execute",
        rawInput: { command: "git status" },
      },
      options: allowDenyOptions,
    });

    expect(payload).toMatchObject({
      kind: "approval",
      subject: {
        kind: "command",
        itemId: "call-1",
        command: "git status",
        actions: [{ type: "unknown", command: "git status" }],
      },
    });
  });

  it("asks as tool_use with the kind's presentation and the title as the headline", () => {
    const payload = buildAcpPermissionInteractionPayload({
      toolCall: { toolCallId: "call-2", title: "Fetch docs", kind: "fetch" },
      options: allowDenyOptions,
    });

    expect(payload).toMatchObject({
      subject: {
        kind: "tool_use",
        itemId: "call-2",
        tool: "fetch",
        presentation: {
          label: { pending: "Fetching", completed: "Fetched" },
          icon: { glyph: "Globe" },
          title: "Fetch docs",
        },
      },
    });
  });

  it("keeps a Grok Build sub-agent's delegation reading when it asks, like its row", () => {
    const fromStarted = buildAcpPermissionInteractionPayload({
      toolCall: {
        toolCallId: "call-sub-2",
        kind: "other",
        startedToolCall: {
          sessionUpdate: "tool_call",
          toolCallId: "call-sub-2",
          title: "Task: Subagent task",
          kind: "other",
          rawInput: {},
          _meta: { "x.ai/tool": { name: "spawn_subagent" } },
        },
      },
      options: allowDenyOptions,
      classifyToolCall: GROK_ACP_DIALECT.classifyToolCall,
    });
    expect(fromStarted).toMatchObject({
      subject: {
        kind: "tool_use",
        itemId: "call-sub-2",
        presentation: {
          label: {
            pending: "Running subagent",
            completed: "Subagent finished",
          },
        },
      },
    });
  });

  it("names the core kind when the call maps to one", () => {
    const payload = buildAcpPermissionInteractionPayload({
      toolCall: {
        toolCallId: "call-3",
        title: "Read File",
        kind: "read",
        locations: [{ path: "/etc/hosts" }],
      },
      options: allowDenyOptions,
    });

    expect(payload).toMatchObject({
      subject: {
        kind: "tool_use",
        tool: "read",
        presentation: {
          label: { pending: "Reading file", completed: "Read file" },
          title: "hosts",
        },
      },
    });
  });

  it("asks to read an image as a file read, since the image row carries no label", () => {
    const payload = buildAcpPermissionInteractionPayload({
      toolCall: {
        toolCallId: "call-image",
        title: "File ../../../tmp/shot.png",
        kind: "read",
        locations: [{ path: "/tmp/shot.png" }],
      },
      options: allowDenyOptions,
    });

    expect(payload).toMatchObject({
      subject: {
        kind: "tool_use",
        tool: "read",
        presentation: {
          label: { pending: "Reading file", completed: "Read file" },
          icon: { glyph: "FileText" },
          title: "shot.png",
        },
      },
    });
  });

  it("asks as the bound bb tool with its definition's presentation", () => {
    const payload = buildAcpPermissionInteractionPayload({
      toolCall: {
        toolCallId: "call-mcp",
        title: "MCP: tool",
        kind: "other",
        injectedTool: {
          name: "ask_user_question",
          presentation: {
            label: { pending: "Asking a question", completed: "Asked" },
            icon: { glyph: "MessageQuestion" },
          },
        },
      },
      options: allowDenyOptions,
    });

    expect(payload).toMatchObject({
      subject: {
        kind: "tool_use",
        tool: "ask_user_question",
        presentation: { label: { pending: "Asking a question" } },
      },
    });
  });

  it("still yields a grantable subject for a tool call with no descriptive fields", () => {
    const payload = buildAcpPermissionInteractionPayload({
      toolCall: { toolCallId: "call-4" },
      options: allowDenyOptions,
    });

    if (payload.kind !== "approval") {
      throw new Error("Expected an approval payload");
    }
    expect(payload.subject).toEqual({
      kind: "tool_use",
      itemId: "call-4",
      tool: "tool",
      presentation: {
        label: { pending: "Running tool", completed: "Ran tool" },
        icon: { glyph: "Toolbox" },
      },
    });
    expect(payload.availableDecisions.length).toBeGreaterThan(0);
  });

  it("takes the headline from the in-flight call when the permission itself has no title", () => {
    const payload = buildAcpPermissionInteractionPayload({
      toolCall: {
        toolCallId: "call-5",
        kind: "other",
        startedToolCall: {
          sessionUpdate: "tool_call",
          toolCallId: "call-5",
          title: "Search the web",
          kind: "other",
        },
      },
      options: allowDenyOptions,
    });

    expect(payload).toMatchObject({
      subject: {
        kind: "tool_use",
        tool: "other",
        presentation: { title: "Search the web" },
      },
    });
  });

  it("still yields a grantable subject when the request carries no tool call at all", () => {
    const payload = buildAcpPermissionInteractionPayload({
      toolCall: undefined,
      options: allowDenyOptions,
    });

    if (payload.kind !== "approval") {
      throw new Error("Expected an approval payload");
    }
    expect(payload.subject).toEqual({
      kind: "tool_use",
      itemId: "acp-permission",
      tool: "tool",
      presentation: {
        label: { pending: "Running tool", completed: "Ran tool" },
        icon: { glyph: "Toolbox" },
        title: "ACP permission request",
      },
    });
    expect(payload.availableDecisions).toEqual(["allow_once", "deny"]);
  });
});

describe("buildAcpApprovalDecisions", () => {
  it("maps the full ACP option vocabulary onto canonical decisions", () => {
    expect(
      buildAcpApprovalDecisions([
        { kind: "allow_once" },
        { kind: "allow_always" },
        { kind: "reject_once" },
        { kind: "reject_always" },
      ]),
    ).toEqual(["allow_once", "allow_for_session", "deny"]);
  });

  it("never returns an empty decision list", () => {
    expect(buildAcpApprovalDecisions([])).toEqual(["deny"]);
  });
});

describe("buildAcpPermissionInteractionPayload file-change subjects", () => {
  it("shows distinct paths without changing the scope, session key or decisions", () => {
    const payload = buildAcpPermissionInteractionPayload({
      toolCall: {
        toolCallId: "delete",
        kind: "delete",
        content: [{ type: "diff", path: "a", oldText: "q", newText: "" }],
        locations: [{ path: "a" }],
        rawInput: { filepath: "b" },
      },
      options: [...allowDenyOptions, { kind: "allow_always" }],
    });
    const subject = {
      kind: "file_change",
      writeScope: "a",
      sessionGrant: null,
    };
    const parsed = pendingInteractionPayloadSchema.parse(payload);
    expect(parsed).toMatchObject({
      fileChangePaths: ["a", "b"],
      subject,
      availableDecisions: ["allow_once", "allow_for_session", "deny"],
    });
    expect(acpSessionGrantKey(parsed)).toBe(JSON.stringify(subject));
  });

  it("preserves literal backslashes in POSIX diff paths", () => {
    const files = ["/work/a\\b", "/work/a/b"];
    const payload = buildAcpPermissionInteractionPayload({
      toolCall: {
        toolCallId: "x",
        kind: "edit",
        content: files.map((path) => ({ type: "diff", path, newText: "x" })),
      },
      options: allowDenyOptions,
    });
    expect(payload).toMatchObject({ fileChangePaths: files });
  });

  it.runIf(process.platform !== "win32")(
    "keeps case and literal backslashes distinct after two leading POSIX slashes",
    () => {
      const files = [
        "//srv/vol/work/docs/a",
        "//srv/vol/work/docs/A",
        "//srv/vol/work/docs\\a",
      ];
      const payload = buildAcpPermissionInteractionPayload({
        cwd: "/work",
        toolCall: {
          toolCallId: "x",
          kind: "edit",
          locations: files.map((path) => ({ path })),
        },
        options: allowDenyOptions,
      });
      expect(payload).toMatchObject({ fileChangePaths: files });
    },
  );

  it
    .runIf(process.platform !== "win32")
    .each([
      { locations: [{ path: "docs/a\\" }] },
      { rawInput: { file_path: "docs/a\\" } },
    ])(
    "keeps a trailing backslash in a relative POSIX filename from %j",
    (source) => {
      const file = "/work/docs/a\\";
      const payload = buildAcpPermissionInteractionPayload({
        cwd: "/work",
        toolCall: { toolCallId: "x", kind: "edit", ...source },
        options: allowDenyOptions,
      });
      expect(payload).toMatchObject({
        fileChangePaths: [file],
        subject: { kind: "file_change", writeScope: file },
      });
    },
  );

  describe.each([
    { locations: [{ path: "/work/docs/a.txt" }] },
    { rawInput: { file_path: "/work/docs/a.txt" } },
  ])("started edit with %j", (source) => {
    const dir = "/work/docs";
    it.each([
      ["x", true, ["/work/docs/a.txt"]],
      ["y", true, []],
      ["x", false, ["/work/docs/a.txt"]],
      ["y", false, []],
    ] as const)(
      "matches paths by request ID %s (with directory: %s) without changing the grant",
      (requestToolCallId, withDirectory, expectedPaths) => {
        const subject = {
          kind: "file_change",
          writeScope: withDirectory ? path.normalize(dir) : null,
          sessionGrant: null,
        };
        const payload = buildAcpPermissionInteractionPayload({
          toolCall: {
            toolCallId: "x",
            requestToolCallId,
            kind: "edit",
            ...(withDirectory
              ? { locations: [{ path: dir }], rawInput: { parentDir: dir } }
              : {}),
            startedToolCall: {
              sessionUpdate: "tool_call",
              toolCallId: "x",
              kind: "edit",
              ...source,
            },
          },
          options: [...allowDenyOptions, { kind: "allow_always" }],
        });
        expect(payload).toMatchObject({
          fileChangePaths: expectedPaths,
          subject: { ...subject, itemId: "x" },
          availableDecisions: ["allow_once", "allow_for_session", "deny"],
        });
        expect(acpSessionGrantKey(payload)).toBe(JSON.stringify(subject));
      },
    );
  });

  describe
    .runIf(process.platform === "win32")
    .each(["P:", "\\\\server\\share"])(
    "edit paths relative to the root of %s",
    (volume) => {
      const cwd = volume + "\\work";
      const dir = "\\work\\docs";
      const slashDir = "/work/docs";
      const file = dir + "\\a.txt";
      const full = volume + file;
      const target = volume + dir + "\\a";
      const locations = (path: string) => ({ locations: [{ path }] });
      const input = (filePath: string) => ({
        rawInput: { file_path: filePath },
      });
      it.each([
        ["x", locations(file), "docs", "docs", [file]],
        ["x", input(full), dir, dir, [full]],
        ["x", input(target), slashDir, slashDir, [target]],
        ["x", locations(target), slashDir, slashDir, [target]],
        ["y", input(target), slashDir, slashDir, []],
        ["y", locations(target), slashDir, slashDir, []],
        ["y", locations(full), dir, "docs", []],
        ["y", input(full), "docs", dir, []],
        ["x", input(full.toUpperCase()), dir, dir, [full.toUpperCase()]],
        ["x", input("Q:" + file), dir, dir, []],
        ["x", locations("\\\\server\\other" + file), dir, dir, []],
      ] as const)(
        "compares request %s for %j with location %s and parent %s",
        (requestToolCallId, source, location, parentDir, expectedPaths) => {
          const payload = buildAcpPermissionInteractionPayload({
            cwd,
            toolCall: {
              toolCallId: "x",
              requestToolCallId,
              kind: "edit",
              ...locations(location),
              rawInput: { parentDir },
              startedToolCall: {
                sessionUpdate: "tool_call",
                toolCallId: "x",
                kind: "edit",
                ...source,
              },
            },
            options: allowDenyOptions,
          });
          const subject = {
            kind: "file_change",
            writeScope: location === "docs" ? volume + dir : dir,
            sessionGrant: null,
          };
          expect(payload).toMatchObject({
            fileChangePaths: expectedPaths,
            subject: { ...subject, itemId: "x" },
            availableDecisions: ["allow_once", "deny"],
          });
          expect(acpSessionGrantKey(payload)).toBe(JSON.stringify(subject));
        },
      );
    },
  );

  describe.runIf(process.platform === "win32")("UNC edit paths", () => {
    const dir = "\\\\srv\\vol\\work\\docs";
    const dirs = [dir, "//srv/vol/work/docs"];
    const requests = dirs.flatMap((location) =>
      dirs.map((parentDir) => ({ location, parentDir })),
    );
    describe.each([
      ...[dir + "\\a", "//srv/vol/work/docs/a"].flatMap((file) =>
        requests.map((request) => ({ file, ...request })),
      ),
      {
        file: "//SRV\\vol/work\\docs/a",
        location: "\\\\srv/vol\\work/docs",
        parentDir: "//srv\\vol/work/docs",
      },
    ])(
      "$file with location $location and parent $parentDir",
      ({ file, location, parentDir }) => {
        const rawInput = { file_path: file };
        const locations = [{ path: file }];
        it.each([
          ["x", { rawInput }],
          ["x", { locations }],
          ["y", { rawInput }],
          ["y", { locations }],
        ] as const)(
          "matches request %s to started edit %j",
          (toolCallId, source) => {
            const payload = buildAcpPermissionInteractionPayload({
              toolCall: {
                toolCallId,
                kind: "edit",
                locations: [{ path: location }],
                rawInput: { parentDir },
                startedToolCall: {
                  sessionUpdate: "tool_call",
                  toolCallId: "x",
                  kind: "edit",
                  ...source,
                },
              },
              options: allowDenyOptions,
            });
            const subject = {
              kind: "file_change",
              writeScope: dir,
              sessionGrant: null,
            };
            expect(payload).toMatchObject({
              fileChangePaths: toolCallId === "x" ? [file] : [],
              subject: { ...subject, itemId: toolCallId },
              availableDecisions: ["allow_once", "deny"],
            });
            expect(acpSessionGrantKey(payload)).toBe(JSON.stringify(subject));
          },
        );
      },
    );
  });

  it.each([
    ["/dir", "/dir/a.ts", "/dir2/other.ts"],
    ["C:\\work", "C:\\work\\a.ts", "C:\\worker\\other.ts"],
  ])(
    "separates directory hints from explicit targets in %s",
    (dir, file, sibling) => {
      const diff = (path: string) => ({
        type: "diff" as const,
        path,
        newText: "x",
      });
      function request(update: Partial<AcpToolCallUpdateEvent>) {
        return buildAcpPermissionInteractionPayload({
          toolCall: {
            toolCallId: "same",
            kind: "edit",
            locations: [{ path: dir }],
            startedToolCall: {
              sessionUpdate: "tool_call",
              toolCallId: "same",
              kind: "edit",
              content: [diff(file), diff(sibling)],
            },
            ...update,
          },
          options: allowDenyOptions,
        });
      }
      const rawInput = { parentDir: dir };
      expect(request({ kind: "other", locations: [] })).toMatchObject({
        fileChangePaths: [file, sibling],
      });
      expect(request({ locations: [{ path: "new" }] })).toMatchObject({
        fileChangePaths: ["new"],
      });
      expect(request({ toolCallId: "other", rawInput })).toMatchObject({
        fileChangePaths: [],
      });
      expect(request({ kind: "other" })).toMatchObject({
        fileChangePaths: [file],
        subject: { writeScope: path.normalize(dir) },
      });
      expect(
        request({ rawInput, locations: [{ path: dir }, { path: file }] }),
      ).toMatchObject({ fileChangePaths: [file] });
      expect(
        request({ kind: "delete", rawInput: { file_path: dir + "/" } }),
      ).toMatchObject({ fileChangePaths: [dir + "/"] });
      expect(
        request({ content: [diff(dir)], rawInput: { file_path: file } }),
      ).toMatchObject({ fileChangePaths: [dir, file] });
    },
  );

  it("classifies an edit-kind permission that names a path as a file_change subject", () => {
    const payload = buildAcpPermissionInteractionPayload({
      toolCall: {
        toolCallId: "write-tool-1",
        title: "/tmp/qa-1719/notes.md",
        kind: "edit",
        locations: [{ path: "/tmp/qa-1719/notes.md" }],
      },
      options: allowDenyOptions,
    });

    expect(payload).toMatchObject({
      kind: "approval",
      subject: {
        kind: "file_change",
        itemId: "write-tool-1",
        writeScope: path.normalize("/tmp/qa-1719/notes.md"),
        sessionGrant: null,
      },
    });
  });

  it("keeps a generic other-kind permission with locations a tool_use subject when nothing signals a write", () => {
    const payload = buildAcpPermissionInteractionPayload({
      toolCall: {
        toolCallId: "read-tool-1",
        title: "Read secrets.txt",
        kind: "other",
        locations: [{ path: "/tmp/qa-1719/secrets.txt" }],
        startedToolCall: {
          sessionUpdate: "tool_call",
          toolCallId: "read-tool-1",
          title: "Reading secrets.txt",
          kind: "read",
          locations: [{ path: "/tmp/qa-1719/secrets.txt" }],
        },
      },
      options: allowDenyOptions,
    });

    expect(payload).toMatchObject({
      subject: {
        kind: "tool_use",
        tool: "other",
        presentation: { title: "Read secrets.txt" },
      },
    });
  });

  it("keeps a path-pending edit permission aligned with its file-change row", () => {
    const payload = buildAcpPermissionInteractionPayload({
      toolCall: {
        toolCallId: "write-tool-2",
        title: "Edit file",
        kind: "edit",
      },
      options: allowDenyOptions,
    });

    expect(payload).toMatchObject({
      fileChangePaths: [],
      subject: {
        kind: "file_change",
        itemId: "write-tool-2",
        writeScope: null,
      },
    });
  });

  it("keeps a move-kind permission a tool_use subject, like the timeline", () => {
    const payload = buildAcpPermissionInteractionPayload({
      toolCall: {
        toolCallId: "move-tool-1",
        title: "Move notes.md",
        kind: "move",
        locations: [{ path: "/tmp/a/notes.md" }, { path: "/tmp/b/notes.md" }],
      },
      options: allowDenyOptions,
    });

    expect(payload).toMatchObject({
      subject: {
        kind: "tool_use",
        tool: "move",
        presentation: {
          label: { pending: "Moving file", completed: "Moved file" },
          title: "Move notes.md",
        },
      },
    });
  });

  it("uses a null write scope when a blank location path is the only one", () => {
    const payload = buildAcpPermissionInteractionPayload({
      toolCall: {
        toolCallId: "write-tool-3",
        kind: "edit",
        locations: [{ path: "" }],
        rawInput: { path: "/tmp/qa-1719/notes.md" },
      },
      options: allowDenyOptions,
    });

    expect(payload).toMatchObject({
      subject: {
        kind: "file_change",
        writeScope: path.normalize("/tmp/qa-1719/notes.md"),
      },
    });
  });
});

describe("permission reason", () => {
  it("carries the agent's reason on a command approval", () => {
    const payload = buildAcpPermissionInteractionPayload({
      toolCall: {
        toolCallId: "call-1",
        title: "`node -e 1`",
        kind: "execute",
        rawInput: { command: "node -e 1" },
        content: [
          {
            type: "content",
            content: { type: "text", text: "Not in allowlist: node" },
          },
        ],
      },
      options: allowDenyOptions,
    });

    expect(payload).toMatchObject({
      kind: "approval",
      reason: "Not in allowlist: node",
      subject: { kind: "command", command: "node -e 1" },
    });
  });

  it("carries the reason once, not again as the banner's detail", () => {
    const payload = buildAcpPermissionInteractionPayload({
      toolCall: {
        toolCallId: "call-2",
        title: "MCP: deploy",
        kind: "other",
        content: [
          {
            type: "content",
            content: { type: "text", text: "This tool is not allowlisted." },
          },
        ],
      },
      options: allowDenyOptions,
    });

    expect(payload).toMatchObject({
      kind: "approval",
      reason: "This tool is not allowlisted.",
      subject: { kind: "tool_use" },
    });
    const subject = payload.kind === "approval" ? payload.subject : undefined;
    expect(
      subject?.kind === "tool_use" ? subject.presentation.detail : "unset",
    ).toBeUndefined();
  });

  it("still names the tool when the agent gives no reason", () => {
    const payload = buildAcpPermissionInteractionPayload({
      toolCall: { toolCallId: "call-2b", title: "MCP: deploy", kind: "other" },
      options: allowDenyOptions,
    });

    const subject = payload.kind === "approval" ? payload.subject : undefined;
    expect(payload).toMatchObject({ kind: "approval", reason: null });
    expect(subject?.kind).toBe("tool_use");
    expect(
      subject?.kind === "tool_use" ? subject.presentation.detail : "unset",
    ).toBeUndefined();
    expect(
      subject?.kind === "tool_use" ? subject.presentation.title : undefined,
    ).toBeDefined();
  });

  it("resolves a relative permission path against the session cwd", () => {
    const payload = buildAcpPermissionInteractionPayload({
      toolCall: {
        toolCallId: "call-3",
        title: "Edit notes.md",
        kind: "edit",
        locations: [{ path: "notes/todo.md" }],
      },
      options: allowDenyOptions,
      cwd: "/workspace/app",
    });

    expect(payload).toMatchObject({
      kind: "approval",
      fileChangePaths: [path.resolve("/workspace/app/notes/todo.md")],
      subject: {
        kind: "file_change",
        writeScope: path.resolve("/workspace/app/notes/todo.md"),
      },
    });
  });
});
