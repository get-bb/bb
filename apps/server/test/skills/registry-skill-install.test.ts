import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const spawnMock = vi.hoisted(() => vi.fn());
vi.mock("@bb/process-utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@bb/process-utils")>()),
  spawnHostProcess: spawnMock,
}));

import { installServerRegistrySkill } from "../../src/services/skills/registry-skill-install.js";
import { SkillTreeRegistry } from "../../src/services/skills/injected-skills.js";
import {
  readRegistrySkillProvenance,
  REGISTRY_SKILL_PROVENANCE_FILE_NAME,
} from "../../src/services/skills/registry-skill-provenance.js";

afterEach(() => {
  spawnMock.mockReset();
});

interface SkillFixtureFile {
  path: string;
  content: string;
  mode: number;
}

const manyFiles: SkillFixtureFile[] = [
  { path: "scripts/run.sh", content: "#!/bin/sh\necho run\n", mode: 0o755 },
  ...Array.from({ length: 300 }, (_, index) => ({
    path: `assets/group-${index % 3}/file-${String(index).padStart(3, "0")}.txt`,
    content: `asset ${String(index).padStart(3, "0")}\n`,
    mode: 0o644,
  })),
];

async function writeSkillFiles(
  skillDirectory: string,
  files: readonly SkillFixtureFile[],
): Promise<void> {
  for (const file of files) {
    const filePath = join(skillDirectory, ...file.path.split("/"));
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, file.content, { mode: file.mode });
  }
}

function stubDownloadedSkill(
  skillId: string,
  body?: string,
  asset?: Buffer,
  files: readonly SkillFixtureFile[] = [],
): void {
  spawnMock.mockImplementation(
    (_command: string, _args: string[], options: { cwd: string }) => {
      const child = new EventEmitter() as EventEmitter & {
        kill: ReturnType<typeof vi.fn>;
        stderr: EventEmitter;
        stdout: EventEmitter;
      };
      child.kill = vi.fn();
      child.stderr = new EventEmitter();
      child.stdout = new EventEmitter();
      void (async () => {
        const skillDirectory = join(options.cwd, ".agents", "skills", skillId);
        await mkdir(skillDirectory, { recursive: true });
        await writeFile(
          join(skillDirectory, "SKILL.md"),
          body ?? `---\nname: ${skillId}\ndescription: Test skill.\n---\n`,
        );
        if (asset !== undefined) {
          await mkdir(join(skillDirectory, "assets"));
          await writeFile(join(skillDirectory, "assets", "example.bin"), asset);
        }
        await writeSkillFiles(skillDirectory, files);
        child.emit("close", 0);
      })();
      return child;
    },
  );
}

async function writeUntaggedSkill(args: {
  dataDir: string;
  skillId: string;
  body?: string;
}): Promise<string> {
  const skillDirectory = join(args.dataDir, "skills", args.skillId);
  await mkdir(skillDirectory, { recursive: true });
  await writeFile(
    join(skillDirectory, "SKILL.md"),
    args.body ?? `---\nname: ${args.skillId}\ndescription: Test skill.\n---\n`,
  );
  return skillDirectory;
}

