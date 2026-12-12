import {
  mkdir,
  mkdtemp,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { experimental_nativeRootsResolveOutputSchema } from "@get-bb/plugin-sdk/host";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  readCodexEnabledPluginIds,
  resolveCodexNativeRoots,
  type CodexResolvedSkillRoot,
} from "./native-roots.js";

let tempRoot: string;
let homeDir: string;
let codexHome: string;

beforeEach(async () => {
  tempRoot = await mkdtemp(path.join(os.tmpdir(), "codex-native-roots-"));
  homeDir = path.join(tempRoot, "home");
  codexHome = path.join(tempRoot, "codex-home");
  await mkdir(homeDir, { recursive: true });
  await mkdir(codexHome, { recursive: true });
});

afterEach(async () => {
  await rm(tempRoot, { recursive: true, force: true });
});

async function writeFileEnsuringDir(
  filePath: string,
  content: string,
): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, content, "utf8");
}

type ManifestLocation = ".codex-plugin" | ".claude-plugin" | "root";

const AGENT_PLUGINS_SCHEMA =
  "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";

async function writePluginManifest(
  pluginRoot: string,
  manifest: unknown,
  location: ManifestLocation = ".codex-plugin",
): Promise<void> {
  await writeFileEnsuringDir(
    location === "root"
      ? path.join(pluginRoot, "plugin.json")
      : path.join(pluginRoot, location, "plugin.json"),
    JSON.stringify(manifest, null, 2),
  );
}

async function writeCodexConfig(lines: readonly string[]): Promise<void> {
  await writeFileEnsuringDir(
    path.join(codexHome, "config.toml"),
    [...lines, ""].join("\n"),
  );
}

async function configurePlugins(pluginIds: readonly string[]): Promise<void> {
  await writeCodexConfig(
    pluginIds.flatMap((id) => [`[plugins."${id}"]`, "enabled = true"]),
  );
}

function cachedPluginRoot(
  marketplace: string,
  plugin: string,
  version: string,
): string {
  return path.join(codexHome, "plugins", "cache", marketplace, plugin, version);
}

async function resolveSkills(
  env: Readonly<Record<string, string | undefined>> = { CODEX_HOME: codexHome },
): Promise<CodexResolvedSkillRoot[]> {
  const answer = await resolveCodexNativeRoots({ homeDir, env });
  expect(answer.commands).toBeUndefined();
  expect(
    experimental_nativeRootsResolveOutputSchema.safeParse(answer).success,
  ).toBe(true);
  return answer.skills ?? [];
}

function homeRoots(home: string): CodexResolvedSkillRoot[] {
  return [
    { path: path.join(home, "skills"), origin: "user", shape: "skills" },
    {
      path: path.join(home, "skills", ".system"),
      origin: "user",
      shape: "skills",
    },
  ];
}

