import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ProviderNativeRoot,
  ProviderNativeRootSet,
  ProviderNativeRoots,
} from "@bb/domain";
import type {
  DiscoveredSkill,
  HostNativeRootScan,
} from "@bb/host-daemon-contract";
import { discoverSkills, type SkillScanRoot } from "../command-discovery.js";
import {
  CommandDispatchError,
  type CommandDispatchOptions,
} from "../command-dispatch-support.js";
import {
  deleteHostSkill,
  listHostSkills,
  listSharedSkills,
  resolveSkillScanRoots,
  writeHostSkill,
} from "./list-skills.js";

interface WorkspaceFixture {
  cwd: string;
  dataDir: string;
  homeDir: string;
}

let tempRoot: string;

async function writeSkill(filePath: string, name: string): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(
    filePath,
    `---\nname: ${name}\ndescription: ${name} skill\n---\n`,
    "utf8",
  );
}

async function makeWorkspaceFixture(): Promise<WorkspaceFixture> {
  const cwd = path.join(tempRoot, "workspace");
  const dataDir = path.join(tempRoot, "bb-data");
  const homeDir = path.join(tempRoot, "home");
  await mkdir(cwd, { recursive: true });
  await mkdir(dataDir, { recursive: true });
  await mkdir(homeDir, { recursive: true });
  return { cwd, dataDir, homeDir };
}

function declared(
  rootPath: string,
  options: Partial<Omit<ProviderNativeRoot, "path">> = {},
): ProviderNativeRoot {
  return {
    path: rootPath,
    recursive: false,
    ancestors: false,
    namePrefix: "",
    ...options,
  };
}

function skillRoots(
  skills: Partial<ProviderNativeRoots>,
): ProviderNativeRootSet {
  return {
    skills: { user: [], project: [], ...skills },
    commands: { user: [], project: [] },
    resolved: { skills: [], commands: [] },
  };
}

const AGENT_SKILL_ROOTS = skillRoots({
  project: [declared(".agent/skills")],
  user: [declared(".agent/skills")],
});

async function listSkills(
  fixture: WorkspaceFixture,
  cwd: string | null,
  nativeRoots: ProviderNativeRootSet,
  providerId = "test-provider",
): Promise<DiscoveredSkill[]> {
  return discoverSkills({
    roots: await resolveSkillScanRoots({
      providerId,
      cwd,
      homeDir: fixture.homeDir,
      nativeRoots,
    }),
  });
}

function byName(
  skills: DiscoveredSkill[],
  name: string,
): DiscoveredSkill | undefined {
  return skills.find((skill) => skill.name === name);
}

beforeEach(async () => {
  tempRoot = await mkdtemp(path.join(tmpdir(), "bb-list-skills-"));
});

afterEach(async () => {
  await rm(tempRoot, { recursive: true, force: true });
});

type PluginHost = NonNullable<CommandDispatchOptions["pluginHost"]>;

function listingOptions(pluginHost: PluginHost | undefined): {
  options: Pick<CommandDispatchOptions, "logger" | "pluginHost">;
  warn: ReturnType<typeof vi.fn>;
} {
  const warn = vi.fn();
  return {
    options: {
      logger: { debug: vi.fn(), warn },
      ...(pluginHost === undefined ? {} : { pluginHost }),
    },
    warn,
  };
}

function scan(
  providerId: string,
  roots: Partial<ProviderNativeRoots>,
  resolverPluginId: string | null = null,
): HostNativeRootScan {
  return {
    providerId,
    declaredRoots: {
      skills: { user: [], project: [], ...roots },
      commands: { user: [], project: [] },
    },
    resolver:
      resolverPluginId === null
        ? null
        : {
            pluginId: resolverPluginId,
            generation: "gen-1",
            artifact: { digest: "a".repeat(64), byteLength: 1 },
          },
  };
}