describe("installServerRegistrySkill", () => {
  it("atomically persists the exact registry entry provenance", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "bb-registry-install-test-"));
    try {
      stubDownloadedSkill("find-skills");

      const result = await installServerRegistrySkill({
        dataDir,
        packageRef: "vercel-labs/skills",
        registrySkillId: "github.com/vercel-labs/skills/find-skills",
        skillId: "find-skills",
      });
      const skillDirectory = join(dataDir, "skills", "find-skills");

      expect(result.filePath).toBe(join(skillDirectory, "SKILL.md"));
      expect(readRegistrySkillProvenance(skillDirectory)).toBe(
        "github.com/vercel-labs/skills/find-skills",
      );
      expect(
        (await stat(join(skillDirectory, REGISTRY_SKILL_PROVENANCE_FILE_NAME)))
          .mode & 0o777,
      ).toBe(0o444);
      expect(
        (await new SkillTreeRegistry().readTree(skillDirectory)).files,
      ).toEqual([expect.objectContaining({ path: "SKILL.md" })]);
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it("installs a skill whose supporting assets exceed 10 MiB", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "bb-registry-assets-test-"));
    try {
      const asset = Buffer.alloc(11 * 1024 * 1024);
      stubDownloadedSkill("find-skills", undefined, asset);

      await installServerRegistrySkill({
        dataDir,
        packageRef: "vercel-labs/skills",
        registrySkillId: "github.com/vercel-labs/skills/find-skills",
        skillId: "find-skills",
      });

      expect(
        (
          await stat(
            join(dataDir, "skills", "find-skills", "assets", "example.bin"),
          )
        ).size,
      ).toBe(asset.length);
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32")(
    "rejects a downloaded file name that the host daemon refuses to stage",
    async () => {
      const dataDir = await mkdtemp(
        join(tmpdir(), "bb-registry-unsafe-name-test-"),
      );
      try {
        stubDownloadedSkill("find-skills", undefined, undefined, [
          { path: "assets/a\\b.svg", content: "<svg/>", mode: 0o644 },
        ]);

        await expect(
          installServerRegistrySkill({
            dataDir,
            packageRef: "vercel-labs/skills",
            registrySkillId: "github.com/vercel-labs/skills/find-skills",
            skillId: "find-skills",
          }),
        ).rejects.toMatchObject({
          status: 422,
          body: {
            code: "registry_skill_invalid",
            message: "Skill tree entry has unsafe path: assets/a\\b.svg",
          },
        });
        expect(existsSync(join(dataDir, "skills", "find-skills"))).toBe(false);
      } finally {
        await rm(dataDir, { recursive: true, force: true });
      }
    },
  );

  it("runs the skills CLI through the bundled npx instead of PATH", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "bb-registry-npx-test-"));
    const originalElectronRunAsNode = process.env.ELECTRON_RUN_AS_NODE;
    process.env.ELECTRON_RUN_AS_NODE = "1";
    try {
      stubDownloadedSkill("find-skills");

      await installServerRegistrySkill({
        dataDir,
        packageRef: "vercel-labs/skills",
        registrySkillId: "github.com/vercel-labs/skills/find-skills",
        skillId: "find-skills",
      });

      const [command, args, options] = spawnMock.mock.calls[0] as [
        string,
        string[],
        { env: NodeJS.ProcessEnv },
      ];
      expect(command).toBe(process.execPath);
      expect(args[0]).toMatch(/npx-cli\.js$/u);
      expect(existsSync(args[0])).toBe(true);
      expect(options.env.ELECTRON_RUN_AS_NODE).toBe("1");
    } finally {
      if (originalElectronRunAsNode === undefined) {
        delete process.env.ELECTRON_RUN_AS_NODE;
      } else {
        process.env.ELECTRON_RUN_AS_NODE = originalElectronRunAsNode;
      }
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it("adopts an exact untagged pre-provenance install", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "bb-registry-adopt-test-"));
    try {
      const skillDirectory = await writeUntaggedSkill({
        dataDir,
        skillId: "find-skills",
      });
      stubDownloadedSkill("find-skills");

      const result = await installServerRegistrySkill({
        dataDir,
        packageRef: "vercel-labs/skills",
        registrySkillId: "github.com/vercel-labs/skills/find-skills",
        skillId: "find-skills",
      });

      expect(result.filePath).toBe(join(skillDirectory, "SKILL.md"));
      expect(readRegistrySkillProvenance(skillDirectory)).toBe(
        "github.com/vercel-labs/skills/find-skills",
      );
      expect(await readFile(result.filePath, "utf8")).toBe(
        `---\nname: find-skills\ndescription: Test skill.\n---\n`,
      );
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it("protects a differing manually-authored skill at the canonical path", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "bb-registry-conflict-test-"));
    try {
      const skillDirectory = await writeUntaggedSkill({
        dataDir,
        skillId: "find-skills",
        body: `---\nname: find-skills\ndescription: Manual skill.\n---\nKeep my local instructions.\n`,
      });
      stubDownloadedSkill("find-skills");

      await expect(
        installServerRegistrySkill({
          dataDir,
          packageRef: "vercel-labs/skills",
          registrySkillId: "github.com/vercel-labs/skills/find-skills",
          skillId: "find-skills",
        }),
      ).rejects.toMatchObject({
        status: 409,
        body: { code: "skill_install_conflict" },
      });
      expect(readRegistrySkillProvenance(skillDirectory)).toBeNull();
      expect(
        await readFile(join(skillDirectory, "SKILL.md"), "utf8"),
      ).toContain("Keep my local instructions.");
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it("installs every file of a many-file skill with its mode", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "bb-registry-many-test-"));
    try {
      stubDownloadedSkill("find-skills", undefined, undefined, manyFiles);

      await installServerRegistrySkill({
        dataDir,
        packageRef: "vercel-labs/skills",
        registrySkillId: "github.com/vercel-labs/skills/find-skills",
        skillId: "find-skills",
      });

      const skillDirectory = join(dataDir, "skills", "find-skills");
      for (const file of manyFiles) {
        const filePath = join(skillDirectory, ...file.path.split("/"));
        expect(await readFile(filePath, "utf8")).toBe(file.content);
        if (process.platform !== "win32") {
          expect((await stat(filePath)).mode & 0o777).toBe(file.mode);
        }
      }
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it("protects an untagged copy that differs in one same-size file deep in a large tree", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "bb-registry-deep-test-"));
    try {
      const skillDirectory = await writeUntaggedSkill({
        dataDir,
        skillId: "find-skills",
      });
      const edited = manyFiles.map((file) =>
        file.path === "assets/group-1/file-250.txt"
          ? { ...file, content: "asset XYZ\n" }
          : file,
      );
      await writeSkillFiles(skillDirectory, edited);
      stubDownloadedSkill("find-skills", undefined, undefined, manyFiles);

      await expect(
        installServerRegistrySkill({
          dataDir,
          packageRef: "vercel-labs/skills",
          registrySkillId: "github.com/vercel-labs/skills/find-skills",
          skillId: "find-skills",
        }),
      ).rejects.toMatchObject({
        status: 409,
        body: { code: "skill_install_conflict" },
      });
      expect(readRegistrySkillProvenance(skillDirectory)).toBeNull();
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it("does not adopt an untagged tree containing a symlink", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "bb-registry-symlink-test-"));
    try {
      const skillDirectory = await writeUntaggedSkill({
        dataDir,
        skillId: "find-skills",
      });
      const outsidePath = join(dataDir, "outside.txt");
      await writeFile(outsidePath, "outside\n");
      await symlink(outsidePath, join(skillDirectory, "outside-link"));
      stubDownloadedSkill("find-skills");

      await expect(
        installServerRegistrySkill({
          dataDir,
          packageRef: "vercel-labs/skills",
          registrySkillId: "github.com/vercel-labs/skills/find-skills",
          skillId: "find-skills",
        }),
      ).rejects.toMatchObject({
        status: 409,
        body: { code: "skill_install_conflict" },
      });
      expect(readRegistrySkillProvenance(skillDirectory)).toBeNull();
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it("rejects a traversing skill id before spawning the installer", async () => {
    const dataDir = await mkdtemp(
      join(tmpdir(), "bb-registry-traversal-test-"),
    );
    try {
      await expect(
        installServerRegistrySkill({
          dataDir,
          packageRef: "vercel-labs/skills",
          registrySkillId: "github.com/vercel-labs/skills/find-skills",
          skillId: "../find-skills",
        }),
      ).rejects.toMatchObject({
        status: 400,
        body: { code: "invalid_registry_skill" },
      });
      expect(spawnMock).not.toHaveBeenCalled();
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it("rejects malformed downloaded skill metadata without adopting it", async () => {
    const dataDir = await mkdtemp(
      join(tmpdir(), "bb-registry-malformed-test-"),
    );
    try {
      stubDownloadedSkill(
        "find-skills",
        `---\nname: a-different-skill\ndescription: Test skill.\n---\n`,
      );

      await expect(
        installServerRegistrySkill({
          dataDir,
          packageRef: "vercel-labs/skills",
          registrySkillId: "github.com/vercel-labs/skills/find-skills",
          skillId: "find-skills",
        }),
      ).rejects.toMatchObject({
        status: 422,
        body: { code: "registry_skill_invalid" },
      });
      expect(
        readRegistrySkillProvenance(join(dataDir, "skills", "find-skills")),
      ).toBeNull();
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });
});