describe("resolveCodexNativeRoots", () => {
  it("follows a moved CODEX_HOME and normalizes its dot segments", async () => {
    expect(await resolveSkills()).toEqual(homeRoots(codexHome));
    const dotted =
      path.join(tempRoot, "elsewhere", "..", "codex-home") + path.sep;
    expect(await resolveSkills({ CODEX_HOME: dotted })).toEqual(
      homeRoots(codexHome),
    );
  });

  it("lists an enabled plugin's manifest directory entries with its name prefix, but no file, missing or outside entry", async () => {
    await writeCodexConfig([
      '[plugins."local-plugin@test-market"]',
      "enabled = true",
      '[plugins."disabled-plugin@test-market"]',
      "enabled = false",
      '[plugins."not-a-plugin@test-market"]',
    ]);

    const pluginRoot = cachedPluginRoot("test-market", "local-plugin", "1.0.0");
    await writePluginManifest(pluginRoot, {
      name: "local-plugin",
      skills: [
        "./skills",
        "./linked-skill/SKILL.md",
        "./linked-skills",
        "./single",
        "./missing",
        "./notes.md",
        "./../outside",
      ],
    });
    await writeFileEnsuringDir(
      path.join(pluginRoot, "SKILL.md"),
      "---\ndescription: Root Codex plugin skill\n---\n",
    );
    await writeFileEnsuringDir(
      path.join(pluginRoot, "skills", "child-skill", "SKILL.md"),
      "---\ndescription: Child Codex plugin skill\n---\n",
    );
    await writeFileEnsuringDir(
      path.join(pluginRoot, "single", "SKILL.md"),
      "---\ndescription: One skill directory\n---\n",
    );
    await writeFileEnsuringDir(
      path.join(pluginRoot, "notes.md"),
      "not a skill\n",
    );
    await writeFileEnsuringDir(
      path.join(
        codexHome,
        "plugins",
        "cache",
        "test-market",
        "local-plugin",
        "outside",
        "SKILL.md",
      ),
      "---\ndescription: Outside the plugin\n---\n",
    );

    const linkedSkillTarget = path.join(
      tempRoot,
      "codex-linked-plugin-skill.md",
    );
    await writeFileEnsuringDir(
      linkedSkillTarget,
      "---\nname: linked-file-skill\ndescription: Linked Codex file skill\n---\n",
    );
    await mkdir(path.join(pluginRoot, "linked-skill"), { recursive: true });
    await symlink(
      linkedSkillTarget,
      path.join(pluginRoot, "linked-skill", "SKILL.md"),
    );

    const linkedSkillsTarget = path.join(
      tempRoot,
      "codex-linked-plugin-skills",
    );
    await writeFileEnsuringDir(
      path.join(linkedSkillsTarget, "nested-skill", "SKILL.md"),
      "---\ndescription: Linked Codex directory skill\n---\n",
    );
    await symlink(linkedSkillsTarget, path.join(pluginRoot, "linked-skills"));

    const disabledPluginRoot = cachedPluginRoot(
      "test-market",
      "disabled-plugin",
      "1.0.0",
    );
    await writePluginManifest(disabledPluginRoot, { name: "disabled-plugin" });
    await writeFileEnsuringDir(
      path.join(disabledPluginRoot, "skills", "hidden", "SKILL.md"),
      "---\ndescription: Hidden\n---\n",
    );

    await writeFileEnsuringDir(
      path.join(
        cachedPluginRoot("test-market", "not-a-plugin", "1.0.0"),
        "skills",
        "x",
        "SKILL.md",
      ),
      "---\ndescription: No manifest\n---\n",
    );

    const skills = await resolveSkills();
    const namePrefix = "local-plugin:";
    expect(skills).toEqual([
      ...homeRoots(codexHome),
      {
        path: path.join(pluginRoot, "skills"),
        origin: "user",
        namePrefix,
        shape: "skills",
      },
      {
        path: path.join(pluginRoot, "linked-skills"),
        origin: "user",
        namePrefix,
        shape: "skills",
      },
      {
        path: path.join(pluginRoot, "single"),
        origin: "user",
        namePrefix,
        shape: "skill",
      },
    ]);
  });

  it("names a plugin after its cache directory when the manifest has no name", async () => {
    await configurePlugins(["dir-named@market"]);
    const pluginRoot = cachedPluginRoot("market", "dir-named", "2.0.0");
    await writePluginManifest(pluginRoot, {});
    await mkdir(path.join(pluginRoot, "skills"), { recursive: true });

    const skills = await resolveSkills();
    expect(skills.slice(2)).toEqual([
      {
        path: path.join(pluginRoot, "skills"),
        origin: "user",
        namePrefix: "dir-named:",
        shape: "skills",
      },
    ]);
  });

  it("reads the most recently modified cached install that has a manifest", async () => {
    await configurePlugins(["versioned@market"]);
    const olderRoot = cachedPluginRoot("market", "versioned", "1.0.0");
    const newerRoot = cachedPluginRoot("market", "versioned", "1.1.0");
    const newestWithoutManifest = cachedPluginRoot(
      "market",
      "versioned",
      "2.0.0",
    );
    for (const root of [olderRoot, newerRoot]) {
      await writePluginManifest(root, { name: "versioned" });
      await mkdir(path.join(root, "skills"), { recursive: true });
    }
    await mkdir(path.join(newestWithoutManifest, "skills"), {
      recursive: true,
    });
    const base = Date.now() / 1000;
    await utimes(olderRoot, base - 300, base - 300);
    await utimes(newerRoot, base - 200, base - 200);
    await utimes(newestWithoutManifest, base - 100, base - 100);

    const skills = await resolveSkills();
    expect(skills.slice(2).map((root) => root.path)).toEqual([
      path.join(newerRoot, "skills"),
    ]);
  });

  it("orders plugins by marketplace then plugin name and skips marketplace files", async () => {
    await configurePlugins([
      "alpha@zeta-market",
      "zulu@alpha-market",
      "beta@alpha-market",
    ]);
    for (const [marketplace, plugin] of [
      ["zeta-market", "alpha"],
      ["alpha-market", "zulu"],
      ["alpha-market", "beta"],
    ] as const) {
      const root = cachedPluginRoot(marketplace, plugin, "1.0.0");
      await writePluginManifest(root, { name: plugin });
      await mkdir(path.join(root, "skills"), { recursive: true });
    }
    await writeFileEnsuringDir(
      path.join(codexHome, "plugins", "cache", "README.md"),
      "",
    );

    const skills = await resolveSkills();
    expect(skills.slice(2).map((root) => root.namePrefix)).toEqual([
      "beta:",
      "zulu:",
      "alpha:",
    ]);
  });

  it("skips a plugin whose manifest is not JSON or names a non-string", async () => {
    await configurePlugins(["broken@market", "wrong-type@market"]);
    const brokenRoot = cachedPluginRoot("market", "broken", "1.0.0");
    await writeFileEnsuringDir(
      path.join(brokenRoot, ".codex-plugin", "plugin.json"),
      "{ not json",
    );
    await mkdir(path.join(brokenRoot, "skills"), { recursive: true });
    const wrongTypeRoot = cachedPluginRoot("market", "wrong-type", "1.0.0");
    await writePluginManifest(wrongTypeRoot, { name: 42 });
    await mkdir(path.join(wrongTypeRoot, "skills"), { recursive: true });

    expect(await resolveSkills()).toEqual(homeRoots(codexHome));
  });

  it("lists only plugins that config.toml names, unless they are disabled", async () => {
    await writeCodexConfig([
      '[plugins."on@market"]',
      "enabled = true",
      '[plugins."listed-without-flag@market"]',
      '[plugins."off@market"]',
      "enabled = false",
    ]);
    for (const [plugin, version] of [
      ["on", "1.0.0"],
      ["listed-without-flag", "1.0.0"],
      ["off", "1.0.0"],
      ["unconfigured", "1.0.0"],
      ["plugin-backup-Ab12Cd", "on"],
      ["plugin-install-Ef34Gh", "on"],
    ] as const) {
      const root = cachedPluginRoot("market", plugin, version);
      await writePluginManifest(root, { name: plugin }, ".claude-plugin");
      await mkdir(path.join(root, "skills"), { recursive: true });
    }

    const skills = await resolveSkills();
    expect(skills.slice(2).map((root) => root.namePrefix)).toEqual([
      "listed-without-flag:",
      "on:",
    ]);
  });

  it("chooses a plugin's manifest the way Codex does", async () => {
    const cases: [
      directory: string,
      manifests: [ManifestLocation, Record<string, unknown>][],
    ][] = [
      ["claude-only", [[".claude-plugin", { name: "claude-only" }]]],
      [
        "agent-root",
        [
          [
            "root",
            {
              $schema: AGENT_PLUGINS_SCHEMA,
              name: "agent-root",
              skills: "./ignored/",
            },
          ],
        ],
      ],
      ["bare-root", [["root", { name: "bare-root" }]]],
      [
        "other-schema",
        [
          [
            "root",
            {
              $schema:
                "https://agent-plugins.org/schemas/2.0.0/plugin.schema.json",
              name: "other-schema",
            },
          ],
        ],
      ],
      [
        "codex-over-claude",
        [
          [".codex-plugin", { name: "from-codex", skills: "./codex-skills/" }],
          [".claude-plugin", { name: "from-claude", skills: "./claude/" }],
        ],
      ],
      [
        "root-over-codex",
        [
          [".codex-plugin", { name: "from-codex" }],
          ["root", { $schema: AGENT_PLUGINS_SCHEMA, name: "from-root" }],
        ],
      ],
      [
        "root-over-claude",
        [
          [".claude-plugin", { name: "from-claude" }],
          ["root", { $schema: AGENT_PLUGINS_SCHEMA, name: "from-root-2" }],
        ],
      ],
    ];
    await configurePlugins(cases.map(([directory]) => `${directory}@market`));
    for (const [directory, manifests] of cases) {
      const root = cachedPluginRoot("market", directory, "1.0.0");
      for (const [location, manifest] of manifests) {
        await writePluginManifest(root, manifest, location);
      }
      for (const folder of ["skills", "codex-skills", "claude", "ignored"]) {
        await mkdir(path.join(root, folder), { recursive: true });
      }
    }

    const skills = await resolveSkills();
    expect(
      skills
        .slice(2)
        .map((root) => [
          root.namePrefix,
          path.relative(path.join(codexHome, "plugins", "cache"), root.path),
        ]),
    ).toEqual([
      ["agent-root:", path.join("market", "agent-root", "1.0.0", "skills")],
      ["claude-only:", path.join("market", "claude-only", "1.0.0", "skills")],
      [
        "from-codex:",
        path.join("market", "codex-over-claude", "1.0.0", "codex-skills"),
      ],
      [
        "from-root-2:",
        path.join("market", "root-over-claude", "1.0.0", "skills"),
      ],
      ["from-root:", path.join("market", "root-over-codex", "1.0.0", "skills")],
    ]);
  });

  it("reads a manifest's skills entries instead of skills/, as Codex does", async () => {
    await configurePlugins(["listed@market", "listed-default@market"]);
    const listedRoot = cachedPluginRoot("market", "listed", "1.0.0");
    await writePluginManifest(
      listedRoot,
      { name: "listed", skills: ["./extra/one"] },
      ".claude-plugin",
    );
    await writeFileEnsuringDir(
      path.join(listedRoot, "extra", "one", "SKILL.md"),
      "---\ndescription: Listed\n---\n",
    );
    await writeFileEnsuringDir(
      path.join(listedRoot, "skills", "unlisted", "SKILL.md"),
      "---\ndescription: Not in the manifest\n---\n",
    );
    const defaultRoot = cachedPluginRoot("market", "listed-default", "1.0.0");
    await writePluginManifest(
      defaultRoot,
      { name: "listed-default", skills: "./skills/" },
      ".claude-plugin",
    );
    await mkdir(path.join(defaultRoot, "skills"), { recursive: true });

    const skills = await resolveSkills();
    expect(skills.slice(2)).toEqual([
      {
        path: path.join(listedRoot, "extra", "one"),
        origin: "user",
        namePrefix: "listed:",
        shape: "skill",
      },
      {
        path: path.join(defaultRoot, "skills"),
        origin: "user",
        namePrefix: "listed-default:",
        shape: "skills",
      },
    ]);
  });
  it("reads only ./ entries without .., falling back to skills/ when none is valid, as Codex does", async () => {
    const cases = [
      ["dot", ["."]],
      ["dot-and-child", [".", "./child"]],
      ["dot-dot", ["./."]],
      ["dot-slash", ["./"]],
      ["empty", []],
      ["file", ["./SKILL.md"]],
      ["parent", ["./skills/../child"]],
      ["unprefixed", ["child"]],
    ] as const;
    await configurePlugins(cases.map(([name]) => `${name}@market`));
    const pluginRoots = new Map<string, string>();
    for (const [name, skills] of cases) {
      const pluginRoot = cachedPluginRoot("market", name, "1.0.0");
      pluginRoots.set(name, pluginRoot);
      await writePluginManifest(pluginRoot, { name, skills });
      for (const skill of [
        "SKILL.md",
        "child/SKILL.md",
        "skills/one/SKILL.md",
      ]) {
        await writeFileEnsuringDir(
          path.join(pluginRoot, skill),
          "---\ndescription: Plugin skill\n---\n",
        );
      }
    }
    const root = (
      name: string,
      relative: string,
      shape: "skill" | "skills",
    ): CodexResolvedSkillRoot => ({
      path: path.join(pluginRoots.get(name) ?? "", relative),
      origin: "user",
      namePrefix: `${name}:`,
      shape,
    });

    const skills = await resolveSkills();
    expect(skills.slice(2)).toEqual([
      root("dot", "skills", "skills"),
      root("dot-and-child", "child", "skill"),
      root("dot-dot", "", "skill"),
      root("dot-slash", "skills", "skills"),
      root("empty", "skills", "skills"),
      root("parent", "skills", "skills"),
      root("unprefixed", "skills", "skills"),
    ]);
  });
});