describe("listHostSkills", () => {
  it("checks nested workspace boundaries independently for the same skills directory", async () => {
    const { cwd } = await makeWorkspaceFixture();
    const repo = path.join(tempRoot, "repo");
    const pkg = path.join(repo, "pkg");
    const shared = path.join(repo, "shared", "deploy");
    const skills = path.join(pkg, "skills");
    await writeSkill(path.join(shared, "SKILL.md"), "deploy");
    await writeSkill(path.join(skills, "review", "SKILL.md"), "review");
    await symlink(shared, path.join(skills, "deploy"), "dir");

    const narrow = { folderPath: pkg, relativePath: "skills" };
    const broad = { folderPath: repo, relativePath: "pkg/skills" };
    for (const additionalSkillRoots of [
      [narrow, broad],
      [broad, narrow],
    ]) {
      const found = await listSharedSkills({
        cwd,
        roots: { user: [], project: [] },
        additionalSkillRoots,
      });
      expect(found.map((skill) => skill.name).sort()).toEqual([
        "deploy",
        "review",
      ]);
      expect(byName(found, "deploy")?.workspaceFolder).toBe(repo);
    }
  });

  it("keeps a contributed project skill when a user root links to the same directory", async () => {
    const { cwd, homeDir } = await makeWorkspaceFixture();
    const folderPath = path.join(tempRoot, "worktree");
    const root = path.join(folderPath, "skills");
    await writeSkill(path.join(root, "deploy", "SKILL.md"), "deploy");
    await symlink(root, path.join(homeDir, "alias"), "dir");
    vi.stubEnv("HOME", homeDir);
    vi.stubEnv("USERPROFILE", homeDir);
    try {
      const skills = await listSharedSkills({
        cwd,
        roots: { user: [declared("alias")], project: [] },
        additionalSkillRoots: [{ folderPath, relativePath: "skills" }],
      });
      expect(skills.map((skill) => skill.rootKind)).toEqual([
        "shared-user",
        "shared-project",
      ]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("scans each contributed directory once and confines links to its workspace folder", async () => {
    const { cwd } = await makeWorkspaceFixture();
    const folderPath = path.join(tempRoot, "worktree");
    const shallow = path.join(folderPath, "skills");
    const deep = path.join(folderPath, ".team", "common", "skills");
    const outside = path.join(tempRoot, "private");
    await writeSkill(path.join(shallow, "review", "SKILL.md"), "review");
    const inWorktree = path.join(folderPath, "shared-review");
    await writeSkill(path.join(inWorktree, "SKILL.md"), "review");
    await mkdir(deep, { recursive: true });
    await symlink(inWorktree, path.join(deep, "review"), "dir");
    await writeSkill(path.join(outside, "secret", "SKILL.md"), "secret");
    await symlink(deep, path.join(folderPath, "alias"), "dir");
    await symlink(outside, path.join(folderPath, "escape"), "dir");
    await symlink(
      path.join(outside, "secret"),
      path.join(shallow, "secret"),
      "dir",
    );

    const list = () =>
      listHostSkills(
        {
          type: "host.list_skills",
          cwd,
          providers: [],
          sharedRoots: { user: [], project: [] },
          additionalSkillRoots: [
            "skills",
            ".team/common/skills",
            "alias",
            "escape",
          ].map((relativePath) => ({ folderPath, relativePath })),
          resolution: { contributedEnv: [], timeoutMs: 5_000 },
        },
        listingOptions(undefined).options,
        new AbortController().signal,
      );

    const { sharedSkills } = await list();
    expect(sharedSkills.map((skill) => skill.filePath)).toEqual([
      path.join(shallow, "review", "SKILL.md"),
      path.join(deep, "review", "SKILL.md"),
    ]);
    expect(new Set(sharedSkills.map((skill) => skill.id)).size).toBe(2);
    const linked = path.join(deep, "review");
    await unlink(linked);
    await symlink(path.join(outside, "secret"), linked, "dir");
    expect((await list()).sharedSkills.map((skill) => skill.filePath)).toEqual([
      path.join(shallow, "review", "SKILL.md"),
    ]);
  });

  it("lists the bb project root once, the shared roots, and each provider's roots in one call", async () => {
    const fixture = await makeWorkspaceFixture();
    vi.stubEnv("HOME", fixture.homeDir);
    vi.stubEnv("USERPROFILE", fixture.homeDir);
    const vendorRoot = path.join(fixture.homeDir, ".vendor", "skills");
    await writeSkill(
      path.join(fixture.cwd, ".bb", "skills", "proj-bb", "SKILL.md"),
      "proj-bb",
    );
    await writeSkill(
      path.join(fixture.homeDir, ".agents", "skills", "shared", "SKILL.md"),
      "shared",
    );
    await writeSkill(
      path.join(fixture.homeDir, ".one", "skills", "one", "SKILL.md"),
      "one",
    );
    await writeSkill(path.join(vendorRoot, "vendor", "SKILL.md"), "vendor");
    const call = vi.fn<PluginHost["call"]>(async () => ({
      output: {
        skills: [
          {
            path: vendorRoot,
            origin: "user",
            recursive: false,
            ancestors: false,
            namePrefix: "",
            shape: "skills",
          },
        ],
        commands: [],
      },
    }));
    const { options } = listingOptions({ call, cancel: vi.fn() });

    try {
      const result = await listHostSkills(
        {
          type: "host.list_skills",
          cwd: fixture.cwd,
          providers: [
            scan("one", { user: [declared(".one/skills")] }),
            scan("resolving", {}, "provider-resolving"),
          ],
          sharedRoots: { user: [declared(".agents/skills")], project: [] },
          resolution: { contributedEnv: [], timeoutMs: 5_000 },
        },
        options,
        new AbortController().signal,
      );

      expect(result.workspaceSkills.map((skill) => skill.name)).toEqual([
        "proj-bb",
      ]);
      expect(result.workspaceSkills[0]?.rootKind).toBe("bb-project");
      expect(result.sharedSkills.map((skill) => skill.rootKind)).toEqual([
        "shared-user",
      ]);
      expect(
        result.providers.map((provider) => ({
          providerId: provider.providerId,
          names: provider.skills.map((skill) => skill.name),
        })),
      ).toEqual([
        { providerId: "one", names: ["one"] },
        { providerId: "resolving", names: ["vendor"] },
      ]);
      expect(call).toHaveBeenCalledTimes(1);
      expect(call.mock.calls[0]?.[0]).toMatchObject({
        type: "plugin.host.call",
        pluginId: "provider-resolving",
        generation: "gen-1",
        method: "resolveNativeRoots",
        input: { providerId: "resolving", cwd: fixture.cwd },
        timeoutMs: 5_000,
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("scans the declared roots only, and warns, when the resolver fails, answers malformed roots, or has no runtime", async () => {
    const fixture = await makeWorkspaceFixture();
    await writeSkill(
      path.join(fixture.cwd, ".resolving", "skills", "declared", "SKILL.md"),
      "declared",
    );
    const command = {
      type: "host.list_skills" as const,
      cwd: fixture.cwd,
      providers: [
        scan(
          "resolving",
          { project: [declared(".resolving/skills")] },
          "provider-resolving",
        ),
      ],
      sharedRoots: { user: [], project: [] },
      resolution: { contributedEnv: [], timeoutMs: 5_000 },
    };
    const answers: Array<PluginHost | undefined> = [
      {
        call: async () => {
          throw new Error("plugin.json is not valid JSON");
        },
        cancel: vi.fn(),
      },
      {
        call: async () => ({
          output: { skills: [{ path: "relative/skills", origin: "user" }] },
        }),
        cancel: vi.fn(),
      },
      undefined,
    ];
    for (const pluginHost of answers) {
      const { options, warn } = listingOptions(pluginHost);
      const result = await listHostSkills(
        command,
        options,
        new AbortController().signal,
      );
      expect(result.providers[0]?.skills.map((skill) => skill.name)).toEqual([
        "declared",
      ]);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]?.[0]).toMatchObject({
        pluginId: "provider-resolving",
        providerId: "resolving",
      });
    }
  });

  it("cancels the resolver call when the listing is cancelled", async () => {
    const fixture = await makeWorkspaceFixture();
    const abort = new AbortController();
    const cancel = vi.fn<PluginHost["cancel"]>(() => ({ cancelled: true }));
    const call = vi.fn<PluginHost["call"]>(async () => {
      abort.abort();
      return { output: { skills: [], commands: [] } };
    });
    const { options } = listingOptions({ call, cancel });

    await listHostSkills(
      {
        type: "host.list_skills",
        cwd: fixture.cwd,
        providers: [scan("resolving", {}, "provider-resolving")],
        sharedRoots: { user: [], project: [] },
        resolution: { contributedEnv: [], timeoutMs: 5_000 },
      },
      options,
      abort.signal,
    );

    expect(cancel).toHaveBeenCalledWith({
      type: "plugin.host.cancel",
      pluginId: "provider-resolving",
      generation: "gen-1",
      callId: call.mock.calls[0]?.[0].callId,
    });
  });
});

describe("resolveSkillScanRoots + discoverSkills", () => {
  it("classifies the declared provider roots only, leaving the bb project root to the workspace listing", async () => {
    const fixture = await makeWorkspaceFixture();
    const files = {
      "proj-bb": path.join(fixture.cwd, ".bb", "skills", "proj-bb", "SKILL.md"),
      "data-bb": path.join(fixture.dataDir, "skills", "data-bb", "SKILL.md"),
      "proj-agent": path.join(
        fixture.cwd,
        ".agent",
        "skills",
        "proj-agent",
        "SKILL.md",
      ),
      "user-agent": path.join(
        fixture.homeDir,
        ".agent",
        "skills",
        "user-agent",
        "SKILL.md",
      ),
    };
    for (const [name, filePath] of Object.entries(files)) {
      await writeSkill(filePath, name);
    }

    const skills = await listSkills(fixture, fixture.cwd, AGENT_SKILL_ROOTS);

    expect(byName(skills, "proj-bb")).toBeUndefined();
    expect(byName(skills, "data-bb")).toBeUndefined();
    expect(byName(skills, "proj-agent")?.rootKind).toBe("provider-project");
    expect(byName(skills, "user-agent")?.rootKind).toBe("provider-user");
    expect(byName(skills, "user-agent")?.filePath).toBe(files["user-agent"]);
  });

  it("keeps a declared provider skill's ID stable when the workspace root moves", async () => {
    const roots = skillRoots({ project: [declared(".agent/skills")] });
    const ids: string[] = [];
    for (const checkout of ["checkout-a", "checkout-b"]) {
      const cwd = path.join(tempRoot, checkout);
      await writeSkill(
        path.join(cwd, ".agent", "skills", "review", "SKILL.md"),
        "review",
      );
      const skills = await listSkills(
        { cwd, dataDir: "", homeDir: path.join(tempRoot, "home") },
        cwd,
        roots,
      );
      ids.push(byName(skills, "review")?.id ?? "");
    }
    expect(ids[0]).toMatch(/^skill_/u);
    expect(ids[0]).toBe(ids[1]);
  });

  it("drops project roots when cwd is null", async () => {
    const fixture = await makeWorkspaceFixture();
    await writeSkill(
      path.join(fixture.cwd, ".bb", "skills", "proj-bb", "SKILL.md"),
      "proj-bb",
    );
    await writeSkill(
      path.join(fixture.cwd, ".agent", "skills", "proj-agent", "SKILL.md"),
      "proj-agent",
    );
    await writeSkill(
      path.join(fixture.homeDir, ".agent", "skills", "user-agent", "SKILL.md"),
      "user-agent",
    );

    const skills = await listSkills(fixture, null, AGENT_SKILL_ROOTS);

    expect(skills.map((skill) => skill.name)).toEqual(["user-agent"]);
  });

  it("classifies repository and nested ancestor roots as provider project skills with distinct IDs", async () => {
    const fixture = await makeWorkspaceFixture();
    const cwd = path.join(fixture.cwd, "packages", "app");
    await mkdir(path.join(fixture.cwd, ".git"), { recursive: true });
    await mkdir(cwd, { recursive: true });
    await writeSkill(
      path.join(
        fixture.cwd,
        ".agents",
        "skills",
        "repository-skill",
        "SKILL.md",
      ),
      "repository-skill",
    );
    await writeSkill(
      path.join(cwd, ".agents", "skills", "nested-skill", "SKILL.md"),
      "nested-skill",
    );
    await writeSkill(
      path.join(fixture.cwd, ".agents", "skills", "review", "SKILL.md"),
      "review",
    );
    await writeSkill(
      path.join(cwd, ".agents", "skills", "review", "SKILL.md"),
      "review",
    );

    const skills = await listSkills(
      fixture,
      cwd,
      skillRoots({
        project: [declared(".agents/skills", { ancestors: true })],
      }),
    );

    expect(byName(skills, "repository-skill")?.rootKind).toBe(
      "provider-project",
    );
    expect(byName(skills, "nested-skill")?.rootKind).toBe("provider-project");
    const reviews = skills.filter((skill) => skill.name === "review");
    expect(reviews).toHaveLength(2);
    expect(new Set(reviews.map((skill) => skill.id)).size).toBe(2);
  });

  it.each([false, true])(
    "marks followed user skill directory and SKILL.md symlinks as linked (recursive: %s)",
    async (recursive) => {
      const fixture = await makeWorkspaceFixture();
      const skillsRoot = path.join(fixture.homeDir, ".agent", "skills");
      const linkedDirectoryTarget = path.join(tempRoot, "linked-skill-target");
      await writeSkill(
        path.join(linkedDirectoryTarget, "SKILL.md"),
        "linked-directory",
      );
      await mkdir(skillsRoot, { recursive: true });
      await symlink(
        linkedDirectoryTarget,
        path.join(skillsRoot, "linked-directory"),
      );

      const linkedFileTarget = path.join(tempRoot, "linked-skill-file.md");
      await writeSkill(linkedFileTarget, "linked-file");
      const linkedFileRoot = path.join(skillsRoot, "linked-file");
      await mkdir(linkedFileRoot, { recursive: true });
      await symlink(linkedFileTarget, path.join(linkedFileRoot, "SKILL.md"));
      await writeSkill(path.join(skillsRoot, "plain", "SKILL.md"), "plain");

      const skills = await listSkills(
        fixture,
        fixture.cwd,
        skillRoots({ user: [declared(".agent/skills", { recursive })] }),
      );

      expect(byName(skills, "linked-directory")).toMatchObject({
        filePath: path.join(skillsRoot, "linked-directory", "SKILL.md"),
        linked: true,
      });
      expect(byName(skills, "linked-file")?.linked).toBe(true);
      expect(byName(skills, "plain")?.linked).toBe(false);
    },
  );

  it("classifies a prefixed declared root as a plugin root", async () => {
    const fixture = await makeWorkspaceFixture();
    await writeSkill(
      path.join(fixture.homeDir, "tools", "skills", "release", "SKILL.md"),
      "release",
    );

    const skills = await listSkills(
      fixture,
      fixture.cwd,
      skillRoots({
        user: [declared("tools/skills", { namePrefix: "release-tools:" })],
      }),
    );

    expect(byName(skills, "release-tools:release")).toMatchObject({
      rootKind: "plugin",
      filePath: path.join(
        fixture.homeDir,
        "tools",
        "skills",
        "release",
        "SKILL.md",
      ),
    });
  });

  it("classifies configured shared user and project roots without the bb project root", async () => {
    const fixture = await makeWorkspaceFixture();
    await writeSkill(
      path.join(fixture.cwd, ".bb", "skills", "bb-project-skill", "SKILL.md"),
      "bb-project-skill",
    );
    await writeSkill(
      path.join(
        fixture.homeDir,
        ".agents",
        "skills",
        "user-shared",
        "SKILL.md",
      ),
      "user-shared",
    );
    await writeSkill(
      path.join(fixture.cwd, ".agents", "skills", "project-shared", "SKILL.md"),
      "project-shared",
    );

    const skills = await listSkills(
      fixture,
      fixture.cwd,
      skillRoots({
        user: [declared(".agents/skills")],
        project: [declared(".agents/skills")],
      }),
      "bb-shared",
    );

    expect(byName(skills, "project-shared")?.rootKind).toBe("shared-project");
    expect(byName(skills, "user-shared")?.rootKind).toBe("shared-user");
    expect(byName(skills, "bb-project-skill")).toBeUndefined();
  });

  it("discovers a project skill through a symlinked shared root", async () => {
    const fixture = await makeWorkspaceFixture();
    await writeSkill(
      path.join(fixture.cwd, ".agents", "skills", "linked-root", "SKILL.md"),
      "linked-root",
    );
    await mkdir(path.join(fixture.cwd, ".shared"), { recursive: true });
    await symlink(
      path.join("..", ".agents", "skills"),
      path.join(fixture.cwd, ".shared", "skills"),
      "dir",
    );

    const skills = await listSkills(
      fixture,
      fixture.cwd,
      skillRoots({ project: [declared(".shared/skills")] }),
      "bb-shared",
    );

    expect(byName(skills, "linked-root")).toMatchObject({
      rootKind: "shared-project",
      linked: true,
    });
  });

  it("classifies a skill through a symlinked recursive .cursor/skills root", async () => {
    const fixture = await makeWorkspaceFixture();
    await writeSkill(
      path.join(fixture.cwd, ".agents", "skills", "impeccable", "SKILL.md"),
      "impeccable",
    );
    await mkdir(path.join(fixture.cwd, ".cursor"), { recursive: true });
    await symlink(
      path.join("..", ".agents", "skills"),
      path.join(fixture.cwd, ".cursor", "skills"),
      "dir",
    );

    const skills = await listSkills(
      fixture,
      fixture.cwd,
      skillRoots({
        project: [declared(".cursor/skills", { recursive: true })],
      }),
    );

    expect(skills.filter((skill) => skill.name === "impeccable")).toHaveLength(
      1,
    );
    expect(byName(skills, "impeccable")).toMatchObject({
      rootKind: "provider-project",
      linked: true,
      filePath: path.join(
        fixture.cwd,
        ".cursor",
        "skills",
        "impeccable",
        "SKILL.md",
      ),
    });
  });
});

describe("discoverSkills marks the linked flag per root shape", () => {
  const USER_SKILL_ROOT = {
    namePrefix: "",
    source: "skill",
    origin: "user",
    identitySeed: "provider-user",
    rootKind: "provider-user",
  } as const;

  async function writeSkillTarget(name: string): Promise<string> {
    const target = path.join(tempRoot, "targets", `${name}.md`);
    await writeSkill(target, name);
    return target;
  }

  async function discoverRoot(
    root: SkillScanRoot,
  ): Promise<[name: string, linked: boolean, filePath: string][]> {
    const skills = await discoverSkills({ roots: [root] });
    return skills.map((skill) => [skill.name, skill.linked, skill.filePath]);
  }

  it("skill-directory: the root directory or its SKILL.md being a symlink", async () => {
    const plainRoot = path.join(tempRoot, "plain-dir");
    await writeSkill(path.join(plainRoot, "SKILL.md"), "plain-dir");
    const linkedRoot = path.join(tempRoot, "linked-dir");
    await symlink(plainRoot, linkedRoot, "dir");
    const fileLinkedRoot = path.join(tempRoot, "file-linked-dir");
    await mkdir(fileLinkedRoot, { recursive: true });
    await symlink(
      await writeSkillTarget("file-linked-dir"),
      path.join(fileLinkedRoot, "SKILL.md"),
    );

    for (const [rootPath, linked] of [
      [plainRoot, false],
      [linkedRoot, true],
      [fileLinkedRoot, true],
    ] as const) {
      expect(
        await discoverRoot({
          ...USER_SKILL_ROOT,
          shape: "skill-directory",
          rootPath,
        }),
      ).toEqual([
        [path.basename(rootPath), linked, path.join(rootPath, "SKILL.md")],
      ]);
    }
  });

  it("skill-file: the SKILL.md itself being a symlink", async () => {
    const plainFile = path.join(tempRoot, "plugin", "SKILL.md");
    await writeSkill(plainFile, "plain-plugin");
    const linkedFile = path.join(tempRoot, "plugin-linked", "SKILL.md");
    await mkdir(path.dirname(linkedFile), { recursive: true });
    await symlink(await writeSkillTarget("linked-plugin"), linkedFile);

    for (const [filePath, name, linked] of [
      [plainFile, "plain-plugin", false],
      [linkedFile, "linked-plugin", true],
    ] as const) {
      expect(
        await discoverRoot({
          ...USER_SKILL_ROOT,
          shape: "skill-file",
          filePath,
          fallbackName: "unused-fallback",
        }),
      ).toEqual([[name, linked, filePath]]);
    }
  });

  it("skill-recursive: the root or a followed nested link being a symlink", async () => {
    const plainRoot = path.join(tempRoot, "recursive");
    await writeSkill(
      path.join(plainRoot, "category", "nested", "SKILL.md"),
      "nested",
    );
    await writeSkill(
      path.join(tempRoot, "nested-link-target", "SKILL.md"),
      "through-nested-link",
    );
    await symlink(
      path.join(tempRoot, "nested-link-target"),
      path.join(plainRoot, "linked-category"),
      "dir",
    );
    const linkedRoot = path.join(tempRoot, "recursive-linked");
    await symlink(plainRoot, linkedRoot, "dir");

    for (const [rootPath, linked] of [
      [plainRoot, false],
      [linkedRoot, true],
    ] as const) {
      expect(
        await discoverRoot({
          ...USER_SKILL_ROOT,
          shape: "skill-recursive",
          rootPath,
        }),
      ).toEqual([
        [
          "nested",
          linked,
          path.join(rootPath, "category", "nested", "SKILL.md"),
        ],
        [
          "linked-category",
          true,
          path.join(rootPath, "linked-category", "SKILL.md"),
        ],
      ]);
    }
  });

  it("skill: the root, the skill entry, or its SKILL.md being a symlink", async () => {
    const rootPath = path.join(tempRoot, "skills");
    await writeSkill(path.join(rootPath, "plain", "SKILL.md"), "plain");
    await writeSkill(
      path.join(tempRoot, "entry-target", "SKILL.md"),
      "entry-linked",
    );
    await symlink(
      path.join(tempRoot, "entry-target"),
      path.join(rootPath, "entry-linked"),
      "dir",
    );
    await mkdir(path.join(rootPath, "file-linked"), { recursive: true });
    await symlink(
      await writeSkillTarget("file-linked"),
      path.join(rootPath, "file-linked", "SKILL.md"),
    );
    const linkedRoot = path.join(tempRoot, "skills-linked");
    await symlink(rootPath, linkedRoot, "dir");

    expect(
      await discoverRoot({ ...USER_SKILL_ROOT, shape: "skill", rootPath }),
    ).toEqual([
      ["entry-linked", true, path.join(rootPath, "entry-linked", "SKILL.md")],
      ["file-linked", true, path.join(rootPath, "file-linked", "SKILL.md")],
      ["plain", false, path.join(rootPath, "plain", "SKILL.md")],
    ]);
    expect(
      (
        await discoverRoot({
          ...USER_SKILL_ROOT,
          shape: "skill",
          rootPath: linkedRoot,
        })
      ).map(([name, linked]) => [name, linked]),
    ).toEqual([
      ["entry-linked", true],
      ["file-linked", true],
      ["plain", true],
    ]);
  });
});

describe("deleteHostSkill", () => {
  it("deletes a bb-user skill directory", async () => {
    const fixture = await makeWorkspaceFixture();
    const skillDir = path.join(fixture.dataDir, "skills", "doomed");
    await writeSkill(path.join(skillDir, "SKILL.md"), "doomed");

    const result = await deleteHostSkill(
      {
        type: "host.delete_skill",
        scope: "bb-user",
        name: "doomed",
        cwd: null,
        rootPath: null,
      },
      { dataDir: fixture.dataDir },
    );

    expect(await stat(skillDir).catch(() => null)).toBeNull();
    expect(result.deletedPath).toContain("doomed");
  });

  it("deletes a bb-project skill directory under cwd/.bb/skills", async () => {
    const fixture = await makeWorkspaceFixture();
    const skillDir = path.join(fixture.cwd, ".bb", "skills", "proj-doomed");
    await writeSkill(path.join(skillDir, "SKILL.md"), "proj-doomed");

    await deleteHostSkill(
      {
        type: "host.delete_skill",
        scope: "bb-project",
        name: "proj-doomed",
        cwd: fixture.cwd,
        rootPath: null,
      },
      { dataDir: fixture.dataDir },
    );

    expect(await stat(skillDir).catch(() => null)).toBeNull();
  });

  it("deletes a user-owned provider skill inside its discovered root", async () => {
    const fixture = await makeWorkspaceFixture();
    const providerRoot = path.join(fixture.homeDir, ".claude", "skills");
    const skillDir = path.join(providerRoot, "notes");
    await writeSkill(path.join(skillDir, "SKILL.md"), "notes");

    await deleteHostSkill(
      {
        type: "host.delete_skill",
        scope: "provider-user",
        name: "notes",
        cwd: null,
        rootPath: providerRoot,
      },
      { dataDir: fixture.dataDir },
    );

    expect(await stat(skillDir).catch(() => null)).toBeNull();
  });

  it("refuses a name that escapes the root via path traversal", async () => {
    const fixture = await makeWorkspaceFixture();
    await expect(
      deleteHostSkill(
        {
          type: "host.delete_skill",
          scope: "bb-user",
          name: "../evil",
          cwd: null,
          rootPath: null,
        },
        { dataDir: fixture.dataDir },
      ),
    ).rejects.toMatchObject({ code: "invalid_skill_name" });
  });

  it("refuses a skill symlinked outside the bb root after realpath", async () => {
    const fixture = await makeWorkspaceFixture();
    const outside = path.join(tempRoot, "outside", "secret");
    await writeSkill(path.join(outside, "SKILL.md"), "secret");
    const skillsRoot = path.join(fixture.dataDir, "skills");
    await mkdir(skillsRoot, { recursive: true });
    await symlink(outside, path.join(skillsRoot, "link"));

    await expect(
      deleteHostSkill(
        {
          type: "host.delete_skill",
          scope: "bb-user",
          name: "link",
          cwd: null,
          rootPath: null,
        },
        { dataDir: fixture.dataDir },
      ),
    ).rejects.toMatchObject({ code: "skill_outside_root" });
    expect(
      await stat(path.join(outside, "SKILL.md")).catch(() => null),
    ).not.toBeNull();
  });

  it("refuses a skill symlinked to a sibling inside the same root", async () => {
    const fixture = await makeWorkspaceFixture();
    const skillsRoot = path.join(fixture.dataDir, "skills");
    await writeSkill(path.join(skillsRoot, "real", "SKILL.md"), "real");
    await symlink(
      path.join(skillsRoot, "real"),
      path.join(skillsRoot, "alias"),
    );

    await expect(
      deleteHostSkill(
        {
          type: "host.delete_skill",
          scope: "bb-user",
          name: "alias",
          cwd: null,
          rootPath: null,
        },
        { dataDir: fixture.dataDir },
      ),
    ).rejects.toMatchObject({ code: "skill_outside_root" });
    expect(
      await stat(path.join(skillsRoot, "real", "SKILL.md")).catch(() => null),
    ).not.toBeNull();
  });

  it("reports skill_not_found for a missing skill", async () => {
    const fixture = await makeWorkspaceFixture();
    await mkdir(path.join(fixture.dataDir, "skills"), { recursive: true });
    await expect(
      deleteHostSkill(
        {
          type: "host.delete_skill",
          scope: "bb-user",
          name: "ghost",
          cwd: null,
          rootPath: null,
        },
        { dataDir: fixture.dataDir },
      ),
    ).rejects.toBeInstanceOf(CommandDispatchError);
  });

  it("refuses a directory that is not a skill (no SKILL.md)", async () => {
    const fixture = await makeWorkspaceFixture();
    const notSkill = path.join(fixture.dataDir, "skills", "plain");
    await mkdir(notSkill, { recursive: true });
    await writeFile(path.join(notSkill, "README.md"), "not a skill", "utf8");

    await expect(
      deleteHostSkill(
        {
          type: "host.delete_skill",
          scope: "bb-user",
          name: "plain",
          cwd: null,
          rootPath: null,
        },
        { dataDir: fixture.dataDir },
      ),
    ).rejects.toMatchObject({ code: "not_a_skill" });
    expect(await stat(notSkill).catch(() => null)).not.toBeNull();
  });
});

describe("writeHostSkill", () => {
  it("atomically replaces a bb skill only at the expected revision", async () => {
    const fixture = await makeWorkspaceFixture();
    const filePath = path.join(fixture.dataDir, "skills", "review", "SKILL.md");
    const original = "---\nname: review\ndescription: Review\n---\n";
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, original, "utf8");
    const revision = createHash("sha256").update(original).digest("hex");

    const written = await writeHostSkill(
      {
        type: "host.write_skill",
        scope: "bb-user",
        name: "review",
        cwd: null,
        content: "# Updated",
        expectedSha256: revision,
      },
      { dataDir: fixture.dataDir },
    );

    expect(written).toMatchObject({
      outcome: "written",
      filePath: await realpath(filePath),
      sha256: createHash("sha256").update("# Updated").digest("hex"),
    });
    expect(await readFile(filePath, "utf8")).toBe("# Updated");

    const stale = await writeHostSkill(
      {
        type: "host.write_skill",
        scope: "bb-user",
        name: "review",
        cwd: null,
        content: "# Stale overwrite",
        expectedSha256: revision,
      },
      { dataDir: fixture.dataDir },
    );
    expect(stale).toMatchObject({ outcome: "conflict" });
    expect(await readFile(filePath, "utf8")).toBe("# Updated");
  });
});
