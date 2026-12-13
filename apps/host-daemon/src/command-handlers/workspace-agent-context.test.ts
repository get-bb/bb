import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  EMPTY_PROVIDER_NATIVE_ROOTS,
  normalizeProviderNativeRoots,
} from "@bb/domain";
import { afterEach, describe, expect, it } from "vitest";
import { promisify } from "node:util";
import { readWorkspaceAgentContext } from "./workspace-agent-context.js";

const execFileAsync = promisify(execFile);

const tempDirs: string[] = [];
const readOptions = {
  includeAgentInstructions: true,
  folders: [],
  additionalSkillRoots: [],
  projectSkillRead: {
    limit: 1_000,
    maxFileBytes: 10 * 1024 * 1024,
    maxFrontmatterBytes: 4 * 1024 * 1024,
    excludeNames: ["venv"],
  },
};

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

async function makeWorkspace(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bb-agent-context-"));
  tempDirs.push(dir);
  return fs.realpath(dir);
}

async function writeFile(filePath: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, content);
}

function skillFrontmatter(name: string): string {
  return `---\nname: ${name}\ndescription: ${name} skill\n---`;
}

function skillMarkdown(name: string): string {
  return `${skillFrontmatter(name)}\n\nBody\n`;
}

describe("readWorkspaceAgentContext", () => {
  it("reports whether each requested folder is a git repository", async () => {
    const root = await makeWorkspace();
    const repo = await makeWorkspace();
    await execFileAsync("git", ["init", "-q"], { cwd: repo });
    const nested = path.join(repo, "packages", "app");
    await fs.mkdir(nested, { recursive: true });
    const missing = path.join(root, "missing");

    const context = await readWorkspaceAgentContext({
      type: "host.read_workspace_agent_context",
      ...readOptions,
      folders: [root, repo, nested, missing].map((path) => ({
        path,
        instructionFiles: [],
      })),
      rootPath: root,
      sharedSkillRoots: EMPTY_PROVIDER_NATIVE_ROOTS,
    });

    expect(context.folders).toEqual([
      { path: root, exists: true, isGitRepo: false },
      { path: repo, exists: true, isGitRepo: true },
      { path: nested, exists: true, isGitRepo: true },
      { path: missing, exists: false, isGitRepo: false },
    ]);
  });

  it("loads only the requested folder rules and leaves the main AGENTS.md to the provider", async () => {
    const root = await makeWorkspace();
    const repo = await makeWorkspace();
    const docs = await makeWorkspace();
    await execFileAsync("git", ["init", "-q"], { cwd: repo });
    await writeFile(path.join(root, "AGENTS.md"), "Native");
    await writeFile(path.join(root, ".bb", "AGENTS.md"), "Main");
    await writeFile(path.join(root, "DESIGN.md"), "Use tokens");
    await writeFile(path.join(repo, "DESIGN.md"), "Unselected");
    await writeFile(path.join(repo, "AGENTS.md"), "Run tests");
    await writeFile(path.join(repo, ".bb", "AGENTS.md"), "Use uv");
    await writeFile(path.join(docs, "AGENTS.md"), "  Check spelling\n");
    await writeFile(path.join(docs, ".bb", "AGENTS.md"), "  ");
    const command = {
      ...readOptions,
      type: "host.read_workspace_agent_context" as const,
      rootPath: root,
      folders: [root, repo, docs, path.join(root, "missing")].map((path) => ({
        path,
        instructionFiles: [],
      })),
      sharedSkillRoots: EMPTY_PROVIDER_NATIVE_ROOTS,
    };
    const main = await readWorkspaceAgentContext(command);
    expect(main.agentInstructions).toBe("Main");
    expect(main.folders.every((folder) => !folder.instructionFiles)).toBe(true);

    const all = await readWorkspaceAgentContext({
      ...command,
      folders: [
        { path: root, instructionFiles: ["DESIGN.md"] },
        ...command.folders.slice(1).map(({ path }) => ({
          path,
          instructionFiles: ["AGENTS.md" as const, ".bb/AGENTS.md" as const],
        })),
      ],
    });
    expect(all.agentInstructions).toBe("Main");
    expect(all.folders.map((folder) => folder.instructionFiles)).toEqual([
      [{ relativePath: "DESIGN.md", content: "Use tokens" }],
      [
        { relativePath: "AGENTS.md", content: "Run tests" },
        { relativePath: ".bb/AGENTS.md", content: "Use uv" },
      ],
      [{ relativePath: "AGENTS.md", content: "Check spelling" }],
      undefined,
    ]);
  });

  it("keeps the selected alias for a linked folder and reads its rules only once", async () => {
    const root = await makeWorkspace();
    const extra = await makeWorkspace();
    const alias = path.join(await makeWorkspace(), "linked");
    await fs.symlink(extra, alias, "junction");
    await writeFile(path.join(extra, "AGENTS.md"), "Linked rules");
    const result = await readWorkspaceAgentContext({
      ...readOptions,
      type: "host.read_workspace_agent_context",
      rootPath: root,
      folders: [root, alias, extra].map((path) => ({
        path,
        instructionFiles: ["AGENTS.md"],
      })),
      sharedSkillRoots: EMPTY_PROVIDER_NATIVE_ROOTS,
    });
    expect(result.folders[1]).toMatchObject({
      path: alias,
      instructionFiles: [
        { relativePath: "AGENTS.md", content: "Linked rules" },
      ],
    });
    expect(result.folders[2].instructionFiles ?? []).toEqual([]);
  });

  it("does not repeat the main .bb/AGENTS.md when DESIGN.md points to it", async () => {
    const root = await makeWorkspace();
    await writeFile(path.join(root, ".bb", "AGENTS.md"), "Use tokens");
    await fs.symlink(".bb/AGENTS.md", path.join(root, "DESIGN.md"));
    const result = await readWorkspaceAgentContext({
      ...readOptions,
      type: "host.read_workspace_agent_context",
      rootPath: root,
      folders: [{ path: root, instructionFiles: ["DESIGN.md"] }],
      sharedSkillRoots: EMPTY_PROVIDER_NATIVE_ROOTS,
    });
    expect(result.agentInstructions).toBe("Use tokens");
    expect(result.folders[0].instructionFiles).toEqual([]);
  });

  it("reads a linked instruction file once and rejects links outside the additional folder", async () => {
    const root = await makeWorkspace();
    const extra = await makeWorkspace();
    await writeFile(path.join(extra, "AGENTS.md"), "Use npm");
    await fs.mkdir(path.join(extra, ".bb"));
    const link = path.join(extra, ".bb", "AGENTS.md");
    await fs.symlink("../AGENTS.md", link);
    const command = {
      ...readOptions,
      type: "host.read_workspace_agent_context" as const,
      rootPath: root,
      folders: [
        { path: root, instructionFiles: [] },
        {
          path: extra,
          instructionFiles: ["AGENTS.md" as const, ".bb/AGENTS.md" as const],
        },
      ],
      sharedSkillRoots: EMPTY_PROVIDER_NATIVE_ROOTS,
    };
    const result = await readWorkspaceAgentContext(command);
    expect(result.folders[1].instructionFiles).toEqual([
      { relativePath: "AGENTS.md", content: "Use npm" },
    ]);
    await fs.unlink(link);
    await writeFile(path.join(root, "AGENTS.md"), "Outside");
    await fs.symlink(path.join(root, "AGENTS.md"), link);
    await expect(readWorkspaceAgentContext(command)).rejects.toMatchObject({
      code: "invalid_path",
    });
    await expect(
      readWorkspaceAgentContext({ ...command, folders: [] }),
    ).resolves.toMatchObject({ agentInstructions: null });
  });

  it("reads the instructions and each direct project skill the way the server listed them", async () => {
    const root = await makeWorkspace();
    const skillsRoot = path.join(root, ".bb", "skills");
    await writeFile(path.join(root, ".bb", "AGENTS.md"), "\n  Be terse.  \n");
    await writeFile(
      path.join(skillsRoot, "beta", "SKILL.md"),
      skillMarkdown("beta"),
    );
    await writeFile(
      path.join(skillsRoot, "alpha", "SKILL.md"),
      skillMarkdown("alpha"),
    );
    await writeFile(
      path.join(skillsRoot, ".hidden", "SKILL.md"),
      skillMarkdown("hidden"),
    );
    await writeFile(path.join(skillsRoot, "no-skill", "README.md"), "nothing");
    await writeFile(
      path.join(skillsRoot, "nested", "deeper", "SKILL.md"),
      skillMarkdown("deeper"),
    );
    const outside = await makeWorkspace();
    await writeFile(
      path.join(outside, "linked", "SKILL.md"),
      skillMarkdown("linked"),
    );
    await fs.symlink(
      path.join(outside, "linked"),
      path.join(skillsRoot, "linked"),
    );
    await fs.mkdir(path.join(skillsRoot, "huge"));
    const huge = await fs.open(path.join(skillsRoot, "huge", "SKILL.md"), "w");
    await huge.truncate(10 * 1024 * 1024 + 1);
    await huge.close();

    const context = await readWorkspaceAgentContext({
      type: "host.read_workspace_agent_context",
      ...readOptions,
      rootPath: root,
      sharedSkillRoots: EMPTY_PROVIDER_NATIVE_ROOTS,
    });

    expect(context).toEqual({
      agentInstructions: "Be terse.",
      projectSkills: [
        {
          kind: "file",
          directoryName: "alpha",
          frontmatter: skillFrontmatter("alpha"),
        },
        {
          kind: "file",
          directoryName: "beta",
          frontmatter: skillFrontmatter("beta"),
        },
        {
          kind: "oversized",
          directoryName: "huge",
          sizeBytes: 10 * 1024 * 1024 + 1,
        },
      ],
      projectSkillsTruncated: false,
      sharedSkills: [],
      folders: [],
    });
  });

  it("returns an empty context for a workspace without .bb", async () => {
    const root = await makeWorkspace();
    await writeFile(path.join(root, ".bb-not", "AGENTS.md"), "ignored");

    await expect(
      readWorkspaceAgentContext({
        type: "host.read_workspace_agent_context",
        ...readOptions,
        rootPath: root,
        sharedSkillRoots: EMPTY_PROVIDER_NATIVE_ROOTS,
      }),
    ).resolves.toEqual({
      agentInstructions: null,
      projectSkills: [],
      projectSkillsTruncated: false,
      sharedSkills: [],
      folders: [],
    });
  });

  it("lists shared skills from the configured roots relative to the workspace", async () => {
    const root = await makeWorkspace();
    await writeFile(
      path.join(root, ".shared-skills", "lint", "SKILL.md"),
      skillMarkdown("lint"),
    );

    const context = await readWorkspaceAgentContext({
      type: "host.read_workspace_agent_context",
      ...readOptions,
      rootPath: root,
      sharedSkillRoots: normalizeProviderNativeRoots({
        project: [".shared-skills"],
      }),
    });

    expect(context.sharedSkills).toEqual([
      expect.objectContaining({
        name: "lint",
        rootKind: "shared-project",
        filePath: path.join(root, ".shared-skills", "lint", "SKILL.md"),
      }),
    ]);
  });

  it("keeps additional skills in folder order with distinct identities and respects each folder boundary", async () => {
    const root = await makeWorkspace();
    const first = await makeWorkspace();
    const second = await makeWorkspace();
    const mainAlias = path.join(await makeWorkspace(), "main");
    await fs.symlink(root, mainAlias, "junction");
    for (const folder of [root, first, second]) {
      await writeFile(
        path.join(folder, ".agents/skills/deploy/SKILL.md"),
        skillMarkdown("deploy"),
      );
    }
    await writeFile(
      path.join(first, ".bb/skills/check/SKILL.md"),
      skillMarkdown("check"),
    );
    await fs.symlink(
      path.join(second, ".agents/skills/deploy"),
      path.join(first, ".bb/skills/escape"),
      "junction",
    );
    const command = {
      ...readOptions,
      type: "host.read_workspace_agent_context" as const,
      rootPath: root,
      sharedSkillRoots: EMPTY_PROVIDER_NATIVE_ROOTS,
    };
    expect((await readWorkspaceAgentContext(command)).sharedSkills).toEqual([]);
    const result = await readWorkspaceAgentContext({
      ...command,
      additionalSkillRoots: [
        { folderPath: mainAlias, relativePath: ".agents/skills" },
        { folderPath: first, relativePath: ".bb/skills" },
        { folderPath: first, relativePath: ".agents/skills" },
        { folderPath: second, relativePath: ".agents/skills" },
      ],
    });
    expect(result.sharedSkills.map((skill) => skill.filePath)).toEqual([
      path.join(first, ".bb/skills/check/SKILL.md"),
      path.join(first, ".agents/skills/deploy/SKILL.md"),
      path.join(second, ".agents/skills/deploy/SKILL.md"),
    ]);
    expect(new Set(result.sharedSkills.map((skill) => skill.id)).size).toBe(3);
    expect(
      result.sharedSkills.every((skill) => skill.rootKind === "shared-project"),
    ).toBe(true);
  });

  it("excludes ignored directories and requires exact-case SKILL.md", async () => {
    const root = await makeWorkspace();
    for (const [directory, filename] of [
      ["venv", "SKILL.md"],
      ["lower", "skill.md"],
      ["kept", "SKILL.md"],
    ] as const) {
      await writeFile(
        path.join(root, ".bb", "skills", directory, filename),
        skillMarkdown(directory),
      );
    }
    const result = await readWorkspaceAgentContext({
      type: "host.read_workspace_agent_context",
      ...readOptions,
      rootPath: root,
      sharedSkillRoots: EMPTY_PROVIDER_NATIVE_ROOTS,
    });
    expect(result.projectSkills.map((skill) => skill.directoryName)).toEqual([
      "kept",
    ]);
  });

  it("returns only frontmatter, budgeted by its JSON encoding, and still admits smaller later files", async () => {
    const root = await makeWorkspace();
    const frontmatters = {
      a: `---\n${"\u0001".repeat(10)}\n---`,
      b: `---\n${"b".repeat(30)}\n---`,
      c: "---\nc\n---",
    };
    for (const [name, frontmatter] of Object.entries(frontmatters)) {
      await writeFile(
        path.join(root, ".bb", "skills", name, "SKILL.md"),
        `${frontmatter}\n${"body ".repeat(1_000)}`,
      );
    }
    const result = await readWorkspaceAgentContext({
      type: "host.read_workspace_agent_context",
      ...readOptions,
      projectSkillRead: {
        ...readOptions.projectSkillRead,
        maxFrontmatterBytes:
          JSON.stringify(frontmatters.a).length +
          JSON.stringify(frontmatters.c).length,
      },
      rootPath: root,
      sharedSkillRoots: EMPTY_PROVIDER_NATIVE_ROOTS,
    });
    expect(result.projectSkills).toEqual([
      { kind: "file", directoryName: "a", frontmatter: frontmatters.a },
      { kind: "budget-exceeded", directoryName: "b" },
      { kind: "file", directoryName: "c", frontmatter: frontmatters.c },
    ]);
  });

  it("rejects an escaping skills root even when it contains no files", async () => {
    const root = await makeWorkspace();
    const outside = await makeWorkspace();
    await fs.mkdir(path.join(outside, "skills"));
    await fs.symlink(outside, path.join(root, ".bb"));
    await expect(
      readWorkspaceAgentContext({
        type: "host.read_workspace_agent_context",
        ...readOptions,
        includeAgentInstructions: false,
        rootPath: root,
        sharedSkillRoots: EMPTY_PROVIDER_NATIVE_ROOTS,
      }),
    ).rejects.toMatchObject({ code: "invalid_path" });
  });

  it("skips instructions for command lookup but reports invalid instructions for a turn", async () => {
    const root = await makeWorkspace();
    await fs.mkdir(path.join(root, ".bb", "AGENTS.md"), { recursive: true });
    const command = {
      type: "host.read_workspace_agent_context" as const,
      ...readOptions,
      rootPath: root,
      sharedSkillRoots: EMPTY_PROVIDER_NATIVE_ROOTS,
    };
    await expect(
      readWorkspaceAgentContext({
        ...command,
        includeAgentInstructions: false,
      }),
    ).resolves.toMatchObject({ agentInstructions: null });
    await expect(readWorkspaceAgentContext(command)).rejects.toMatchObject({
      code: "invalid_path",
    });
  });

  it("follows contained linked skill files and reports the directory count limit", async () => {
    const root = await makeWorkspace();
    const skillsRoot = path.join(root, ".bb", "skills");
    await writeFile(path.join(root, "outside.md"), skillMarkdown("linked"));
    await fs.mkdir(path.join(skillsRoot, "a"), { recursive: true });
    await fs.symlink(
      path.join(root, "outside.md"),
      path.join(skillsRoot, "a", "SKILL.md"),
    );
    await writeFile(path.join(skillsRoot, "b", "SKILL.md"), skillMarkdown("b"));
    await writeFile(path.join(skillsRoot, "c", "SKILL.md"), skillMarkdown("c"));
    const result = await readWorkspaceAgentContext({
      type: "host.read_workspace_agent_context",
      ...readOptions,
      projectSkillRead: { ...readOptions.projectSkillRead, limit: 2 },
      rootPath: root,
      sharedSkillRoots: EMPTY_PROVIDER_NATIVE_ROOTS,
    });
    expect(result.projectSkills).toEqual([
      {
        kind: "file",
        directoryName: "a",
        frontmatter: skillFrontmatter("linked"),
      },
      { kind: "file", directoryName: "b", frontmatter: skillFrontmatter("b") },
    ]);
    expect(result.projectSkillsTruncated).toBe(true);
  });
});