describe("readCodexEnabledPluginIds", () => {
  it("reads quoted, literal and bare plugin table keys", () => {
    const enabled = readCodexEnabledPluginIds(
      [
        "[plugins.bare-market]",
        "enabled = true",
        "",
        '[plugins."quoted plugin@market"]',
        "enabled = true   # a comment",
        "",
        "[plugins.'literal@market']",
        "enabled = true",
        "",
        '[plugins."esc\\"aped@market"]',
        "enabled = true",
      ].join("\n"),
    );
    expect([...enabled]).toEqual([
      "bare-market",
      "quoted plugin@market",
      "literal@market",
      'esc"aped@market',
    ]);
  });

  it("reads a plugin given as an inline table under [plugins]", () => {
    const enabled = readCodexEnabledPluginIds(
      [
        "[plugins]",
        '"demo@market" = { enabled = true }',
        '"off@market" = { enabled = false }',
      ].join("\n"),
    );
    expect([...enabled]).toEqual(["demo@market"]);
  });

  it("counts a plugin table without an enabled key as enabled and enabled = false as disabled", () => {
    const enabled = readCodexEnabledPluginIds(
      [
        '[plugins."no-flag@market"]',
        "other_key = 1",
        '[plugins."off@market"]',
        "enabled = false",
        "[other]",
        "enabled = true",
      ].join("\r\n"),
    );
    expect([...enabled]).toEqual(["no-flag@market"]);
  });

  it("enables no plugin when config.toml does not parse, as Codex falls back to defaults", () => {
    const enabled = readCodexEnabledPluginIds(
      ['[plugins."demo@market"]', "enabled = maybe"].join("\n"),
    );
    expect([...enabled]).toEqual([]);
  });
});

