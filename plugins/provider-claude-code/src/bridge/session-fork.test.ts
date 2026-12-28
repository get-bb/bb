import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  rmSync,
  writeFileSync,
  readFileSync,
  writeSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  claudeConfigDirectory,
  forkClaudeSession,
  readClaudeSessionMetadata,
} from "./session-fork.js";

const execFileAsync = promisify(execFile);

describe("forkClaudeSession", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function createConfigDirectory(): {
    configDirectory: string;
    transcriptDir: string;
  } {
    const configDirectory = mkdtempSync(join(tmpdir(), "bb-claude-fork-"));
    tempDirs.push(configDirectory);
    const transcriptDir = join(configDirectory, "projects", "-tmp-worktree");
    mkdirSync(transcriptDir, { recursive: true });
    return { configDirectory, transcriptDir };
  }

  it("rejects with the SDK's error when the source session does not exist", async () => {
    const { configDirectory } = createConfigDirectory();
    const sourceSessionId = randomUUID();

    await expect(
      forkClaudeSession({
        configDirectory,
        sourceSessionId,
        upToMessageId: undefined,
      }),
    ).rejects.toThrow(`Session ${sourceSessionId} not found`);
  });

  it("fails a fork that runs out of memory without stopping the calling thread", async () => {
    const { configDirectory, transcriptDir } = createConfigDirectory();
    const sourceSessionId = randomUUID();
    const toolOutput = "x".repeat(64 * 1024);
    const descriptor = openSync(
      join(transcriptDir, `${sourceSessionId}.jsonl`),
      "w",
    );
    let parentUuid: string | null = null;
    for (let bytes = 0; bytes < 128 * 1024 * 1024;) {
      const uuid = randomUUID();
      const line = `${JSON.stringify({
        type: "user",
        uuid,
        parentUuid,
        sessionId: sourceSessionId,
        message: {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: uuid, content: toolOutput },
          ],
        },
      })}\n`;
      writeSync(descriptor, line);
      bytes += line.length;
      parentUuid = uuid;
    }
    closeSync(descriptor);
    const sessionForkModule = new URL("./session-fork.ts", import.meta.url);

    const callerScript = join(configDirectory, "fork-caller.mjs");
    writeFileSync(
      callerScript,
      `import { forkClaudeSession } from ${JSON.stringify(sessionForkModule.href)};
const callerState = Array.from({ length: 1000 }, (_, index) => index);
try {
  await forkClaudeSession(${JSON.stringify({ configDirectory, sourceSessionId })});
  console.log("forked");
} catch (error) {
  console.log(error.message);
}
console.log("caller still running with " + callerState.length + " entries");
`,
    );

    const { stdout } = await execFileAsync(process.execPath, [
      "--max-old-space-size=32",
      "--no-warnings",
      callerScript,
    ]);

    expect(stdout).toBe(
      `Claude session ${sourceSessionId} is too large to fork: forking it ran out of memory\ncaller still running with 1000 entries\n`,
    );
  }, 30_000);
});

