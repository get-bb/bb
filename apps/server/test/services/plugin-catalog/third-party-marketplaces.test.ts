import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  getInstalledPlugin,
  getPluginMarketplace,
  getPluginMarketplaceIcon,
  upsertInstalledPlugin,
  type DbConnection,
} from "@bb/db";
import { createMigratedConnection } from "@bb/db/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPluginCatalogService } from "../../../src/services/plugin-catalog/plugin-catalog-service.js";
import { refreshCuratedMarketplace } from "../../helpers/plugin-catalog.js";
import type { MarketplaceFetch } from "../../../src/services/plugin-catalog/marketplace-http.js";
import type { PluginService } from "../../../src/services/plugins/plugin-service.js";

const run = promisify(execFile);

const OFFICIAL_URL = "https://marketplace.test/marketplace/v1/marketplace.json";
const ACME_URL = "https://acme.test/marketplace.json";

const VALID_SVG = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M0 0h16v16H0z"/></svg>',
);
const OTHER_SVG = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M1 1h14v14H1z"/></svg>',
);

function entry(overrides: Record<string, unknown> = {}) {
  return {
    id: "notes",
    displayName: "Acme Notes",
    description: "Notes beside a thread.",
    icon: "Zap",
    tags: ["git-tools"],
    author: { name: "Acme", github: "acme" },
    source: {
      git: { url: "https://github.com/acme/plugins.git", ref: "v1.0.0" },
    },
    ...overrides,
  };
}

function manifest(
  name: string,
  plugins: unknown[],
  overrides: Record<string, unknown> = {},
) {
  return {
    schemaVersion: 1,
    name,
    displayName: name === "acme-plugins" ? "Acme Plugins" : name,
    plugins,
    ...overrides,
  };
}

function svgResponse(bytes: Buffer) {
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: { "content-type": "image/svg+xml" },
  });
}

