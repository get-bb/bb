import {
  chmod,
  mkdir,
  readFile,
  rename,
  symlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { mapFilesConcurrently } from "@bb/file-transfer";
import { MAX_SKILL_TREE_FILES } from "@bb/host-daemon-contract/skill-tree";
import { makeTempDir } from "@bb/test-helpers";
import { describe, expect, it } from "vitest";
import { resolveBuiltinSkillsRootPath } from "../../src/services/skills/builtin-skills-copy.js";
import {
  discoverPluginSkillIds,
  resolveProjectSkillSourceFromContent,
  resolveServerOwnedSkillCatalogEntries,
  resolveSkillCatalogEntries,
  SkillTreeRegistry,
  type ResolveInjectedSkillSourcesArgs,
} from "../../src/services/skills/injected-skills.js";
import type { ServerLogger } from "../../src/types.js";

interface CapturedLog {
  context: object;
  message: string;
}

interface CapturingLogger {
  debugs: CapturedLog[];
  infos: CapturedLog[];
  logger: ServerLogger;
  warnings: CapturedLog[];
}

interface WriteSkillArgs {
  description?: string;
  name: string;
  rootPath: string;
}

async function resolveInjectedSkillSources(
  logger: ServerLogger,
  args: Omit<ResolveInjectedSkillSourcesArgs, "skillTreeRegistry">,
) {
  return (
    await resolveSkillCatalogEntries(logger, {
      ...args,
      skillTreeRegistry: new SkillTreeRegistry(),
    })
  ).map((entry) => entry.runtimeSource);
}

function createCapturingLogger(): CapturingLogger {
  const debugs: CapturedLog[] = [];
  const infos: CapturedLog[] = [];
  const warnings: CapturedLog[] = [];
  function captureTo(target: CapturedLog[]) {
    return (...args: Parameters<ServerLogger["warn"]>): void => {
      const firstArg = args[0];
      const secondArg = args[1];
      target.push({
        context:
          typeof firstArg === "object" && firstArg !== null ? firstArg : {},
        message:
          typeof secondArg === "string"
            ? secondArg
            : typeof firstArg === "string"
              ? firstArg
              : "",
      });
    };
  }
  return {
    debugs,
    infos,
    warnings,
    logger: {
      debug: captureTo(debugs),
      error: () => undefined,
      info: captureTo(infos),
      warn: captureTo(warnings),
    },
  };
}

async function writeSkill(args: WriteSkillArgs): Promise<string> {
  const skillRootPath = path.join(args.rootPath, args.name);
  await mkdir(skillRootPath, { recursive: true });
  await writeFile(
    path.join(skillRootPath, "SKILL.md"),
    [
      "---",
      `name: ${args.name}`,
      `description: ${args.description ?? `Use ${args.name} when tests need it.`}`,
      "---",
      "",
      `# ${args.name}`,
      "",
    ].join("\n"),
    "utf8",
  );
  return skillRootPath;
}

async function treeHashOf(rootPath: string): Promise<string> {
  return (await new SkillTreeRegistry().readTree(rootPath)).treeHash;
}

async function expectedTreeSource(args: {
  description: string;
  name: string;
  rootPath: string;
  sourceType: "builtin" | "data-dir";
}) {
  return {
    kind: "tree" as const,
    sourceType: args.sourceType,
    name: args.name,
    description: args.description,
    treeHash: await treeHashOf(args.rootPath),
    entryPath: "SKILL.md",
  };
}

describe("injected skill source discovery", () => {
  it("hashes trees deterministically and includes content, paths, and modes", async () => {
    const temp = await makeTempDir();
    const firstRoot = await writeSkill({
      rootPath: path.join(temp, "first"),
      name: "hash-test",
    });
    const secondRoot = await writeSkill({
      rootPath: path.join(temp, "second"),
      name: "hash-test",
    });
    await mkdir(path.join(firstRoot, "references"));
    await mkdir(path.join(secondRoot, "references"));
    const firstReference = path.join(firstRoot, "references", "notes.md");
    const secondReference = path.join(secondRoot, "references", "notes.md");
    await writeFile(firstReference, "same bytes\n");
    await writeFile(secondReference, "same bytes\n");

    const baseline = await treeHashOf(firstRoot);
    expect(await treeHashOf(secondRoot)).toBe(baseline);

    await writeFile(secondReference, "changed bytes\n");
    expect(await treeHashOf(secondRoot)).not.toBe(baseline);
    await writeFile(secondReference, "same bytes\n");

    const renamedReference = path.join(secondRoot, "references", "renamed.md");
    await rename(secondReference, renamedReference);
    expect(await treeHashOf(secondRoot)).not.toBe(baseline);
    await rename(renamedReference, secondReference);

    if (process.platform !== "win32") {
      await chmod(secondReference, 0o755);
      expect(await treeHashOf(secondRoot)).not.toBe(baseline);
    }
  });

  it("skips invalid skills and logs the reason", async () => {
    const dataDir = await makeTempDir();
    const skillRootPath = path.join(dataDir, "skills", "valid-name");
    await mkdir(skillRootPath, { recursive: true });
    await writeFile(
      path.join(skillRootPath, "SKILL.md"),
      [
        "---",
        "name: other-name",
        "description: Use when the mismatch test runs.",
        "---",
        "",
      ].join("\n"),
      "utf8",
    );
    const { logger, warnings } = createCapturingLogger();

    expect(
      await resolveInjectedSkillSources(logger, {
        dataDir,
      }),
    ).toEqual([]);
    expect(warnings).toEqual([
      expect.objectContaining({
        message: "Skipping invalid injected skill",
      }),
    ]);
    expect(warnings[0]?.context).toMatchObject({
      candidatePath: skillRootPath,
      reason: "Frontmatter name must match the skill directory name",
      sourceType: "data-dir",
    });
  });

  it("skips skill trees the daemon would reject and keeps the rest", async () => {
    const dataDir = await makeTempDir();
    const skillsRootPath = path.join(dataDir, "skills");
    await writeSkill({ rootPath: skillsRootPath, name: "ordinary" });
    const tooManyFiles = await writeSkill({
      rootPath: skillsRootPath,
      name: "too-many-files",
    });
    await mkdir(path.join(tooManyFiles, "assets"));
    await mapFilesConcurrently(
      Array.from({ length: MAX_SKILL_TREE_FILES }, (_, index) => index),
      (index) =>
        writeFile(path.join(tooManyFiles, "assets", `${index}.svg`), "<svg/>"),
    );
    const tooDeep = await writeSkill({
      rootPath: skillsRootPath,
      name: "too-deep",
    });
    const deepDirectory = path.join(
      tooDeep,
      ...Array.from({ length: 25 }, (_, index) => `d${index}`),
    );
    await mkdir(deepDirectory, { recursive: true });
    await writeFile(path.join(deepDirectory, "notes.md"), "deep\n");
    const unsafeFilePaths =
      process.platform === "win32"
        ? []
        : await Promise.all(
            [
              { name: "backslash-name", entry: ["assets", "a\\b.svg"] },
              { name: "drive-root-directory", entry: ["d:", "notes.md"] },
              { name: "drive-root-file", entry: ["c:"] },
            ].map(async ({ name, entry }) => {
              const filePath = path.join(
                await writeSkill({ rootPath: skillsRootPath, name }),
                ...entry,
              );
              await mkdir(path.dirname(filePath), { recursive: true });
              await writeFile(filePath, "");
              return filePath;
            }),
          );
    const { logger, warnings } = createCapturingLogger();

    expect(
      (await resolveInjectedSkillSources(logger, { dataDir })).map(
        (source) => source.name,
      ),
    ).toEqual(["ordinary"]);
    expect(warnings.map((warning) => warning.context)).toEqual([
      ...unsafeFilePaths.map((filePath) =>
        expect.objectContaining({
          reason: `Skill tree entry has unsafe path: ${filePath}`,
        }),
      ),
      expect.objectContaining({
        candidatePath: tooDeep,
        reason: "Skill tree exceeds max depth 24",
      }),
      expect.objectContaining({
        candidatePath: tooManyFiles,
        reason: `Skill tree exceeds max file count ${MAX_SKILL_TREE_FILES}`,
      }),
    ]);
  });

  it("collects each plugin's skill names across many plugin roots", async () => {
    const pluginsRoot = await makeTempDir();
    const pluginSkillRoots = await Promise.all(
      Array.from({ length: 20 }, async (_, index) => {
        const pluginId = index === 19 ? "plugin-0" : `plugin-${index}`;
        const rootPath = path.join(pluginsRoot, `root-${index}`);
        await writeSkill({ rootPath, name: `skill-${index}-b` });
        await writeSkill({ rootPath, name: `skill-${index}-a` });
        return { pluginId, rootPath };
      }),
    );
    await mkdir(
      path.join(
        pluginsRoot,
        "root-7",
        "skill-7-a",
        ...Array.from({ length: 25 }, (_, index) => `d${index}`),
      ),
      { recursive: true },
    );
    const { logger, warnings } = createCapturingLogger();

    const ids = await discoverPluginSkillIds(logger, {
      pluginSkillRoots,
      skillTreeRegistry: new SkillTreeRegistry(),
    });

    expect([...ids]).toEqual([
      ["plugin-0", ["skill-0-a", "skill-0-b", "skill-19-a", "skill-19-b"]],
      ...Array.from({ length: 18 }, (_, offset) => {
        const index = offset + 1;
        return [
          `plugin-${index}`,
          index === 7
            ? ["skill-7-b"]
            : [`skill-${index}-a`, `skill-${index}-b`],
        ];
      }),
    ]);
    expect(warnings.map((warning) => warning.context)).toEqual([
      expect.objectContaining({
        candidatePath: path.join(pluginsRoot, "root-7", "skill-7-a"),
        reason: "Skill tree exceeds max depth 24",
      }),
    ]);
  });

  it("indexes symlinked skill directories", async () => {
    const dataDir = await makeTempDir();
    const outsideRoot = await makeTempDir();
    const skillsRootPath = path.join(dataDir, "skills");
    await mkdir(skillsRootPath, { recursive: true });
    await writeSkill({
      rootPath: outsideRoot,
      name: "outside-skill",
    });
    await symlink(
      path.join(outsideRoot, "outside-skill"),
      path.join(skillsRootPath, "outside-skill"),
    );
    const { logger, warnings } = createCapturingLogger();

    expect(await resolveInjectedSkillSources(logger, { dataDir })).toEqual([
      expect.objectContaining({ name: "outside-skill", kind: "tree" }),
    ]);
    expect(warnings).toEqual([]);
  });

  it("adds inherited skills as lower-priority user skills", async () => {
    const dataDir = await makeTempDir();
    const inheritedSkillsRootPath = path.join(dataDir, "inherited-skills");
    const inheritedSkillRoot = await writeSkill({
      rootPath: inheritedSkillsRootPath,
      name: "stories",
      description: "Inherited stories skill.",
    });
    const dataDirSkillRoot = await writeSkill({
      rootPath: path.join(dataDir, "skills"),
      name: "review-loop",
      description: "Data-dir review skill.",
    });
    const { logger, warnings } = createCapturingLogger();

    const sources = await resolveInjectedSkillSources(logger, {
      additionalSkillsRootPaths: [inheritedSkillsRootPath],
      dataDir,
    });

    expect(sources).toEqual([
      await expectedTreeSource({
        sourceType: "data-dir",
        name: "review-loop",
        description: "Data-dir review skill.",
        rootPath: dataDirSkillRoot,
      }),
      await expectedTreeSource({
        sourceType: "data-dir",
        name: "stories",
        description: "Inherited stories skill.",
        rootPath: inheritedSkillRoot,
      }),
    ]);
    expect(warnings).toEqual([]);
  });

  it("applies bb precedence around shared user and project roots", async () => {
    const dataDir = await makeTempDir();
    const userSkillRoot = await writeSkill({
      rootPath: path.join(dataDir, "skills"),
      name: "review",
      description: "bb user review skill.",
    });
    await writeSkill({
      rootPath: path.join(dataDir, "skills"),
      name: "deploy",
      description: "bb user deploy skill.",
    });
    const sharedUserRoot = path.join(dataDir, "external", "review");
    const sharedProjectRoot = path.join(dataDir, "workspace", "deploy");
    const { logger } = createCapturingLogger();

    const sources = await resolveInjectedSkillSources(logger, {
      dataDir,
      sharedSkillSources: [
        {
          kind: "host-path",
          sourceType: "shared-user",
          name: "review",
          description: "Shared user review skill.",
          sourceRootPath: sharedUserRoot,
          skillFilePath: path.join(sharedUserRoot, "SKILL.md"),
        },
        {
          kind: "host-path",
          sourceType: "shared-project",
          name: "deploy",
          description: "Shared project deploy skill.",
          sourceRootPath: sharedProjectRoot,
          skillFilePath: path.join(sharedProjectRoot, "SKILL.md"),
        },
      ],
    });

    expect(sources).toEqual([
      {
        kind: "host-path",
        sourceType: "shared-project",
        name: "deploy",
        description: "Shared project deploy skill.",
        sourceRootPath: sharedProjectRoot,
        skillFilePath: path.join(sharedProjectRoot, "SKILL.md"),
      },
      await expectedTreeSource({
        sourceType: "data-dir",
        name: "review",
        description: "bb user review skill.",
        rootPath: userSkillRoot,
      }),
    ]);
  });

  it("lets a data-dir skill override an inherited skill with the same name", async () => {
    const dataDir = await makeTempDir();
    const inheritedSkillsRootPath = path.join(dataDir, "inherited-skills");
    await writeSkill({
      rootPath: inheritedSkillsRootPath,
      name: "stories",
      description: "Inherited stories skill.",
    });
    const overrideSkillRoot = await writeSkill({
      rootPath: path.join(dataDir, "skills"),
      name: "stories",
      description: "Local stories skill.",
    });
    const { logger, debugs, warnings } = createCapturingLogger();

    const sources = await resolveInjectedSkillSources(logger, {
      additionalSkillsRootPaths: [inheritedSkillsRootPath],
      dataDir,
    });

    expect(sources).toEqual([
      await expectedTreeSource({
        sourceType: "data-dir",
        name: "stories",
        description: "Local stories skill.",
        rootPath: overrideSkillRoot,
      }),
    ]);
    expect(warnings).toEqual([]);
    expect(debugs).toEqual([
      expect.objectContaining({
        message:
          "Lower-priority injected skill overridden by higher-priority skill",
      }),
    ]);
  });

  it("lets earlier inherited skill roots override later inherited roots", async () => {
    const dataDir = await makeTempDir();
    const parentSkillsRootPath = path.join(dataDir, "parent-skills");
    const prodSkillsRootPath = path.join(dataDir, "prod-skills");
    const parentSkillRoot = await writeSkill({
      rootPath: parentSkillsRootPath,
      name: "stories",
      description: "Parent stories skill.",
    });
    await writeSkill({
      rootPath: prodSkillsRootPath,
      name: "stories",
      description: "Prod stories skill.",
    });
    const { logger, debugs, warnings } = createCapturingLogger();

    const sources = await resolveInjectedSkillSources(logger, {
      additionalSkillsRootPaths: [parentSkillsRootPath, prodSkillsRootPath],
      dataDir,
    });

    expect(sources).toEqual([
      await expectedTreeSource({
        sourceType: "data-dir",
        name: "stories",
        description: "Parent stories skill.",
        rootPath: parentSkillRoot,
      }),
    ]);
    expect(warnings).toEqual([]);
    expect(debugs).toEqual([
      expect.objectContaining({
        message:
          "Lower-priority injected skill overridden by higher-priority skill",
      }),
    ]);
  });

  it("lets a project skill override global skills with the same name", async () => {
    const dataDir = await makeTempDir();
    const workspacePath = await makeTempDir();
    await writeSkill({
      rootPath: path.join(dataDir, "skills"),
      name: "bb-cli",
      description: "User copy.",
    });
    const projectSkillRoot = await writeSkill({
      rootPath: path.join(workspacePath, ".bb", "skills"),
      name: "bb-cli",
      description: "Project copy.",
    });
    const { logger, warnings } = createCapturingLogger();
    const projectSkillSource = resolveProjectSkillSourceFromContent(logger, {
      candidatePath: projectSkillRoot,
      content: await readFile(path.join(projectSkillRoot, "SKILL.md"), "utf8"),
      directoryName: "bb-cli",
    });
    expect(projectSkillSource).not.toBeNull();

    const sources = await resolveInjectedSkillSources(logger, {
      dataDir,
      projectSkillSources:
        projectSkillSource === null ? [] : [projectSkillSource],
    });

    expect(sources).toEqual([
      {
        kind: "workspace-path",
        sourceType: "project",
        name: "bb-cli",
        description: "Project copy.",
        sourceRootPath: projectSkillRoot,
        skillFilePath: path.join(projectSkillRoot, "SKILL.md"),
      },
    ]);
    expect(warnings).toEqual([]);
  });

  it("resolves the bundled built-in skills root with valid built-in skills", async () => {
    const dataDir = await makeTempDir();
    const { logger, warnings } = createCapturingLogger();

    const sources = (
      await resolveServerOwnedSkillCatalogEntries({
        builtinSkillsRootPath: resolveBuiltinSkillsRootPath(),
        dataDir,
        logger,
        skillTreeRegistry: new SkillTreeRegistry(),
      })
    )
      .filter((entry) => entry.provenance.kind === "builtin")
      .map((entry) => entry.runtimeSource);

    const builtinNames = sources.map((source) => source.name);
    expect(builtinNames).toContain("bb-cli");
    expect(builtinNames).toContain("publish-a-plugin");
    for (const source of sources) {
      expect(source.sourceType).toBe("builtin");
      expect(source.description.trim().length).toBeGreaterThan(0);
    }
    expect(warnings).toEqual([]);
  });

  it("lists server-owned user and built-in copies independently", async () => {
    const root = await makeTempDir();
    const dataDir = path.join(root, "data");
    const builtinSkillsRootPath = path.join(root, "builtins");
    await writeSkill({
      rootPath: builtinSkillsRootPath,
      name: "review",
      description: "Built-in review.",
    });
    await writeSkill({
      rootPath: path.join(dataDir, "skills"),
      name: "review",
      description: "User review.",
    });
    const { logger } = createCapturingLogger();
    const entries = await resolveServerOwnedSkillCatalogEntries({
      builtinSkillsRootPath,
      dataDir,
      logger,
      skillTreeRegistry: new SkillTreeRegistry(),
    });

    expect(entries.map((entry) => entry.provenance.kind)).toEqual([
      "builtin",
      "user",
    ]);
    expect(entries.map((entry) => entry.runtimeSource.description)).toEqual([
      "Built-in review.",
      "User review.",
    ]);
  });
});

describe("SkillTreeRegistry", () => {
  it("keeps a shared treeHash resolvable when one of the roots is modified", async () => {
    const temp = await makeTempDir();
    const rootA = await writeSkill({
      rootPath: path.join(temp, "first"),
      name: "shared-skill",
      description: "Identical skill.",
    });
    const rootB = await writeSkill({
      rootPath: path.join(temp, "second"),
      name: "shared-skill",
      description: "Identical skill.",
    });

    const registry = new SkillTreeRegistry();
    const manifestA = await registry.readTree(rootA);
    const manifestB = await registry.readTree(rootB);
    expect(manifestB.treeHash).toBe(manifestA.treeHash);

    await writeSkill({
      rootPath: path.join(temp, "second"),
      name: "shared-skill",
      description: "Modified second copy.",
    });
    const updatedB = await registry.readTree(rootB);
    expect(updatedB.treeHash).not.toBe(manifestA.treeHash);

    expect(registry.resolve(manifestA.treeHash)).toBe(rootA);
    expect(registry.manifest(manifestA.treeHash)?.rootPath).toBe(rootA);
    expect(registry.resolve(updatedB.treeHash)).toBe(rootB);
    expect(registry.manifest(updatedB.treeHash)?.rootPath).toBe(rootB);

    await writeSkill({
      rootPath: path.join(temp, "first"),
      name: "shared-skill",
      description: "Modified first copy.",
    });
    const updatedA = await registry.readTree(rootA);
    expect(updatedA.treeHash).not.toBe(manifestA.treeHash);
    expect(registry.resolve(manifestA.treeHash)).toBeUndefined();
    expect(registry.manifest(manifestA.treeHash)).toBeUndefined();
  });

  it("keeps a shared treeHash resolvable until its last root is evicted by LRU", async () => {
    const temp = await makeTempDir();
    const rootA = await writeSkill({
      rootPath: path.join(temp, "first"),
      name: "shared-skill",
      description: "Identical skill.",
    });
    const rootB = await writeSkill({
      rootPath: path.join(temp, "second"),
      name: "shared-skill",
      description: "Identical skill.",
    });

    const registry = new SkillTreeRegistry();
    const manifestA = await registry.readTree(rootA);
    const manifestB = await registry.readTree(rootB);
    expect(manifestB.treeHash).toBe(manifestA.treeHash);

    const fillerRoots = await mapFilesConcurrently(
      Array.from({ length: 4_096 }, (_, index) => index),
      (index) =>
        writeSkill({
          rootPath: path.join(temp, `filler-${index}`),
          name: "filler-skill",
          description: `Filler skill ${index}.`,
        }),
    );

    for (const fillerRoot of fillerRoots.slice(0, 4_095)) {
      await registry.readTree(fillerRoot);
    }

    expect(registry.resolve(manifestA.treeHash)).toBe(rootB);
    expect(registry.manifest(manifestA.treeHash)?.rootPath).toBe(rootB);

    await registry.readTree(fillerRoots[4_095]!);

    expect(registry.resolve(manifestA.treeHash)).toBeUndefined();
    expect(registry.manifest(manifestA.treeHash)).toBeUndefined();
  });
});