describe("resolveCodexNativeRoots contract filtering", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("drops only the roots of a plugin whose name cannot be a name prefix", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const plugins: [directory: string, manifest: Record<string, unknown>][] = [
      ["good-a", { name: "good-a" }],
      ["good-b", { name: "good-b" }],
      ["spaced", { name: "bad name" }],
      ["scoped", { name: "@scope/x" }],
      ["long", { name: "a".repeat(70) }],
      [".hidden", {}],
    ];
    await configurePlugins(
      plugins.map(([directory]) => `${directory}@test-market`),
    );
    for (const [directory, manifest] of plugins) {
      const root = cachedPluginRoot("test-market", directory, "1.0.0");
      await writePluginManifest(root, manifest);
      await mkdir(path.join(root, "skills"), { recursive: true });
    }

    const skills = await resolveSkills();

    expect(skills).toEqual([
      ...homeRoots(codexHome),
      {
        path: path.join(
          cachedPluginRoot("test-market", "good-a", "1.0.0"),
          "skills",
        ),
        origin: "user",
        namePrefix: "good-a:",
        shape: "skills",
      },
      {
        path: path.join(
          cachedPluginRoot("test-market", "good-b", "1.0.0"),
          "skills",
        ),
        origin: "user",
        namePrefix: "good-b:",
        shape: "skills",
      },
    ]);
    expect(warn).toHaveBeenCalledTimes(4);
    const messages = warn.mock.calls.map(([message]) => String(message));
    for (const directory of ["spaced", "scoped", "long", ".hidden"]) {
      const dropped = path.join(
        cachedPluginRoot("test-market", directory, "1.0.0"),
        "skills",
      );
      expect(messages.some((message) => message.includes(`"${dropped}"`))).toBe(
        true,
      );
    }
  });
});