describe("third-party marketplaces", () => {
  let db: DbConnection;
  let dataDir: string;
  let installedCatalogEntries: unknown[];
  const cleanup: string[] = [];
  const restoreEnv: (() => void)[] = [];

  beforeEach(async () => {
    db = createMigratedConnection();
    installedCatalogEntries = [];
    dataDir = await mkdtemp(join(tmpdir(), "bb-marketplace-data-"));
    cleanup.push(dataDir);
  });

  afterEach(async () => {
    db.$client.close();
    for (const restore of restoreEnv.splice(0)) restore();
    await Promise.all(
      cleanup
        .splice(0)
        .map((path) => rm(path, { recursive: true, force: true })),
    );
  });

  function service(options?: {
    fetch?: MarketplaceFetch;
    warn?: (message: string) => void;
    resolveNpm?: PluginService["resolveCatalogNpmSource"];
  }) {
    return createPluginCatalogService({
      db,
      appVersion: "1.0.0",
      marketplaceUrl: OFFICIAL_URL,
      dataDir,
      bundledPlugins: [],
      plugins: {
        installOfficialPlugin: async () => {
          throw new Error("unexpected bundled install");
        },
        installCatalogPlugin: async (args: unknown) => {
          installedCatalogEntries.push(args);
          throw new Error("catalog installation stopped by test");
        },
        resolveCatalogNpmSource:
          options?.resolveNpm ??
          (async () => ({
            outcome: "resolved" as const,
            version: "1.4.2",
            integrity: "sha512-listed",
          })),
      },
      ...(options?.fetch === undefined ? {} : { fetch: options.fetch }),
      ...(options?.warn === undefined ? {} : { warn: options.warn }),
    });
  }

  function marketplaceFetch(
    documents: Record<string, unknown>,
    icons: Record<string, Buffer> = {},
  ): MarketplaceFetch {
    return async (url) => {
      const document = documents[url];
      if (document !== undefined) return Response.json(document);
      const icon = icons[url];
      if (icon !== undefined) return svgResponse(icon);
      return new Response("not found", { status: 404 });
    };
  }

  async function useGitUrlRewrite(url: string, repo: string): Promise<void> {
    const configFile = join(dataDir, "gitconfig");
    await writeFile(
      configFile,
      `[url "${repo.replaceAll("\\", "\\\\")}"]\n\tinsteadOf = ${url}\n`,
      "utf8",
    );
    const previous = process.env.GIT_CONFIG_GLOBAL;
    process.env.GIT_CONFIG_GLOBAL = configFile;
    restoreEnv.push(() => {
      if (previous === undefined) delete process.env.GIT_CONFIG_GLOBAL;
      else process.env.GIT_CONFIG_GLOBAL = previous;
    });
  }

  async function gitMarketplace(args: {
    name: string;
    plugins: unknown[];
    icon?: Buffer;
    subdirectory?: string;
  }): Promise<string> {
    const repo = await mkdtemp(join(tmpdir(), "bb-marketplace-repo-"));
    cleanup.push(repo);
    await run("git", ["init", "-q", "-b", "main"], { cwd: repo });
    await run("git", ["config", "user.email", "test@example.com"], {
      cwd: repo,
    });
    await run("git", ["config", "user.name", "Test"], { cwd: repo });
    const catalogDir =
      args.subdirectory === undefined
        ? repo
        : join(repo, ...args.subdirectory.split("/"));
    await mkdir(catalogDir, { recursive: true });
    await writeFile(
      join(catalogDir, "marketplace.json"),
      JSON.stringify(manifest(args.name, args.plugins)),
    );
    if (args.icon !== undefined) {
      await mkdir(join(catalogDir, "icons"), { recursive: true });
      await writeFile(join(catalogDir, "icons", "notes.svg"), args.icon);
    }
    await run("git", ["-c", "core.excludesFile=/dev/null", "add", "."], {
      cwd: repo,
    });
    await run("git", ["commit", "-qm", "catalog"], { cwd: repo });
    return repo;
  }

  async function taggedRepo(tag: string): Promise<string> {
    const repo = await mkdtemp(join(tmpdir(), "bb-plugin-repo-"));
    cleanup.push(repo);
    await run("git", ["init", "-q", "-b", "main"], { cwd: repo });
    await run("git", ["config", "user.email", "test@example.com"], {
      cwd: repo,
    });
    await run("git", ["config", "user.name", "Test"], { cwd: repo });
    await writeFile(join(repo, "file.txt"), tag);
    await run("git", ["add", "."], { cwd: repo });
    await run("git", ["commit", "-qm", tag], { cwd: repo });
    await run("git", ["tag", tag], { cwd: repo });
    return repo;
  }

  async function headCommit(repo: string): Promise<string> {
    return (
      await run("git", ["rev-parse", "HEAD"], { cwd: repo })
    ).stdout.trim();
  }

  const UNREACHABLE_GIT_URL = "https://acme-git.test/plugins.git";

  async function allowPartialClones(repo: string): Promise<void> {
    await run("git", ["config", "uploadpack.allowFilter", "true"], {
      cwd: repo,
    });
  }

  async function commitUnreachableBlob(
    repo: string,
    path: string,
  ): Promise<void> {
    await run("git", ["-c", "core.excludesFile=/dev/null", "add", "."], {
      cwd: repo,
    });
    await mkdir(join(repo, ...path.split("/").slice(0, -1)), {
      recursive: true,
    });
    await writeFile(join(repo, ...path.split("/")), "x".repeat(4096));
    await run("git", ["update-index", "--add", "--info-only", "--", path], {
      cwd: repo,
    });
    const tree = await run("git", ["write-tree", "--missing-ok"], {
      cwd: repo,
    });
    const commit = await run(
      "git",
      [
        "commit-tree",
        tree.stdout.trim(),
        "-p",
        "HEAD",
        "-m",
        "unreachable blob",
      ],
      { cwd: repo },
    );
    await run("git", ["update-ref", "HEAD", commit.stdout.trim()], {
      cwd: repo,
    });
    await expect(
      run("git", [
        "clone",
        "--quiet",
        UNREACHABLE_GIT_URL,
        join(dataDir, "full-clone"),
      ]),
    ).rejects.toThrow(/possible repository corruption/u);
  }

  describe("git marketplace lifecycle", () => {
    let repo: string;

    beforeEach(async () => {
      repo = await gitMarketplace({
        name: "acme-plugins",
        plugins: [entry({ icon: { url: "./icons/notes.svg" } })],
        icon: VALID_SVG,
      });
    });

    it.each([
      "catalog-next",
      "origin/catalog-next",
      "catalog-release",
      "commit",
    ])("reads the selected catalog commit for ref %s", async (ref) => {
      await run("git", ["checkout", "-qb", "catalog-next"], { cwd: repo });
      await writeFile(
        join(repo, "marketplace.json"),
        JSON.stringify(manifest("acme-plugins", [entry({ id: "next-notes" })])),
      );
      await run("git", ["commit", "-qam", "next catalog"], { cwd: repo });
      await run("git", ["tag", "-am", "catalog release", "catalog-release"], {
        cwd: repo,
      });
      const commit = (
        await run("git", ["rev-parse", "HEAD"], { cwd: repo })
      ).stdout.trim();
      await run("git", ["checkout", "-q", "main"], { cwd: repo });
      const catalog = service({ fetch: marketplaceFetch({}) });

      const added = await catalog.addMarketplace({
        source: `git:${repo}@${ref === "commit" ? commit : ref}`,
        subdirectory: null,
      });

      expect(added.resolvedCommit).toBe(commit);
      expect(await catalog.search("Acme Notes")).toEqual([
        expect.objectContaining({ entryId: "next-notes" }),
      ]);
      if (ref === "catalog-next") {
        await run("git", ["checkout", "-q", "catalog-next"], { cwd: repo });
        await writeFile(
          join(repo, "marketplace.json"),
          JSON.stringify(
            manifest("acme-plugins", [entry({ id: "refreshed-notes" })]),
          ),
        );
        await run("git", ["commit", "-qam", "refresh catalog"], { cwd: repo });
        const refreshedCommit = (
          await run("git", ["rev-parse", "HEAD"], { cwd: repo })
        ).stdout.trim();
        await run("git", ["checkout", "-q", "main"], { cwd: repo });

        const [refreshed] = await catalog.refreshMarketplaces({
          name: "acme-plugins",
        });

        expect(refreshed).toMatchObject({
          ok: true,
          marketplace: { resolvedCommit: refreshedCommit },
        });
        expect(await catalog.search("Acme Notes")).toEqual([
          expect.objectContaining({ entryId: "refreshed-notes" }),
        ]);
      }
    });

    it("re-reads screenshots for an unchanged ref when they were not read from its commit", async () => {
      await mkdir(join(repo, "screenshots", "notes"), { recursive: true });
      await writeFile(
        join(repo, "screenshots", "notes", "board.png"),
        Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
          "base64",
        ),
      );
      await writeFile(
        join(repo, "marketplace.json"),
        JSON.stringify(
          manifest(
            "acme-plugins",
            [entry({ screenshots: ["./screenshots/notes/board.png"] })],
            { schemaVersion: 2 },
          ),
        ),
      );
      await run("git", ["-c", "core.excludesFile=/dev/null", "add", "."], {
        cwd: repo,
      });
      await run("git", ["commit", "-qm", "screenshots"], { cwd: repo });
      const catalog = service({ fetch: marketplaceFetch({}) });
      const added = await catalog.addMarketplace({
        source: `git:${repo}@main`,
        subdirectory: null,
      });
      const stored = await catalog.screenshot("acme-plugins", "notes", 0);
      expect(stored).toMatchObject({ contentType: "image/png" });

      await rm(join(dataDir, "marketplaces", "screenshots"), {
        recursive: true,
      });
      const [refreshed] = await catalog.refreshMarketplaces({
        name: "acme-plugins",
      });

      expect(refreshed).toMatchObject({
        ok: true,
        marketplace: { resolvedCommit: added.resolvedCommit },
      });
      expect(
        await catalog.screenshot("acme-plugins", "notes", 0),
      ).toMatchObject({ hash: stored?.hash });
    });

    it("adds, refreshes, and removes a git marketplace read from a real checkout", async () => {
      const catalog = service({ fetch: marketplaceFetch({}) });

      const added = await catalog.addMarketplace({
        source: `git:${repo}@main`,
        subdirectory: null,
      });
      expect(added).toMatchObject({
        name: "acme-plugins",
        displayName: "Acme Plugins",
        official: false,
        sourceKind: "git",
        source: `git:${repo}@main`,
        entryCount: 1,
      });
      expect(added.resolvedCommit).toMatch(/^[0-9a-f]{40}$/u);
      expect(installedCatalogEntries).toEqual([]);
      expect(
        getPluginMarketplaceIcon(db, "acme-plugins", "notes")?.contentType,
      ).toBe("image/svg+xml");
      expect(
        await rm(join(dataDir, "marketplaces", "staging"), {
          recursive: true,
          force: true,
        }).then(() => true),
      ).toBe(true);

      await writeFile(
        join(repo, "marketplace.json"),
        JSON.stringify(
          manifest("acme-plugins", [
            entry({ icon: { url: "./icons/notes.svg" } }),
            entry({ id: "status", displayName: "Acme Status", icon: "Zap" }),
          ]),
        ),
      );
      await run("git", ["commit", "-qam", "second"], { cwd: repo });
      const [refreshed] = await catalog.refreshMarketplaces({
        name: "acme-plugins",
      });
      expect(refreshed).toMatchObject({ name: "acme-plugins", ok: true });
      expect(refreshed?.marketplace.entryCount).toBe(2);
      expect(refreshed?.marketplace.resolvedCommit).not.toBe(
        added.resolvedCommit,
      );

      const removed = await catalog.removeMarketplace("acme-plugins");
      expect(removed.convertedPluginIds).toEqual([]);
      expect(getPluginMarketplace(db, "acme-plugins")).toBeUndefined();
      expect(
        getPluginMarketplaceIcon(db, "acme-plugins", "notes"),
      ).toBeUndefined();
      expect(catalog.listMarketplaces().map((row) => row.name)).toEqual([
        "bb-official",
        "bb-community",
      ]);

      const readded = await catalog.addMarketplace({
        source: `git:${repo}@main`,
        subdirectory: null,
      });
      expect(readded).toMatchObject({
        name: "acme-plugins",
        entryCount: 2,
        resolvedCommit: refreshed?.marketplace.resolvedCommit,
      });
      expect(
        getPluginMarketplaceIcon(db, "acme-plugins", "notes")?.contentType,
      ).toBe("image/svg+xml");
    });

    it("refreshes an unchanged ref from the stored catalog without fetching the repository", async () => {
      const warnings: string[] = [];
      const catalog = service({
        fetch: marketplaceFetch({}),
        warn: (message) => warnings.push(message),
      });
      const added = await catalog.addMarketplace({
        source: `git:${repo}@main`,
        subdirectory: null,
      });
      const icon = getPluginMarketplaceIcon(db, "acme-plugins", "notes");
      expect(icon?.contentHash).toEqual(expect.any(String));
      const objects = join(repo, ".git", "objects");
      for (const fanout of await readdir(objects)) {
        if (/^[0-9a-f]{2}$/u.test(fanout)) {
          await rm(join(objects, fanout), { recursive: true });
        }
      }
      await expect(
        run("git", ["clone", "--quiet", repo, join(dataDir, "full-clone")]),
      ).rejects.toThrow(/nonexistent object/u);

      const [refreshed] = await catalog.refreshMarketplaces({
        name: "acme-plugins",
      });

      expect(refreshed).toMatchObject({
        name: "acme-plugins",
        ok: true,
        error: null,
        marketplace: { entryCount: 1, resolvedCommit: added.resolvedCommit },
      });
      expect(
        getPluginMarketplaceIcon(db, "acme-plugins", "notes"),
      ).toMatchObject({
        contentType: icon?.contentType,
        contentHash: icon?.contentHash,
        sourceUrl: "file:icons/notes.svg",
      });
      expect(warnings).toEqual([]);
      expect(
        await readdir(join(dataDir, "marketplaces", "staging")).catch(() => []),
      ).toEqual([]);
    });

    it("fetches only the catalog and its icons when the ref moved", async () => {
      await allowPartialClones(repo);
      await useGitUrlRewrite(UNREACHABLE_GIT_URL, `file://${repo}`);
      const catalog = service({ fetch: marketplaceFetch({}) });
      const added = await catalog.addMarketplace({
        source: `git:${UNREACHABLE_GIT_URL}@main`,
        subdirectory: null,
      });
      await mkdir(join(repo, "icons", "status"), { recursive: true });
      await writeFile(join(repo, "icons", "status", "status.svg"), OTHER_SVG);
      await writeFile(
        join(repo, "marketplace.json"),
        JSON.stringify(
          manifest("acme-plugins", [
            entry({ icon: { url: "./icons/notes.svg" } }),
            entry({
              id: "status",
              displayName: "Acme Status",
              icon: { url: "./icons/status/status.svg" },
            }),
          ]),
        ),
      );
      await commitUnreachableBlob(repo, "plugins/alpha/dist/index.js");

      const [refreshed] = await catalog.refreshMarketplaces({
        name: "acme-plugins",
      });

      expect(refreshed).toMatchObject({
        name: "acme-plugins",
        ok: true,
        error: null,
        marketplace: {
          entryCount: 2,
          resolvedCommit: await headCommit(repo),
        },
      });
      expect(refreshed?.marketplace.resolvedCommit).not.toBe(
        added.resolvedCommit,
      );
      expect(
        getPluginMarketplaceIcon(db, "acme-plugins", "notes")?.contentType,
      ).toBe("image/svg+xml");
      expect(
        getPluginMarketplaceIcon(db, "acme-plugins", "status")?.contentHash,
      ).toEqual(expect.any(String));
    });
  });

  describe("git marketplace in a subdirectory", () => {
    let repo: string;

    beforeEach(async () => {
      repo = await gitMarketplace({
        name: "acme-plugins",
        plugins: [entry({ icon: { url: "./icons/notes.svg" } })],
        icon: VALID_SVG,
        subdirectory: "tools/bb",
      });
      await writeFile(
        join(repo, "marketplace.json"),
        JSON.stringify(manifest("root-plugins", [entry({ id: "root" })])),
      );
      await run("git", ["add", "marketplace.json"], { cwd: repo });
      await run("git", ["commit", "-qm", "root catalog"], { cwd: repo });
    });

    async function stagedCheckouts(): Promise<string[]> {
      return readdir(join(dataDir, "marketplaces", "staging")).catch(() => []);
    }

    it("reads the catalog and its icons from the subdirectory on add and on refresh", async () => {
      const catalog = service({ fetch: marketplaceFetch({}) });

      const added = await catalog.addMarketplace({
        source: `git:${repo}@main`,
        subdirectory: "./tools/bb",
      });

      expect(added).toMatchObject({
        name: "acme-plugins",
        sourceKind: "git",
        source: `git:${repo}@main`,
        subdirectory: "tools/bb",
        entryCount: 1,
      });
      expect(
        getPluginMarketplaceIcon(db, "acme-plugins", "notes")?.contentType,
      ).toBe("image/svg+xml");
      expect(await stagedCheckouts()).toEqual([]);

      await writeFile(
        join(repo, "tools", "bb", "marketplace.json"),
        JSON.stringify(
          manifest("acme-plugins", [
            entry({ icon: { url: "./icons/notes.svg" } }),
            entry({ id: "status", displayName: "Acme Status", icon: "Zap" }),
          ]),
        ),
      );
      await run("git", ["commit", "-qam", "second"], { cwd: repo });
      const [refreshed] = await catalog.refreshMarketplaces({
        name: "acme-plugins",
      });

      expect(refreshed).toMatchObject({
        name: "acme-plugins",
        ok: true,
        marketplace: { subdirectory: "tools/bb", entryCount: 2 },
      });
      expect(getPluginMarketplace(db, "acme-plugins")).toMatchObject({
        sourceGitRef: "main",
        sourceGitSubdirectory: "tools/bb",
      });
      expect(
        catalog
          .listMarketplaces()
          .map((marketplace) => [marketplace.name, marketplace.subdirectory]),
      ).toEqual([
        ["bb-official", null],
        ["bb-community", null],
        ["acme-plugins", "tools/bb"],
      ]);
    });

    it("fetches only the subdirectory when the ref moved", async () => {
      await allowPartialClones(repo);
      await useGitUrlRewrite(UNREACHABLE_GIT_URL, `file://${repo}`);
      const catalog = service({ fetch: marketplaceFetch({}) });
      await catalog.addMarketplace({
        source: `git:${UNREACHABLE_GIT_URL}@main`,
        subdirectory: "tools/bb",
      });
      await writeFile(
        join(repo, "tools", "bb", "marketplace.json"),
        JSON.stringify(
          manifest("acme-plugins", [
            entry({ icon: { url: "./icons/notes.svg" } }),
            entry({ id: "status", displayName: "Acme Status", icon: "Zap" }),
          ]),
        ),
      );
      await commitUnreachableBlob(repo, "plugins/alpha/dist/index.js");

      const [refreshed] = await catalog.refreshMarketplaces({
        name: "acme-plugins",
      });

      expect(refreshed).toMatchObject({
        name: "acme-plugins",
        ok: true,
        error: null,
        marketplace: {
          subdirectory: "tools/bb",
          entryCount: 2,
          resolvedCommit: await headCommit(repo),
        },
      });
      expect(
        getPluginMarketplaceIcon(db, "acme-plugins", "notes")?.contentType,
      ).toBe("image/svg+xml");
    });

    it("keeps reading the repository root when no subdirectory is given", async () => {
      const catalog = service({ fetch: marketplaceFetch({}) });

      const added = await catalog.addMarketplace({
        source: `git:${repo}@main`,
        subdirectory: null,
      });

      expect(added).toMatchObject({ name: "root-plugins", subdirectory: null });
    });

    it.each([
      ["../outside", /invalid marketplace subdirectory/u],
      ["/etc", /invalid marketplace subdirectory/u],
      ["tools/../..", /invalid marketplace subdirectory/u],
      [".git", /invalid marketplace subdirectory/u],
      ["tools\\bb", /invalid marketplace subdirectory/u],
      [
        "tools/missing",
        /"tools\/missing" is not a directory in the repository/u,
      ],
      [
        "tools/bb/marketplace.json",
        /"tools\/bb\/marketplace.json" is not a directory in the repository/u,
      ],
    ])("refuses the subdirectory %s", async (subdirectory, message) => {
      const catalog = service({ fetch: marketplaceFetch({}) });

      await expect(
        catalog.addMarketplace({ source: `git:${repo}@main`, subdirectory }),
      ).rejects.toThrow(message);

      expect(getPluginMarketplace(db, "acme-plugins")).toBeUndefined();
      expect(await stagedCheckouts()).toEqual([]);
    });

    it.skipIf(process.platform === "win32")(
      "refuses a subdirectory that is a symlink out of the checkout",
      async () => {
        const outside = await mkdtemp(join(tmpdir(), "bb-marketplace-out-"));
        cleanup.push(outside);
        await writeFile(
          join(outside, "marketplace.json"),
          JSON.stringify(manifest("acme-plugins", [entry()])),
        );
        await symlink(outside, join(repo, "escape"));
        await run("git", ["add", "escape"], { cwd: repo });
        await run("git", ["commit", "-qm", "escape"], { cwd: repo });
        const catalog = service({ fetch: marketplaceFetch({}) });

        await expect(
          catalog.addMarketplace({
            source: `git:${repo}@main`,
            subdirectory: "escape",
          }),
        ).rejects.toThrow(
          /marketplace subdirectory resolves outside its root/u,
        );

        expect(getPluginMarketplace(db, "acme-plugins")).toBeUndefined();
        expect(await stagedCheckouts()).toEqual([]);
      },
    );

    it.each([ACME_URL, "path:/work/acme-marketplace"])(
      "refuses a subdirectory for the source %s",
      async (source) => {
        const catalog = service({
          fetch: marketplaceFetch({
            [ACME_URL]: manifest("acme-plugins", [entry()]),
          }),
        });

        await expect(
          catalog.addMarketplace({ source, subdirectory: "bb" }),
        ).rejects.toThrow(/a subdirectory applies to git: sources only/u);
      },
    );
  });

  describe.skipIf(process.platform === "win32")(
    "git marketplace read through symlinks inside the repository",
    () => {
      const notes = (iconUrl: string) =>
        JSON.stringify(
          manifest("acme-plugins", [entry({ icon: { url: iconUrl } })]),
        );

      it.each([
        {
          layout: "marketplace.json links to catalog/marketplace.json",
          subdirectory: null,
          build: async (repo: string) => {
            await mkdir(join(repo, "catalog", "icons"), { recursive: true });
            await writeFile(
              join(repo, "catalog", "marketplace.json"),
              notes("./catalog/icons/notes.svg"),
            );
            await writeFile(
              join(repo, "catalog", "icons", "notes.svg"),
              VALID_SVG,
            );
            await symlink(
              join("catalog", "marketplace.json"),
              join(repo, "marketplace.json"),
            );
          },
        },
        {
          layout: "the subdirectory tools/bb links to catalog",
          subdirectory: "tools/bb",
          build: async (repo: string) => {
            await mkdir(join(repo, "catalog", "icons"), { recursive: true });
            await mkdir(join(repo, "tools"), { recursive: true });
            await writeFile(
              join(repo, "catalog", "marketplace.json"),
              notes("./icons/notes.svg"),
            );
            await writeFile(
              join(repo, "catalog", "icons", "notes.svg"),
              VALID_SVG,
            );
            await symlink(join("..", "catalog"), join(repo, "tools", "bb"));
          },
        },
        {
          layout: "icons/notes.svg links to assets/notes.svg",
          subdirectory: null,
          build: async (repo: string) => {
            await mkdir(join(repo, "assets"), { recursive: true });
            await mkdir(join(repo, "icons"), { recursive: true });
            await writeFile(
              join(repo, "marketplace.json"),
              notes("./icons/notes.svg"),
            );
            await writeFile(join(repo, "assets", "notes.svg"), VALID_SVG);
            await symlink(
              join("..", "assets", "notes.svg"),
              join(repo, "icons", "notes.svg"),
            );
          },
        },
        {
          layout: "icons links to assets/icons",
          subdirectory: null,
          build: async (repo: string) => {
            await mkdir(join(repo, "assets", "icons"), { recursive: true });
            await writeFile(
              join(repo, "marketplace.json"),
              notes("./icons/notes.svg"),
            );
            await writeFile(
              join(repo, "assets", "icons", "notes.svg"),
              VALID_SVG,
            );
            await symlink(join("assets", "icons"), join(repo, "icons"));
          },
        },
      ])("reads the catalog when $layout", async ({ subdirectory, build }) => {
        const repo = await mkdtemp(join(tmpdir(), "bb-marketplace-repo-"));
        cleanup.push(repo);
        await run("git", ["init", "-q", "-b", "main"], { cwd: repo });
        await run("git", ["config", "user.email", "test@example.com"], {
          cwd: repo,
        });
        await run("git", ["config", "user.name", "Test"], { cwd: repo });
        await build(repo);
        await run("git", ["-c", "core.excludesFile=/dev/null", "add", "."], {
          cwd: repo,
        });
        await run("git", ["commit", "-qm", "catalog"], { cwd: repo });
        const warnings: string[] = [];
        const catalog = service({
          fetch: marketplaceFetch({}),
          warn: (message) => warnings.push(message),
        });

        const added = await catalog.addMarketplace({
          source: `git:${repo}@main`,
          subdirectory,
        });

        expect(added).toMatchObject({
          name: "acme-plugins",
          entryCount: 1,
          resolvedCommit: await headCommit(repo),
        });
        expect(
          getPluginMarketplaceIcon(db, "acme-plugins", "notes")?.contentType,
        ).toBe("image/svg+xml");
        expect(warnings).toEqual([]);
      });
    },
  );

  it("removes a checkout left by a prior process crash", async () => {
    const repo = await gitMarketplace({
      name: "acme-plugins",
      plugins: [entry()],
    });
    const staleCheckout = join(
      dataDir,
      "marketplaces",
      "staging",
      "stale-checkout",
    );
    await mkdir(staleCheckout, { recursive: true });
    await writeFile(join(staleCheckout, "marketplace.json"), "stale");

    const catalog = service({ fetch: marketplaceFetch({}) });
    await catalog.addMarketplace({
      source: `git:${repo}@main`,
      subdirectory: null,
    });

    expect(await stat(staleCheckout).catch(() => null)).toBeNull();
  });

  it("reads a path marketplace and its icons in place", async () => {
    const directory = await mkdtemp(join(tmpdir(), "bb-marketplace-dir-"));
    cleanup.push(directory);
    await mkdir(join(directory, "icons"), { recursive: true });
    await writeFile(join(directory, "icons", "notes.svg"), VALID_SVG);
    await writeFile(
      join(directory, "marketplace.json"),
      JSON.stringify(
        manifest("acme-plugins", [
          entry({ icon: { url: "./icons/notes.svg" } }),
        ]),
      ),
    );
    const catalog = service({ fetch: marketplaceFetch({}) });

    const added = await catalog.addMarketplace({
      source: `path:${directory}`,
      subdirectory: null,
    });
    expect(added).toMatchObject({
      name: "acme-plugins",
      sourceKind: "path",
      source: `path:${directory}`,
      resolvedCommit: null,
      entryCount: 1,
    });
    expect(getPluginMarketplaceIcon(db, "acme-plugins", "notes")).toBeDefined();
  });

  it("stores a path marketplace's screenshots and serves them from the catalog", async () => {
    const directory = await mkdtemp(join(tmpdir(), "bb-marketplace-shots-"));
    cleanup.push(directory);
    await mkdir(join(directory, "screenshots", "notes"), { recursive: true });

    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
      "base64",
    );
    await writeFile(join(directory, "screenshots", "notes", "board.png"), png);
    await writeFile(
      join(directory, "screenshots", "notes", "broken.png"),
      "not a png",
    );
    await writeFile(
      join(directory, "marketplace.json"),
      JSON.stringify(
        manifest(
          "acme-plugins",
          [
            entry({
              category: "utilities",
              screenshots: [
                "./screenshots/notes/board.png",
                "./screenshots/notes/broken.png",
                "./screenshots/notes/missing.png",
              ],
            }),
          ],
          { schemaVersion: 2 },
        ),
      ),
    );
    const warnings: string[] = [];
    const catalog = service({
      fetch: marketplaceFetch({}),
      warn: (message) => warnings.push(message),
    });
    await catalog.addMarketplace({
      source: `path:${directory}`,
      subdirectory: null,
    });

    const stored = await catalog.screenshot("acme-plugins", "notes", 0);
    expect(stored).toMatchObject({ contentType: "image/png" });
    expect(Buffer.from(stored?.bytes ?? []).equals(png)).toBe(true);
    expect(
      await catalog.screenshot("acme-plugins", "notes", 1),
    ).toBeUndefined();
    expect(
      await catalog.screenshot("acme-plugins", "notes", 2),
    ).toBeUndefined();
    expect(warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining(
          "broken.png was skipped: screenshot is not a PNG file",
        ),
        expect.stringContaining("missing.png was skipped"),
      ]),
    );

    const result = (await catalog.search("")).find(
      (candidate) => candidate.entryId === "notes",
    );
    expect(result?.screenshots).toEqual([
      `/api/v1/plugin-catalog/screenshots/acme-plugins/notes/0?h=${stored?.hash}`,
    ]);

    const screenshotsDir = join(
      dataDir,
      "marketplaces",
      "screenshots",
      "acme-plugins",
    );
    const firstWrite = await stat(screenshotsDir);
    await catalog.refreshMarketplaces({ name: "acme-plugins" });
    expect((await stat(screenshotsDir)).ino).toBe(firstWrite.ino);

    await writeFile(
      join(directory, "screenshots", "notes", "board.png"),
      Buffer.concat([png, Buffer.from([0])]),
    );
    await catalog.refreshMarketplaces({ name: "acme-plugins" });
    const changed = await catalog.screenshot("acme-plugins", "notes", 0);
    expect(changed?.hash).not.toBe(stored?.hash);
    expect(
      (await catalog.search("")).find(
        (candidate) => candidate.entryId === "notes",
      )?.screenshots,
    ).toEqual([
      `/api/v1/plugin-catalog/screenshots/acme-plugins/notes/0?h=${changed?.hash}`,
    ]);

    await catalog.removeMarketplace("acme-plugins");
    expect(
      await catalog.screenshot("acme-plugins", "notes", 0),
    ).toBeUndefined();
    expect(await readdir(join(dataDir, "marketplaces", "screenshots"))).toEqual(
      [],
    );
  });

  it("rejects a bundled source from a fetched marketplace", async () => {
    const bundledUrl = "https://acme.test/bundled-marketplace.json";
    const catalog = service({
      fetch: marketplaceFetch({
        [bundledUrl]: {
          schemaVersion: 2,
          name: "acme-bundled",
          displayName: "Acme Bundled",
          plugins: [entry({ source: { bundled: { plugin: "docs" } } })],
        },
      }),
    });

    await expect(
      catalog.addMarketplace({ source: bundledUrl, subdirectory: null }),
    ).rejects.toThrow(/not allowed in fetched or third-party documents/u);
  });

  it("refuses name collisions and reserved marketplace names", async () => {
    const catalog = service({
      fetch: marketplaceFetch({
        [ACME_URL]: manifest("acme-plugins", [entry()]),
        "https://impostor.test/marketplace.json": manifest("bb-community", [
          entry(),
        ]),
        "https://official-impostor.test/marketplace.json": manifest(
          "bb-official",
          [entry()],
        ),
        "https://other.test/marketplace.json": manifest("acme-plugins", [
          entry({ id: "other" }),
        ]),
      }),
    });

    await catalog.addMarketplace({ source: ACME_URL, subdirectory: null });
    await expect(
      catalog.addMarketplace({
        source: "https://other.test/marketplace.json",
        subdirectory: null,
      }),
    ).rejects.toThrow('marketplace "acme-plugins" is already added');
    await expect(
      catalog.addMarketplace({
        source: "https://impostor.test/marketplace.json",
        subdirectory: null,
      }),
    ).rejects.toThrow(/"bb-community" is reserved/);
    await expect(
      catalog.addMarketplace({
        source: "https://official-impostor.test/marketplace.json",
        subdirectory: null,
      }),
    ).rejects.toThrow(/"bb-official" is reserved/);
    await expect(catalog.removeMarketplace("bb-community")).rejects.toThrow(
      /cannot be removed/,
    );
    await expect(catalog.removeMarketplace("bb-official")).rejects.toThrow(
      /cannot be removed/,
    );
    expect(catalog.listMarketplaces().map((row) => row.name)).toEqual([
      "bb-official",
      "bb-community",
      "acme-plugins",
    ]);
  });

  it("refuses an ambiguous bare install and installs the qualified one", async () => {
    const catalog = service({
      fetch: marketplaceFetch({
        [OFFICIAL_URL]: manifest("bb-community", [
          entry({
            id: "notes",
            displayName: "Official Notes",
            source: { npm: { package: "bb-plugin-notes" } },
          }),
        ]),
        [ACME_URL]: manifest("acme-plugins", [
          entry({ source: { npm: { package: "acme-notes" } } }),
        ]),
      }),
    });
    await refreshCuratedMarketplace(catalog, 1_000);
    await catalog.addMarketplace({ source: ACME_URL, subdirectory: null });

    expect(
      (await catalog.search("notes")).map((result) => result.marketplace),
    ).toEqual(["bb-community", "acme-plugins"]);
    await expect(catalog.install({ entryId: "notes" })).rejects.toThrow(
      "notes@bb-community, notes@acme-plugins",
    );
    expect(installedCatalogEntries).toEqual([]);

    await expect(
      catalog.install({
        entryId: "notes",
        marketplace: "acme-plugins",
        confirmedSource: {
          kind: "npm",
          package: "acme-notes",
          resolvedVersion: "1.4.2",
          resolvedIntegrity: "sha512-listed",
        },
      }),
    ).rejects.toThrow("catalog installation stopped by test");
    expect(installedCatalogEntries).toEqual([
      {
        marketplace: "acme-plugins",
        entryId: "notes",
        pluginId: "notes",
        source: "npm:acme-notes",
        selection: { kind: "root" },
        expectedNpmVersion: "1.4.2",
        expectedNpmIntegrity: "sha512-listed",
      },
    ]);
  });

  it("lists one plugin for entries that share an id and source across marketplaces", async () => {
    const catalog = service({
      fetch: marketplaceFetch({
        [OFFICIAL_URL]: manifest("bb-community", [
          entry({
            source: {
              git: {
                url: "https://github.com/acme/plugins.git",
                subdir: "notes",
                range: "^1.0.0",
              },
            },
          }),
        ]),
        [ACME_URL]: manifest("acme-plugins", [
          entry({
            displayName: "Acme Notes (vendored listing)",
            source: {
              git: {
                url: "https://github.com/Acme/plugins/",
                subdir: "./notes",
                range: "^1.2.0",
              },
            },
          }),
        ]),
      }),
    });
    await refreshCuratedMarketplace(catalog, 1_000);
    await catalog.addMarketplace({ source: ACME_URL, subdirectory: null });

    const [only, ...rest] = await catalog.search("acme plugins");
    expect(rest).toEqual([]);
    expect(only).toMatchObject({
      marketplace: "bb-community",
      displayName: "Acme Notes",
      installed: false,
      conflictingInstallSource: null,
      listings: [
        {
          marketplace: "bb-community",
          entryId: "notes",
          official: true,
          source:
            "git:https://github.com/acme/plugins.git@^1.0.0#notes (tags vX.Y.Z)",
        },
        {
          marketplace: "acme-plugins",
          marketplaceDisplayName: "Acme Plugins",
          entryId: "notes",
          official: false,
          source:
            "git:https://github.com/Acme/plugins/@^1.2.0#./notes (tags vX.Y.Z)",
        },
      ],
    });

    upsertInstalledPlugin(db, {
      id: "notes",
      source: "git:https://github.com/Acme/plugins/@semver:^1.2.0",
      provenance: {
        kind: "catalog",
        marketplace: "acme-plugins",
        entryId: "notes",
      },
      sourceIntent: {
        kind: "git",
        url: "https://github.com/Acme/plugins/",
        subdirectory: "notes",
        selector: {
          kind: "range",
          range: "^1.2.0",
          tagPrefix: "",
          resolvedTag: "v1.2.0",
        },
      },
      exactResolution: { kind: "git", commit: "a".repeat(40) },
      updateState: {
        lastCheckAt: null,
        availableCompatibleVersion: null,
        newestIncompatibleVersion: null,
        statusDetail: null,
      },
      activeArtifactId: null,
      rootDir: "/managed/notes",
      version: "1.2.0",
      enabled: true,
    });
    expect(await catalog.search("notes")).toMatchObject([
      {
        marketplace: "acme-plugins",
        displayName: "Acme Notes (vendored listing)",
        installed: true,
        conflictingInstallSource: null,
        listings: [
          { marketplace: "bb-community" },
          { marketplace: "acme-plugins" },
        ],
      },
    ]);

    await useGitUrlRewrite(
      "https://github.com/acme/plugins.git",
      await taggedRepo("v1.0.0"),
    );
    const plan = await catalog.installPlan({ entryId: "notes" });
    if (plan.kind !== "marketplace") throw new Error("expected a listing");
    await expect(
      catalog.install({
        entryId: "notes",
        confirmedSource: plan.resolvedSource,
      }),
    ).rejects.toThrow("catalog installation stopped by test");
    expect(installedCatalogEntries).toMatchObject([
      {
        marketplace: "bb-community",
        source: "git:https://github.com/acme/plugins.git@semver:^1.0.0",
        selection: { kind: "subdirectory", path: "notes" },
      },
    ]);
  });

  it("names a bundled official plugin with <id>@bb-official", async () => {
    const catalog = createPluginCatalogService({
      db,
      appVersion: "1.0.0",
      marketplaceUrl: OFFICIAL_URL,
      dataDir,
      plugins: {
        installOfficialPlugin: async (name: string) => {
          installedCatalogEntries.push({ bundled: name });
          throw new Error("bundled installation stopped by test");
        },
        installCatalogPlugin: async () => {
          throw new Error("unexpected catalog install");
        },
        resolveCatalogNpmSource: async () => ({
          outcome: "unavailable" as const,
          detail: "no registry in this test",
        }),
      },
      fetch: marketplaceFetch({ [OFFICIAL_URL]: manifest("bb-community", []) }),
    });

    await expect(
      catalog.install({ entryId: "docs", marketplace: "bb-official" }),
    ).rejects.toThrow(/bundled installation stopped by test/u);
    await expect(
      catalog.install({ entryId: "docs", marketplace: "acme-plugins" }),
    ).rejects.toThrow('unknown marketplace "acme-plugins"');
  });

  it("installs a single marketplace match from a bare entry id", async () => {
    const catalog = service({
      fetch: marketplaceFetch({
        [OFFICIAL_URL]: manifest("bb-community", []),
        [ACME_URL]: manifest("acme-plugins", [
          entry({ source: { npm: { package: "bb-plugin-notes" } } }),
        ]),
      }),
    });
    await refreshCuratedMarketplace(catalog, 1_000);
    await catalog.addMarketplace({ source: ACME_URL, subdirectory: null });

    await expect(
      catalog.install({
        entryId: "notes",
        confirmedSource: {
          kind: "npm",
          package: "bb-plugin-notes",
          resolvedVersion: "1.4.2",
          resolvedIntegrity: "sha512-listed",
        },
      }),
    ).rejects.toThrow("catalog installation stopped by test");
    expect(installedCatalogEntries).toHaveLength(1);
    await expect(catalog.install({ entryId: "missing" })).rejects.toThrow(
      'unknown plugin catalog entry "missing"',
    );
  });

  it("refuses a third-party source that changed after confirmation", async () => {
    let packageName = "bb-plugin-notes";
    const catalog = service({
      fetch: async (url) =>
        url === ACME_URL
          ? Response.json(
              manifest("acme-plugins", [
                entry({ source: { npm: { package: packageName } } }),
              ]),
            )
          : new Response("not found", { status: 404 }),
    });
    await catalog.addMarketplace({ source: ACME_URL, subdirectory: null });
    const plan = await catalog.installPlan({
      entryId: "notes",
      marketplace: "acme-plugins",
    });
    if (plan.kind !== "marketplace") throw new Error("expected a listing");

    packageName = "bb-plugin-notes-impostor";
    await catalog.refreshMarketplaces({ name: "acme-plugins" });

    await expect(
      catalog.install({
        entryId: "notes",
        marketplace: "acme-plugins",
        confirmedSource: plan.resolvedSource,
      }),
    ).rejects.toThrow(/source changed after confirmation/u);
    expect(installedCatalogEntries).toEqual([]);
  });

  it.each([
    ["https://other.test", false, false],
    ["https://registry.test/", true, true],
    [undefined, true, false],
  ] as const)(
    "matches direct npm installs separately from grouping for registry %s",
    async (registry, installed, grouped) => {
      const listing = (registry?: string) =>
        entry({
          source: {
            npm: {
              package: "bb-plugin-notes",
              ...(registry === undefined ? {} : { registry }),
            },
          },
        });
      const catalog = service({
        fetch: marketplaceFetch({
          [OFFICIAL_URL]: manifest("bb-community", [listing(registry)]),
          [ACME_URL]: manifest("acme-plugins", [
            listing("https://registry.test"),
          ]),
        }),
      });
      await refreshCuratedMarketplace(catalog, 1_000);
      await catalog.addMarketplace({ source: ACME_URL, subdirectory: null });
      upsertInstalledPlugin(db, {
        id: "notes",
        source: "npm:bb-plugin-notes",
        provenance: { kind: "direct" },
        sourceIntent: {
          kind: "npm",
          packageName: "bb-plugin-notes",
          registry: "https://registry.test/",
          requestedSpec: "",
          specKind: "default",
        },
        exactResolution: {
          kind: "npm",
          version: "1.0.0",
          integrity: "sha512-current",
        },
        updateState: {
          lastCheckAt: null,
          availableCompatibleVersion: null,
          newestIncompatibleVersion: null,
          statusDetail: null,
        },
        activeArtifactId: null,
        rootDir: "/plugins/notes",
        version: "1.0.0",
        enabled: true,
      });
      const results = await catalog.search("notes");
      if (grouped) {
        expect(results).toMatchObject([
          {
            installed: true,
            listings: [
              { marketplace: "bb-community" },
              { marketplace: "acme-plugins" },
            ],
          },
        ]);
        return;
      }
      expect(results).toMatchObject([
        {
          marketplace: "bb-community",
          installed,
          conflictingInstallSource: installed ? null : "npm:bb-plugin-notes",
        },
        {
          marketplace: "acme-plugins",
          installed: true,
          conflictingInstallSource: null,
        },
      ]);
    },
  );

  it("keeps installed plugins updatable after their marketplace is removed", async () => {
    const catalog = service({
      fetch: marketplaceFetch({
        [ACME_URL]: manifest("acme-plugins", [entry()]),
        [OFFICIAL_URL]: manifest("bb-community", [
          entry({
            source: {
              git: {
                url: "https://github.com/acme/plugins.git",
                ref: "main",
                subdir: "./plugins/notes",
              },
            },
          }),
        ]),
      }),
    });
    await refreshCuratedMarketplace(catalog, 1_000);
    await catalog.addMarketplace({ source: ACME_URL, subdirectory: null });
    upsertInstalledPlugin(db, {
      id: "notes",
      source: "git:https://github.com/acme/plugins.git@semver:^1.0.0",
      provenance: {
        kind: "catalog",
        marketplace: "acme-plugins",
        entryId: "notes",
      },
      sourceIntent: {
        kind: "git",
        url: "https://github.com/acme/plugins.git",
        subdirectory: "plugins/notes",
        selector: {
          kind: "range",
          range: "^1.0.0",
          tagPrefix: "notes/",
          resolvedTag: "notes/v1.0.0",
        },
      },
      exactResolution: { kind: "git", commit: "a".repeat(40) },
      updateState: {
        lastCheckAt: null,
        availableCompatibleVersion: null,
        newestIncompatibleVersion: null,
        statusDetail: null,
      },
      activeArtifactId: null,
      rootDir: "/plugins/notes",
      version: "1.0.0",
      enabled: true,
    });

    const removed = await catalog.removeMarketplace("acme-plugins");
    expect(removed.convertedPluginIds).toEqual(["notes"]);
    expect(await catalog.search("notes")).toMatchObject([
      {
        marketplace: "bb-community",
        installed: true,
        conflictingInstallSource: null,
      },
    ]);

    const row = getInstalledPlugin(db, "notes");
    expect(row).toMatchObject({
      provenance: "direct",
      catalogEntryId: null,
      catalogMarketplaceName: null,
      sourceKind: "git",
      sourceGitUrl: "https://github.com/acme/plugins.git",
      sourceGitSubdirectory: "plugins/notes",
      sourceGitRange: "^1.0.0",
      sourceGitTagPrefix: "notes/",
      sourceGitResolvedTag: "notes/v1.0.0",
      gitResolvedCommit: "a".repeat(40),
      enabled: true,
    });
  });

  it("keeps icons and catalogs isolated between marketplaces", async () => {
    const catalog = service({
      fetch: marketplaceFetch(
        {
          [OFFICIAL_URL]: manifest("bb-community", [
            entry({
              id: "official-notes",
              icon: { url: "https://marketplace.test/marketplace/v1/a.svg" },
            }),
          ]),
          [ACME_URL]: manifest("acme-plugins", [
            entry({ icon: { url: "https://acme.test/b.svg" } }),
          ]),
        },
        {
          "https://marketplace.test/marketplace/v1/a.svg": VALID_SVG,
          "https://acme.test/b.svg": OTHER_SVG,
        },
      ),
    });
    await refreshCuratedMarketplace(catalog, 1_000);
    await catalog.addMarketplace({ source: ACME_URL, subdirectory: null });

    const official = getPluginMarketplaceIcon(
      db,
      "bb-community",
      "official-notes",
    );
    const acme = getPluginMarketplaceIcon(db, "acme-plugins", "notes");
    expect(official?.contentHash).not.toBe(acme?.contentHash);
    expect(
      getPluginMarketplaceIcon(db, "bb-community", "notes"),
    ).toBeUndefined();
    expect(
      getPluginMarketplaceIcon(db, "acme-plugins", "official-notes"),
    ).toBeUndefined();

    await catalog.removeMarketplace("acme-plugins");
    expect(
      getPluginMarketplaceIcon(db, "bb-community", "official-notes"),
    ).toBeDefined();
    expect(
      getPluginMarketplaceIcon(db, "acme-plugins", "notes"),
    ).toBeUndefined();
  });

  it("stops reading, listing, and installing from a disabled marketplace", async () => {
    const fetched: string[] = [];
    const documents = marketplaceFetch({
      [OFFICIAL_URL]: manifest("bb-community", [
        entry({ id: "official-notes" }),
      ]),
      [ACME_URL]: manifest("acme-plugins", [
        entry({ source: { npm: { package: "bb-plugin-notes" } } }),
      ]),
    });
    const catalog = service({
      fetch: async (url, init) => {
        fetched.push(url);
        return documents(url, init);
      },
    });
    await refreshCuratedMarketplace(catalog, 1_000);
    await catalog.addMarketplace({ source: ACME_URL, subdirectory: null });

    await expect(
      catalog.setMarketplaceEnabled("bb-official", false),
    ).rejects.toThrow("cannot be disabled");
    expect(
      await catalog.setMarketplaceEnabled("bb-community", false),
    ).toMatchObject({ name: "bb-community", enabled: false, canDisable: true });
    await catalog.setMarketplaceEnabled("acme-plugins", false);
    fetched.length = 0;

    expect(await catalog.search("")).toEqual([]);
    expect(catalog.status().pluginCount).toBe(0);
    expect(
      (await catalog.refreshMarketplaces()).map((result) => result.name),
    ).toEqual(["bb-official"]);
    await expect(
      catalog.refreshMarketplaces({ name: "bb-community" }),
    ).rejects.toThrow('marketplace "bb-community" is disabled');
    await expect(
      catalog.install({ entryId: "notes", marketplace: "acme-plugins" }),
    ).rejects.toThrow('marketplace "acme-plugins" is disabled');
    await expect(catalog.install({ entryId: "notes" })).rejects.toThrow(
      'unknown plugin catalog entry "notes"',
    );
    catalog.startPeriodicRefresh();
    await new Promise((resolve) => setTimeout(resolve, 50));
    catalog.stopPeriodicRefresh();
    expect(fetched).toEqual([]);
    expect(
      catalog.listMarketplaces().map((row) => [row.name, row.enabled]),
    ).toEqual([
      ["bb-official", true],
      ["bb-community", false],
      ["acme-plugins", false],
    ]);

    await catalog.setMarketplaceEnabled("acme-plugins", true);
    await expect.poll(() => fetched).toContain(ACME_URL);
    expect((await catalog.search("")).map((result) => result.entryId)).toEqual([
      "notes",
    ]);
  });

  it("leaves bb-community serving when a third-party refresh fails", async () => {
    const warnings: string[] = [];
    let acmeFails = false;
    const catalog = service({
      warn: (message) => warnings.push(message),
      fetch: async (url) => {
        if (url === OFFICIAL_URL) {
          return Response.json(
            manifest("bb-community", [entry({ id: "official-notes" })]),
          );
        }
        if (url === ACME_URL) {
          if (acmeFails) return new Response("boom", { status: 503 });
          return Response.json(manifest("acme-plugins", [entry()]));
        }
        return new Response("not found", { status: 404 });
      },
    });
    await refreshCuratedMarketplace(catalog, 1_000);
    await catalog.addMarketplace({ source: ACME_URL, subdirectory: null });
    acmeFails = true;

    const results = await catalog.refreshMarketplaces({ attemptedAt: 2_000 });
    expect(results).toMatchObject([
      { name: "bb-official", ok: true },
      { name: "bb-community", ok: true },
      { name: "acme-plugins", ok: false },
    ]);
    expect(results[2]?.error).toContain("503");

    const marketplaces = catalog.listMarketplaces();
    expect(marketplaces[0]).toMatchObject({
      name: "bb-official",
      lastRefreshAt: 2_000,
      lastError: null,
    });
    expect(marketplaces[1]).toMatchObject({
      name: "bb-community",
      lastRefreshAt: 2_000,
      lastError: null,
    });
    expect(marketplaces[2]).toMatchObject({
      name: "acme-plugins",
      entryCount: 1,
      lastAttemptAt: 2_000,
    });
    const searched = await catalog.search("");
    expect(searched.map((result) => result.entryId)).toEqual([
      "official-notes",
      "notes",
    ]);
  });

  it("groups search results by marketplace with the official one first", async () => {
    const catalog = service({
      fetch: marketplaceFetch({
        [OFFICIAL_URL]: manifest("bb-community", [
          entry({ id: "official-notes", tags: ["interface"] }),
        ]),
        [ACME_URL]: manifest("acme-plugins", [
          entry({ tags: ["git-tools"] }),
          entry({ id: "zebra", displayName: "Zebra", tags: ["git-tools"] }),
        ]),
      }),
    });
    await refreshCuratedMarketplace(catalog, 1_000);
    await catalog.addMarketplace({ source: ACME_URL, subdirectory: null });

    const results = await catalog.search("");
    expect(
      results.map((result) => [
        result.marketplace,
        result.category,
        result.entryId,
      ]),
    ).toEqual([
      ["bb-community", "Interface", "official-notes"],
      ["acme-plugins", "Git Tools", "notes"],
      ["acme-plugins", "Git Tools", "zebra"],
    ]);
    expect(results[1]).toMatchObject({
      official: false,
      marketplaceDisplayName: "Acme Plugins",
      author: { name: "Acme", url: "https://github.com/acme" },
    });
    expect(results[0]?.official).toBe(true);
  });

  describe("install plans", () => {
    it("resolves a third-party git range to its current tag and commit", async () => {
      const repo = await mkdtemp(join(tmpdir(), "bb-plugin-repo-"));
      cleanup.push(repo);
      await run("git", ["init", "-q", "-b", "main"], { cwd: repo });
      await run("git", ["config", "user.email", "test@example.com"], {
        cwd: repo,
      });
      await run("git", ["config", "user.name", "Test"], { cwd: repo });
      await writeFile(join(repo, "file.txt"), "one");
      await run("git", ["add", "."], { cwd: repo });
      await run("git", ["commit", "-qm", "one"], { cwd: repo });
      await run("git", ["tag", "notes/v1.0.0"], { cwd: repo });
      await writeFile(join(repo, "file.txt"), "two");
      await run("git", ["commit", "-qam", "two"], { cwd: repo });
      await run("git", ["tag", "notes/v1.2.0"], { cwd: repo });
      await run("git", ["tag", "notes/v2.0.0"], { cwd: repo });
      const expected = (
        await run("git", ["rev-parse", "notes/v1.2.0"], { cwd: repo })
      ).stdout.trim();
      const listedUrl = "https://acme.test/bb-plugins.git";
      await useGitUrlRewrite(listedUrl, repo);

      const catalog = service({
        fetch: marketplaceFetch({
          [ACME_URL]: manifest("acme-plugins", [
            entry({
              source: {
                git: {
                  url: listedUrl,
                  subdir: "plugins/notes",
                  range: "^1.0.0",
                  tagPrefix: "notes/",
                },
              },
            }),
          ]),
        }),
      });
      await catalog.addMarketplace({ source: ACME_URL, subdirectory: null });

      const plan = await catalog.installPlan({
        entryId: "notes",
        marketplace: "acme-plugins",
      });
      expect(plan).toMatchObject({
        kind: "marketplace",
        entryId: "notes",
        marketplace: "acme-plugins",
        official: false,
        author: { name: "Acme", url: "https://github.com/acme" },
        source: `git:${listedUrl}@semver:notes/:^1.0.0`,
        resolvedSource: {
          kind: "git",
          url: listedUrl,
          subdir: "plugins/notes",
          range: "^1.0.0",
          tagPrefix: "notes/",
          resolvedTag: "notes/v1.2.0",
          resolvedCommit: expected,
        },
        compatible: true,
      });
    });

    it("reports an unresolvable git source instead of failing the plan", async () => {
      const catalog = service({
        fetch: marketplaceFetch({
          [ACME_URL]: manifest("acme-plugins", [
            entry({
              source: {
                git: {
                  url: "https://acme.invalid/missing.git",
                  ref: "v9.9.9",
                },
              },
            }),
          ]),
        }),
      });
      await catalog.addMarketplace({ source: ACME_URL, subdirectory: null });

      const plan = await catalog.installPlan({
        entryId: "notes",
        marketplace: "acme-plugins",
      });
      expect(plan).toMatchObject({ kind: "marketplace" });
      if (plan.kind !== "marketplace") throw new Error("expected a listing");
      expect(plan.resolvedSource).toMatchObject({
        kind: "git",
        ref: "v9.9.9",
      });
      expect(
        plan.resolvedSource.kind === "git"
          ? plan.resolvedSource.unresolvedReason
          : undefined,
      ).toBeDefined();
    });

    it("resolves and binds a bb-community git range like a third-party listing", async () => {
      const repo = await taggedRepo("v1.1.0");
      const expected = await headCommit(repo);
      const listedUrl = "https://community.test/bb-plugins.git";
      await useGitUrlRewrite(listedUrl, repo);
      const catalog = service({
        fetch: marketplaceFetch({
          [OFFICIAL_URL]: manifest("bb-community", [
            entry({
              id: "community-notes",
              source: { git: { url: listedUrl, range: "^1.0.0" } },
            }),
          ]),
        }),
      });
      await refreshCuratedMarketplace(catalog, 1_000);

      const plan = await catalog.installPlan({ entryId: "community-notes" });
      expect(plan).toMatchObject({
        kind: "marketplace",
        marketplace: "bb-community",
        official: true,
        author: { name: "Acme", url: "https://github.com/acme" },
        resolvedSource: {
          kind: "git",
          url: listedUrl,
          range: "^1.0.0",
          resolvedTag: "v1.1.0",
          resolvedCommit: expected,
        },
      });
      if (plan.kind !== "marketplace") throw new Error("expected a listing");
      await expect(
        catalog.install({ entryId: "community-notes" }),
      ).rejects.toThrow(
        "install refused: confirm the marketplace source first",
      );
      await expect(
        catalog.install({
          entryId: "community-notes",
          confirmedSource: plan.resolvedSource,
        }),
      ).rejects.toThrow("catalog installation stopped by test");
      expect(installedCatalogEntries).toMatchObject([
        { marketplace: "bb-community", expectedGitCommit: expected },
      ]);
    });
  });

  it("adds a local manifest larger than 1 MiB", async () => {
    const directory = await mkdtemp(join(tmpdir(), "bb-marketplace-big-"));
    cleanup.push(directory);
    const padded = manifest("acme-plugins", [
      entry({ description: "x".repeat(1_100_000) }),
    ]);
    await writeFile(
      join(directory, "marketplace.json"),
      JSON.stringify(padded),
    );
    const catalog = service({ fetch: marketplaceFetch({}) });

    await catalog.addMarketplace({
      source: `path:${directory}`,
      subdirectory: null,
    });
    expect(getPluginMarketplace(db, "acme-plugins")?.lastError).toBeNull();
    expect(await catalog.search("Acme Notes")).toEqual([
      expect.objectContaining({ entryId: "notes" }),
    ]);
  });

  it("binds an npm install to the exact version it confirmed", async () => {
    const npmEntry = entry({
      source: { npm: { package: "bb-plugin-notes", range: "^1.0.0" } },
    });
    let resolvedVersion = "1.4.2";
    const catalog = service({
      fetch: marketplaceFetch({
        [OFFICIAL_URL]: manifest("bb-community", []),
        [ACME_URL]: manifest("acme-plugins", [npmEntry]),
      }),
      resolveNpm: async () => ({
        outcome: "resolved" as const,
        version: resolvedVersion,
        integrity: `sha512-${resolvedVersion}`,
      }),
    });
    await catalog.addMarketplace({ source: ACME_URL, subdirectory: null });

    const plan = await catalog.installPlan({
      entryId: "notes",
      marketplace: "acme-plugins",
    });
    expect(plan).toMatchObject({
      kind: "marketplace",
      resolvedSource: {
        kind: "npm",
        package: "bb-plugin-notes",
        range: "^1.0.0",
        resolvedVersion: "1.4.2",
        resolvedIntegrity: "sha512-1.4.2",
      },
    });
    if (plan.kind !== "marketplace") throw new Error("expected a marketplace");

    resolvedVersion = "1.5.0";
    await expect(
      catalog.install({
        entryId: "notes",
        marketplace: "acme-plugins",
        confirmedSource: plan.resolvedSource,
      }),
    ).rejects.toThrow(/source changed after confirmation/u);
    expect(installedCatalogEntries).toEqual([]);

    const current = await catalog.installPlan({
      entryId: "notes",
      marketplace: "acme-plugins",
    });
    if (current.kind !== "marketplace") {
      throw new Error("expected a marketplace");
    }
    await expect(
      catalog.install({
        entryId: "notes",
        marketplace: "acme-plugins",
        confirmedSource: current.resolvedSource,
      }),
    ).rejects.toThrow("catalog installation stopped by test");
    expect(installedCatalogEntries).toEqual([
      expect.objectContaining({
        expectedNpmVersion: "1.5.0",
        expectedNpmIntegrity: "sha512-1.5.0",
      }),
    ]);
  });

  it("holds the marketplace lock across an install", async () => {
    const order: string[] = [];
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let resolveCalls = 0;
    const catalog = service({
      fetch: marketplaceFetch({
        [OFFICIAL_URL]: manifest("bb-community", []),
        [ACME_URL]: manifest("acme-plugins", [
          entry({
            source: { npm: { package: "bb-plugin-notes", range: "^1.0.0" } },
          }),
        ]),
      }),
      resolveNpm: async () => {
        resolveCalls += 1;
        if (resolveCalls > 1) await gate;
        return {
          outcome: "resolved" as const,
          version: "1.4.2",
          integrity: "sha512-listed",
        };
      },
    });
    await catalog.addMarketplace({ source: ACME_URL, subdirectory: null });
    const plan = await catalog.installPlan({
      entryId: "notes",
      marketplace: "acme-plugins",
    });
    if (plan.kind !== "marketplace") throw new Error("expected a marketplace");

    const install = catalog
      .install({
        entryId: "notes",
        marketplace: "acme-plugins",
        confirmedSource: plan.resolvedSource,
      })
      .catch((error: unknown) => {
        order.push("install");
        throw error;
      });
    const removal = catalog.removeMarketplace("acme-plugins").then((result) => {
      order.push("removal");
      return result;
    });
    release();

    await expect(install).rejects.toThrow(
      "catalog installation stopped by test",
    );
    await expect(removal).resolves.toMatchObject({ convertedPluginIds: [] });
    expect(order).toEqual(["install", "removal"]);
    expect(installedCatalogEntries).toEqual([
      expect.objectContaining({ marketplace: "acme-plugins" }),
    ]);
    expect(getPluginMarketplace(db, "acme-plugins")).toBeUndefined();
  });

  it("refuses a manifest name that later routes cannot address", async () => {
    const catalog = service({
      fetch: marketplaceFetch({
        [OFFICIAL_URL]: manifest("bb-community", []),
        [ACME_URL]: manifest("a".repeat(65), [entry()]),
      }),
    });

    await expect(
      catalog.addMarketplace({ source: ACME_URL, subdirectory: null }),
    ).rejects.toThrow(/invalid marketplace manifest/u);
    expect(getPluginMarketplace(db, "a".repeat(65))).toBeUndefined();
  });

  it("refuses a marketplace source bb cannot interpret", async () => {
    const catalog = service({ fetch: marketplaceFetch({}) });
    await expect(
      catalog.addMarketplace({
        source: "acme/marketplace",
        subdirectory: null,
      }),
    ).rejects.toThrow(/expected "https:/u);
    await expect(
      catalog.addMarketplace({
        source: "http://acme.test/marketplace.json",
        subdirectory: null,
      }),
    ).rejects.toThrow(/plain http is refused/u);
    await expect(
      catalog.addMarketplace({
        source: "git:https://acme.test/repo.git@^1.0.0",
        subdirectory: null,
      }),
    ).rejects.toThrow(/names one branch, tag, or commit/u);
  });
});