describe("readClaudeSessionMetadata", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function writeTranscript(args: {
    sessionId: string;
    texts: string[];
    timestamps: string[];
  }): { configDirectory: string; transcriptDir: string } {
    const configDirectory = mkdtempSync(join(tmpdir(), "bb-claude-fork-"));
    tempDirs.push(configDirectory);
    const transcriptDir = join(configDirectory, "projects", "-tmp-worktree");
    mkdirSync(transcriptDir, { recursive: true });
    const uuids = args.texts.map(() => randomUUID());
    writeFileSync(
      join(transcriptDir, `${args.sessionId}.jsonl`),
      args.texts
        .map((text, index) =>
          JSON.stringify({
            type: index % 2 === 0 ? "user" : "assistant",
            uuid: uuids[index],
            parentUuid: index === 0 ? null : uuids[index - 1],
            sessionId: args.sessionId,
            cwd: "/tmp/worktree",
            isSidechain: false,
            timestamp: args.timestamps[index],
            message: {
              role: index % 2 === 0 ? "user" : "assistant",
              content: text,
            },
          }),
        )
        .join("\n") + "\n",
    );
    return { configDirectory, transcriptDir };
  }

  it("distinguishes a non-fork transcript from a missing session", async () => {
    const sessionId = randomUUID();
    const { configDirectory } = writeTranscript({
      sessionId,
      texts: ["schedule a job", "scheduled"],
      timestamps: ["2026-10-26T00:00:00.000Z", "2026-10-26T00:00:01.000Z"],
    });

    await expect(
      readClaudeSessionMetadata(configDirectory, sessionId),
    ).resolves.toEqual({ forkBoundary: null });
    await expect(
      readClaudeSessionMetadata(configDirectory, randomUUID()),
    ).resolves.toBeNull();
  });

  it("returns the fork time of a forked session, not the time of its own later messages", async () => {
    const sourceSessionId = randomUUID();
    const { configDirectory, transcriptDir } = writeTranscript({
      sessionId: sourceSessionId,
      texts: ["schedule a job", "scheduled"],
      timestamps: ["2026-10-26T00:00:00.000Z", "2026-10-26T00:00:01.000Z"],
    });
    const before = new Date().toISOString();
    const forkedSessionId = await forkClaudeSession({
      configDirectory,
      sourceSessionId,
      upToMessageId: undefined,
    });
    const after = new Date().toISOString();
    const forkedTranscript = join(transcriptDir, `${forkedSessionId}.jsonl`);
    writeFileSync(
      forkedTranscript,
      `${readFileSync(forkedTranscript, "utf8")}${JSON.stringify({
        type: "user",
        uuid: randomUUID(),
        sessionId: forkedSessionId,
        timestamp: "2099-01-01T00:00:00.000Z",
        message: { role: "user", content: "side chat question" },
      })}\n`,
    );

    const session = await readClaudeSessionMetadata(
      configDirectory,
      forkedSessionId,
    );
    const boundary = session?.forkBoundary;

    expect(boundary).toEqual(expect.any(String));
    expect(boundary! >= before && boundary! <= after).toBe(true);
    await expect(
      readClaudeSessionMetadata(configDirectory, sourceSessionId),
    ).resolves.toEqual({ forkBoundary: null });
  });

  it("finds a session among many project folders, skipping empty copies of it, and forks it beside the source", async () => {
    const sourceSessionId = randomUUID();
    const { configDirectory, transcriptDir } = writeTranscript({
      sessionId: sourceSessionId,
      texts: ["schedule a job", "scheduled"],
      timestamps: ["2026-10-26T00:00:00.000Z", "2026-10-26T00:00:01.000Z"],
    });
    for (let index = 0; index < 60; index += 1) {
      const projectDirectory = join(
        configDirectory,
        "projects",
        `-tmp-project-${String(index).padStart(2, "0")}`,
      );
      mkdirSync(projectDirectory);
      writeFileSync(join(projectDirectory, `${sourceSessionId}.jsonl`), "");
    }

    const forkedSessionId = await forkClaudeSession({
      configDirectory,
      sourceSessionId,
      upToMessageId: undefined,
    });

    expect(
      readdirSync(join(configDirectory, "projects")).filter((name) =>
        readdirSync(join(configDirectory, "projects", name)).includes(
          `${forkedSessionId}.jsonl`,
        ),
      ),
    ).toEqual([basename(transcriptDir)]);
    await expect(
      readClaudeSessionMetadata(configDirectory, forkedSessionId),
    ).resolves.toEqual({ forkBoundary: expect.any(String) });
  });
});

describe("claudeConfigDirectory", () => {
  const cwd = resolve("/workspace");

  it("resolves a relative CLAUDE_CONFIG_DIR against the session's cwd", () => {
    expect(claudeConfigDirectory({ CLAUDE_CONFIG_DIR: "profile" }, cwd)).toBe(
      join(cwd, "profile"),
    );
  });

  it("uses ~/.claude when CLAUDE_CONFIG_DIR is unset or empty", () => {
    expect(claudeConfigDirectory({}, cwd)).toBe(join(homedir(), ".claude"));
    expect(claudeConfigDirectory({ CLAUDE_CONFIG_DIR: "" }, cwd)).toBe(
      join(homedir(), ".claude"),
    );
  });
});
