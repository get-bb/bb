import type {
  DiscoveredSkill,
  HostDaemonOnlineRpcRequestMessage,
} from "@bb/host-daemon-contract";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setExperiments } from "@bb/db";
import { defaultExperiments } from "@bb/domain";
import {
  registrySkillInstallJobResponseSchema,
  skillContentResponseSchema,
  skillFilesResponseSchema,
  skillListResponseSchema,
} from "@bb/server-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { writeRegistrySkillProvenance } from "../../src/services/skills/registry-skill-provenance.js";
import { providerHasNativeRootSurface } from "../../src/services/providers/native-roots.js";
import { registerHostRpcResponder } from "../helpers/host-rpc.js";
import { declaredNativeRootScan } from "../helpers/provider-registry.js";
import { healthAnswer } from "../helpers/provider-model-catalogs.js";
import { readJson } from "../helpers/json.js";
import {
  seedEnvironment,
  seedHost,
  seedHostSession,
  seedPrimaryHost,
  seedProjectWithSource,
} from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

const installServerRegistrySkillMock = vi.hoisted(() => vi.fn());
vi.mock("../../src/services/skills/registry-skill-install.js", () => ({
  installServerRegistrySkill: installServerRegistrySkillMock,
}));

interface SkillRpcStub {
  requests: HostDaemonOnlineRpcRequestMessage[];
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function registryHtml(args: {
  source: string;
  skillId: string;
  name?: string;
  installs?: number;
}): string {
  const id = `${args.source}/${args.skillId}`;
  return `<script type="application/ld+json">${JSON.stringify({
    "@type": "SoftwareApplication",
    name: args.name ?? args.skillId,
    description: `${args.skillId} description`,
    url: `https://www.skills.sh/${id}`,
    interactionStatistic: {
      userInteractionCount: args.installs ?? 100,
    },
  })}</script>`;
}

function registerSkillRpc(
  harness: Parameters<typeof registerHostRpcResponder>[0],
  args: {
    hostId: string;
    sessionId: string;
    skillsByProvider?: Record<string, DiscoveredSkill[]>;
    installedProviders?: readonly string[];
    deletedPath?: string;
    listedFiles?: string[];
    fileContents?: Record<string, string>;
    fileContentsByRoot?: Record<string, string>;
    readFileErrorCode?: string;
    writeConflicts?: boolean;
  },
): SkillRpcStub {
  const stub: SkillRpcStub = { requests: [] };
  const responder = registerHostRpcResponder(harness, {
    hostId: args.hostId,
    sessionId: args.sessionId,
    handle: (request) => {
      if (request.command.type === "provider.health") {
        return healthAnswer(
          args.installedProviders?.includes(request.command.providerId)
            ? "ready"
            : "not_installed",
        );
      }
      if (request.command.type === "host.list_skills") {
        const byProvider = args.skillsByProvider ?? {};
        const isWorkspaceSkill = (skill: DiscoveredSkill) =>
          skill.rootKind === "bb-project";
        const workspaceSkills = new Map(
          Object.entries(byProvider)
            .filter(([providerId]) => providerId !== "bb-shared")
            .flatMap(([, skills]) => skills)
            .filter(isWorkspaceSkill)
            .map((skill) => [skill.id, skill]),
        );
        return {
          ok: true,
          result: {
            workspaceSkills: [...workspaceSkills.values()],
            sharedSkills: byProvider["bb-shared"] ?? [],
            providers: request.command.providers.map((provider) => ({
              providerId: provider.providerId,
              skills: (byProvider[provider.providerId] ?? []).filter(
                (skill) => !isWorkspaceSkill(skill),
              ),
            })),
          },
        };
      }
      if (request.command.type === "host.delete_skill") {
        return {
          ok: true,
          result: { deletedPath: args.deletedPath ?? "/deleted" },
        };
      }
      if (request.command.type === "host.list_files") {
        const files = args.listedFiles ?? ["SKILL.md"];
        return {
          ok: true,
          result: {
            files: files.map((path) => ({
              path,
              name: path.split("/").at(-1) ?? path,
            })),
            truncated: false,
          },
        };
      }
      if (
        request.command.type === "host.read_file" &&
        args.readFileErrorCode !== undefined
      ) {
        return {
          ok: false,
          errorCode: args.readFileErrorCode,
          errorMessage: "File size 26214401 bytes exceeds the 25 MB limit",
        };
      }
      if (request.command.type === "host.read_file") {
        const content =
          (request.command.rootPath === undefined
            ? undefined
            : args.fileContentsByRoot?.[request.command.rootPath]) ??
          args.fileContents?.[request.command.path] ??
          "# Skill content";
        return {
          ok: true,
          result: {
            path: request.command.path,
            content,
            contentEncoding: "utf8" as const,
            sizeBytes: content.length,
            sha256: "0".repeat(64),
          },
        };
      }
      if (request.command.type === "host.write_file") {
        return {
          ok: true,
          result: args.writeConflicts
            ? {
                outcome: "conflict" as const,
                currentSha256: "2".repeat(64),
              }
            : {
                outcome: "written" as const,
                sha256: "1".repeat(64),
                sizeBytes: request.command.content.length,
              },
        };
      }
      if (request.command.type === "host.write_skill") {
        return {
          ok: true,
          result: args.writeConflicts
            ? {
                outcome: "conflict" as const,
                currentSha256: "2".repeat(64),
              }
            : {
                outcome: "written" as const,
                filePath: `/data/skills/${request.command.name}/SKILL.md`,
                sha256: "1".repeat(64),
              },
        };
      }
      throw new Error(`Unexpected RPC command ${request.command.type}`);
    },
  });
  stub.requests = responder.requests;
  return stub;
}

function discovered(
  name: string,
  rootKind: DiscoveredSkill["rootKind"],
  filePath: string,
): DiscoveredSkill {
  return {
    id: skillId(filePath),
    name,
    description: `${name} skill`,
    filePath,
    realPath: filePath,
    contentSha256: createHash("sha256").update(filePath).digest("hex"),
    rootKind,
    pluginId: rootKind === "plugin" ? (name.split(":", 1)[0] ?? name) : null,
    linked: false,
  };
}

function skillId(filePath: string): string {
  return `skill_${createHash("sha256").update(filePath).digest("hex")}`;
}

async function writePluginSkillFixture(rootPath: string): Promise<{
  pluginRootPath: string;
  skillFilePath: string;
}> {
  const pluginRootPath = join(rootPath, "bb-plugin-skill-catalog-fixture");
  const skillRootPath = join(pluginRootPath, "skills", "plugin-notes");
  await mkdir(skillRootPath, { recursive: true });
  await writeFile(
    join(pluginRootPath, "package.json"),
    JSON.stringify({
      name: "bb-plugin-skill-catalog-fixture",
      version: "0.1.0",
      bb: {
        name: "Skill catalog fixture",
        description: "Contributes one readable skill.",
        branding: { icon: "Zap" },
        server: "./server.ts",
      },
    }),
    "utf8",
  );
  await writeFile(
    join(pluginRootPath, "server.ts"),
    "export default function plugin() {}\n",
    "utf8",
  );
  const skillFilePath = join(skillRootPath, "SKILL.md");
  await writeFile(
    skillFilePath,
    [
      "---",
      "name: plugin-notes",
      "description: Read notes contributed by the fixture plugin.",
      "---",
      "",
      "# Plugin notes",
      "",
    ].join("\n"),
    "utf8",
  );
  await writeFile(
    join(skillRootPath, "reference.md"),
    "# Plugin reference\n",
    "utf8",
  );
  return { pluginRootPath, skillFilePath };
}

describe("public project skills route", () => {
  it("collapses identical registrations across scopes while keeping hidden IDs usable for reads and mutations and different contents distinct", async () => {
    await withTestHarness(
      { sharedSkillRoots: { user: [".agents/skills"], project: [] } },
      async (harness) => {
        const { host, session } = seedHostSession(harness.deps, {
          id: "host-index-aliases",
        });
        seedPrimaryHost(harness.deps, host.id);
        const { project } = seedProjectWithSource(harness.deps, {
          hostId: host.id,
          path: "/tmp/index-aliases",
        });
        const shared = discovered(
          "review",
          "shared-user",
          "/home/.agents/skills/review/SKILL.md",
        );
        const native = {
          ...discovered(
            "review",
            "provider-user",
            "/home/.claude/skills/review/SKILL.md",
          ),
          contentSha256: shared.contentSha256,
        };
        const different = discovered(
          "review",
          "provider-user",
          "/home/.claude/skills/other/SKILL.md",
        );
        const alias = {
          ...discovered(
            "critique",
            "provider-user",
            "/home/.claude/skills/critique/SKILL.md",
          ),
          contentSha256: shared.contentSha256,
        };
        const stub = registerSkillRpc(harness, {
          hostId: host.id,
          sessionId: session.id,
          skillsByProvider: {
            "bb-shared": [shared],
            "claude-code": [native, different, alias],
          },
        });
        const response = await harness.app.request(
          `/api/v1/projects/${project.id}/skills?environmentId=`,
        );
        expect(response.status).toBe(200);
        const listed = skillListResponseSchema.parse(await readJson(response));
        expect(
          listed.skills
            .filter((skill) => skill.name === "review")
            .map((skill) => skill.id),
        ).toEqual([shared.id, different.id]);
        expect(listed.skills.map((skill) => skill.id)).toContain(alias.id);
        const read = await harness.app.request(
          `/api/v1/projects/${project.id}/skills/content?environmentId=&skillId=${native.id}&path=SKILL.md`,
        );
        expect(read.status).toBe(200);
        const edit = await harness.app.request(
          `/api/v1/projects/${project.id}/skills/content`,
          {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              skillId: native.id,
              environmentId: null,
              content: "# Updated native review",
              revision: "0".repeat(64),
            }),
          },
        );
        expect(edit.status).toBe(200);
        expect(stub.requests.map((request) => request.command)).toContainEqual(
          expect.objectContaining({
            type: "host.write_file",
            path: native.filePath,
            content: "# Updated native review",
          }),
        );
        const remove = await harness.app.request(
          `/api/v1/projects/${project.id}/skills`,
          {
            method: "DELETE",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ skillId: native.id, environmentId: null }),
          },
        );
        expect(remove.status).toBe(200);
        expect(stub.requests.map((request) => request.command)).toContainEqual(
          expect.objectContaining({
            type: "host.delete_skill",
            rootPath: "/home/.claude/skills",
            name: "review",
          }),
        );
      },
    );
  });

  it("lists configured shared roots as read-only provider-neutral skills", async () => {
    await withTestHarness(
      {
        sharedSkillRoots: {
          user: [".agents/skills"],
          project: [".agents/skills"],
        },
      },
      async (harness) => {
        const { host, session } = seedHostSession(harness.deps, {
          id: "host-shared-skill-list",
        });
        const { project } = seedProjectWithSource(harness.deps, {
          hostId: host.id,
          path: "/tmp/shared-skill-list",
        });
        const environment = seedEnvironment(harness.deps, {
          hostId: host.id,
          projectId: project.id,
          path: "/tmp/shared-skill-list",
        });
        registerSkillRpc(harness, {
          hostId: host.id,
          sessionId: session.id,
          skillsByProvider: {
            "bb-shared": [
              discovered(
                "portable-review",
                "shared-project",
                "/tmp/shared-skill-list/.agents/skills/portable-review/SKILL.md",
              ),
              discovered(
                "repo-bb-skill",
                "bb-project",
                "/tmp/shared-skill-list/.bb/skills/repo-bb-skill/SKILL.md",
              ),
            ],
          },
        });
        const warn = vi.spyOn(harness.deps.logger, "warn");

        const response = await harness.app.request(
          `/api/v1/projects/${project.id}/skills?environmentId=${environment.id}`,
        );
        expect(response.status).toBe(200);
        const body = skillListResponseSchema.parse(await readJson(response));

        expect(body.skills).toContainEqual({
          id: skillId(
            "/tmp/shared-skill-list/.agents/skills/portable-review/SKILL.md",
          ),
          name: "portable-review",
          description: "portable-review skill",
          providers: [],
          scope: "shared-project",
          pluginId: null,
          filePath:
            "/tmp/shared-skill-list/.agents/skills/portable-review/SKILL.md",
          manageable: false,
          registrySkillId: null,
        });
        expect(body.skills.map((skill) => skill.name)).not.toContain(
          "repo-bb-skill",
        );
        expect(warn).not.toHaveBeenCalledWith(
          expect.anything(),
          "Skipping invalid shared skill",
        );
      },
    );
  });

  it("paginates the supported registry set before slicing pages", async () => {
    await withTestHarness(async (harness) => {
      vi.stubEnv("VERCEL_OIDC_TOKEN", "");
      const homepage = [
        String.raw`\"source\":\"owner/first-repo\",\"skillId\":\"first-skill\",\"name\":\"First skill\",\"installs\":400`,
        String.raw`\"source\":\"catalog.example.com\",\"skillId\":\"unsupported-skill\",\"name\":\"Unsupported skill\",\"installs\":300`,
        String.raw`\"source\":\"owner/second-repo\",\"skillId\":\"second-skill\",\"name\":\"Second skill\",\"installs\":200`,
        String.raw`\"source\":\"owner/third-repo\",\"skillId\":\"third-skill\",\"name\":\"Third skill\",\"installs\":100`,
      ].join("\n");
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL) => {
          const url = String(input);
          if (url === "https://www.skills.sh/trending") {
            return new Response(homepage, { status: 200 });
          }
          if (
            url.startsWith("https://raw.githubusercontent.com/owner/") &&
            url.endsWith("/SKILL.md")
          ) {
            return new Response("# Available skill\n", { status: 200 });
          }
          const match = url.match(
            /^https:\/\/www\.skills\.sh\/owner\/(?<repo>[^/]+)\/(?<skillId>[^/]+)$/u,
          );
          if (match?.groups) {
            return new Response(
              registryHtml({
                source: `owner/${match.groups.repo}`,
                skillId: match.groups.skillId,
              }),
              { status: 200 },
            );
          }
          return new Response(null, { status: 404 });
        }),
      );

      const firstResponse = await harness.app.request(
        "/api/v1/skills-registry?page=0&perPage=2",
      );
      const firstBody = (await readJson(firstResponse)) as {
        skills: Array<{ id: string }>;
        pagination: {
          page: number;
          perPage: number;
          total: number;
          hasMore: boolean;
        };
      };
      expect(firstBody.skills.map((skill) => skill.id)).toEqual([
        "owner/first-repo/first-skill",
        "owner/second-repo/second-skill",
      ]);
      expect(firstBody.pagination).toEqual({
        page: 0,
        perPage: 2,
        total: 3,
        hasMore: true,
      });

      const secondResponse = await harness.app.request(
        "/api/v1/skills-registry?page=1&perPage=2",
      );
      const secondBody = (await readJson(secondResponse)) as {
        skills: Array<{ id: string }>;
        pagination: {
          page: number;
          perPage: number;
          total: number;
          hasMore: boolean;
        };
      };
      expect(secondBody.skills.map((skill) => skill.id)).toEqual([
        "owner/third-repo/third-skill",
      ]);
      expect(secondBody.pagination).toEqual({
        page: 1,
        perPage: 2,
        total: 3,
        hasMore: false,
      });
    });
  });

  it("does not advertise authenticated search pages beyond its fetched window", async () => {
    await withTestHarness(async (harness) => {
      vi.stubEnv("VERCEL_OIDC_TOKEN", "test-token");
      const apiSkills = Array.from({ length: 200 }, (_, index) => ({
        id: `owner/repo-${index}/skill-${index}`,
        slug: `skill-${index}`,
        name: `Skill ${index}`,
        source: `owner/repo-${index}`,
        installs: 200 - index,
        installUrl: null,
        url: `https://www.skills.sh/owner/repo-${index}/skill-${index}`,
      }));
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL) => {
          const url = String(input);
          if (url.startsWith("https://www.skills.sh/api/v1/skills/search?")) {
            return Response.json({
              data: apiSkills,
              pagination: { total: 500, hasMore: true },
            });
          }
          if (url.startsWith("https://www.skills.sh/api/v1/skills/")) {
            return Response.json({
              hash: "registry-revision",
              files: [{ path: "SKILL.md", contents: "# Available skill\n" }],
            });
          }
          return new Response(null, { status: 404 });
        }),
      );

      const response = await harness.app.request(
        "/api/v1/skills-registry?q=skill&page=16&perPage=12",
      );

      expect(response.status).toBe(200);
      const body = (await readJson(response)) as {
        skills: Array<{ id: string }>;
        pagination: {
          page: number;
          perPage: number;
          total: number;
          hasMore: boolean;
        };
      };
      expect(body.skills).toHaveLength(8);
      expect(body.pagination).toEqual({
        page: 16,
        perPage: 12,
        total: 200,
        hasMore: false,
      });
    });
  });

  it("asks the authenticated API for the trending view and keeps its order", async () => {
    await withTestHarness(async (harness) => {
      vi.stubEnv("VERCEL_OIDC_TOKEN", "test-token");
      const requested: string[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL) => {
          const url = String(input);
          if (url.startsWith("https://www.skills.sh/api/v1/skills?")) {
            requested.push(url);
            return Response.json({
              data: [
                {
                  id: "owner/repo/rising",
                  slug: "rising",
                  name: "Rising",
                  source: "owner/repo",
                  installs: 10,
                  installUrl: null,
                  url: "https://www.skills.sh/owner/repo/rising",
                },
                {
                  id: "owner/repo/established",
                  slug: "established",
                  name: "Established",
                  source: "owner/repo",
                  installs: 9_000,
                  installUrl: null,
                  url: "https://www.skills.sh/owner/repo/established",
                },
              ],
              pagination: { total: 2, hasMore: false },
            });
          }
          return new Response(null, { status: 404 });
        }),
      );

      const response = await harness.app.request(
        "/api/v1/skills-registry?page=0&perPage=24",
      );
      const body = (await readJson(response)) as {
        skills: Array<{ id: string }>;
        ranking: string;
      };

      const params = new URL(requested[0] ?? "https://x.invalid").searchParams;
      expect(params.get("view")).toBe("trending");
      expect(params.get("page")).toBe("0");
      expect(params.get("per_page")).toBe("24");
      expect(body.ranking).toBe("trending");
      expect(body.skills.map((skill) => skill.id)).toEqual([
        "owner/repo/rising",
        "owner/repo/established",
      ]);
    });
  });

  it("keeps the trending page's own order but ranks a filtered search", async () => {
    await withTestHarness(async (harness) => {
      vi.stubEnv("VERCEL_OIDC_TOKEN", "");
      const directory = [
        String.raw`\"source\":\"owner/zulu-repo\",\"skillId\":\"zulu-skill\",\"name\":\"Zulu skill\",\"installs\":500`,
        String.raw`\"source\":\"owner/alpha-repo\",\"skillId\":\"alpha-skill\",\"name\":\"Alpha skill\",\"installs\":500`,
      ].join("\n");
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL) => {
          const url = String(input);
          if (
            url === "https://www.skills.sh/trending" ||
            url === "https://www.skills.sh/"
          ) {
            return new Response(directory, { status: 200 });
          }
          return new Response(null, { status: 404 });
        }),
      );

      const browse = (await readJson(
        await harness.app.request("/api/v1/skills-registry?page=0&perPage=24"),
      )) as { skills: Array<{ id: string }> };
      expect(browse.skills.map((skill) => skill.id)).toEqual([
        "owner/zulu-repo/zulu-skill",
        "owner/alpha-repo/alpha-skill",
      ]);

      const search = (await readJson(
        await harness.app.request(
          "/api/v1/skills-registry?q=skill&page=0&perPage=24",
        ),
      )) as { skills: Array<{ id: string }> };
      expect(search.skills.map((skill) => skill.id)).toEqual([
        "owner/alpha-repo/alpha-skill",
        "owner/zulu-repo/zulu-skill",
      ]);
    });
  });

  it("falls back to the all-time directory when trending stops parsing, and says so", async () => {
    await withTestHarness(async (harness) => {
      vi.stubEnv("VERCEL_OIDC_TOKEN", "");
      const allTime = String.raw`\"source\":\"owner/steady-repo\",\"skillId\":\"steady-skill\",\"name\":\"Steady skill\",\"installs\":700`;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL) => {
          const url = String(input);
          if (url === "https://www.skills.sh/trending") {
            return new Response("<html><body>redesigned</body></html>", {
              status: 200,
            });
          }
          if (url === "https://www.skills.sh/") {
            return new Response(allTime, { status: 200 });
          }
          return new Response(null, { status: 404 });
        }),
      );

      const body = (await readJson(
        await harness.app.request("/api/v1/skills-registry?page=0&perPage=24"),
      )) as { skills: Array<{ id: string }>; ranking: string };

      expect(body.skills.map((skill) => skill.id)).toEqual([
        "owner/steady-repo/steady-skill",
      ]);
      expect(body.ranking).toBe("all-time");
    });
  });

  it("degrades to the all-time directory when trending is unreachable, not just unparseable", async () => {
    await withTestHarness(async (harness) => {
      vi.stubEnv("VERCEL_OIDC_TOKEN", "");
      const allTime = String.raw`\"source\":\"owner/steady-repo\",\"skillId\":\"steady-skill\",\"name\":\"Steady skill\",\"installs\":700`;
      for (const trendingFailure of [
        async () => new Response(null, { status: 404 }),
        async () => {
          throw new Error("network down");
        },
      ]) {
        vi.stubGlobal(
          "fetch",
          vi.fn(async (input: string | URL) => {
            const url = String(input);
            if (url === "https://www.skills.sh/trending") {
              return trendingFailure();
            }
            if (url === "https://www.skills.sh/") {
              return new Response(allTime, { status: 200 });
            }
            return new Response(null, { status: 404 });
          }),
        );

        const response = await harness.app.request(
          "/api/v1/skills-registry?page=0&perPage=24",
        );
        expect(response.status).toBe(200);
        const body = (await readJson(response)) as {
          skills: Array<{ id: string }>;
          ranking: string;
        };
        expect(body.skills.map((skill) => skill.id)).toEqual([
          "owner/steady-repo/steady-skill",
        ]);
        expect(body.ranking).toBe("all-time");
      }
    });
  });

  it("returns an empty page, not an error, when a search matches nothing", async () => {
    await withTestHarness(async (harness) => {
      vi.stubEnv("VERCEL_OIDC_TOKEN", "");
      const directory = String.raw`\"source\":\"owner/repo\",\"skillId\":\"present-skill\",\"name\":\"Present skill\",\"installs\":100`;
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(directory, { status: 200 })),
      );

      const response = await harness.app.request(
        "/api/v1/skills-registry?q=nothing-matches-this&page=0&perPage=24",
      );
      expect(response.status).toBe(200);
      const body = (await readJson(response)) as {
        skills: unknown[];
        pagination: { total: number };
      };
      expect(body.skills).toEqual([]);
      expect(body.pagination.total).toBe(0);
    });
  });

  it("fails loudly when no directory page parses", async () => {
    await withTestHarness(async (harness) => {
      vi.stubEnv("VERCEL_OIDC_TOKEN", "");
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response("<html></html>", { status: 200 })),
      );

      const response = await harness.app.request(
        "/api/v1/skills-registry?page=0&perPage=24",
      );
      expect(response.status).toBe(503);
    });
  });

  it("loads a nested GitHub skill path advertised by the registry", async () => {
    await withTestHarness(async (harness) => {
      vi.stubEnv("VERCEL_OIDC_TOKEN", "");
      const homepage = String.raw`\"source\":\"owner/nested-repo\",\"skillId\":\"nested-skill\",\"name\":\"Nested skill\",\"installs\":100`;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL) => {
          const url = String(input);
          if (url === "https://www.skills.sh/trending") {
            return new Response(homepage, { status: 200 });
          }
          if (
            url ===
            "https://api.github.com/repos/owner/nested-repo/git/trees/HEAD?recursive=1"
          ) {
            return Response.json({
              tree: [
                {
                  path: "skills/productivity/nested-skill/SKILL.md",
                  type: "blob",
                },
              ],
            });
          }
          if (
            url ===
            "https://raw.githubusercontent.com/owner/nested-repo/HEAD/skills/productivity/nested-skill/SKILL.md"
          ) {
            return new Response("# Nested skill\n", { status: 200 });
          }
          if (url === "https://www.skills.sh/owner/nested-repo/nested-skill") {
            return new Response(
              registryHtml({
                source: "owner/nested-repo",
                skillId: "nested-skill",
              }),
              { status: 200 },
            );
          }
          return new Response(null, { status: 404 });
        }),
      );

      const response = await harness.app.request(
        "/api/v1/skills-registry?page=0&perPage=24",
      );
      const body = (await readJson(response)) as {
        skills: Array<{ id: string }>;
      };
      expect(body.skills.map((skill) => skill.id)).toEqual([
        "owner/nested-repo/nested-skill",
      ]);
    });
  });

  it("uses the real registry preview when a GitHub folder differs from the skill ID", async () => {
    await withTestHarness(async (harness) => {
      vi.stubEnv("VERCEL_OIDC_TOKEN", "");
      const homepage = String.raw`\"source\":\"owner/aliased-repo\",\"skillId\":\"public-name\",\"name\":\"Public name\",\"installs\":100`;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL) => {
          const url = String(input);
          if (url === "https://www.skills.sh/trending") {
            return new Response(homepage, { status: 200 });
          }
          if (url === "https://www.skills.sh/owner/aliased-repo/public-name") {
            return new Response(
              [
                "<span>SKILL.md</span></div>",
                '<div class="prose prose-invert"><h1>Public name</h1>',
                "<p>Loaded from the real registry preview.</p></div>",
                '</div></div><div class=" lg:col-span-3">',
              ].join(""),
              { status: 200 },
            );
          }
          if (
            url ===
            "https://api.github.com/repos/owner/aliased-repo/git/trees/HEAD?recursive=1"
          ) {
            return Response.json({
              tree: [
                {
                  path: "skills/internal-folder/SKILL.md",
                  type: "blob",
                },
              ],
            });
          }
          return new Response(null, { status: 404 });
        }),
      );

      const listResponse = await harness.app.request(
        "/api/v1/skills-registry?page=0&perPage=24",
      );
      const listBody = (await readJson(listResponse)) as {
        skills: Array<{ id: string }>;
      };
      expect(listBody.skills.map((skill) => skill.id)).toEqual([
        "owner/aliased-repo/public-name",
      ]);

      const detailResponse = await harness.app.request(
        "/api/v1/skills-registry/detail?source=owner%2Faliased-repo&skillId=public-name",
      );
      const detailBody = (await readJson(detailResponse)) as {
        files: Array<{ contents: string }>;
      };
      expect(detailBody.files[0]?.contents).toContain("# Public name");
      expect(detailBody.files[0]?.contents).toContain(
        "Loaded from the real registry preview.",
      );
    });
  });

  it("lists registry entries without resolving every skill source", async () => {
    await withTestHarness(async (harness) => {
      vi.stubEnv("VERCEL_OIDC_TOKEN", "");
      const homepage = [
        String.raw`\"source\":\"owner/available-repo\",\"skillId\":\"available-skill\",\"name\":\"Available skill\",\"installs\":200`,
        String.raw`\"source\":\"owner/stale-repo\",\"skillId\":\"stale-skill\",\"name\":\"Stale skill\",\"installs\":100`,
      ].join("\n");
      const allTime = [
        String.raw`\"source\":\"owner/available-repo\",\"skillId\":\"available-skill\",\"name\":\"Available skill\",\"installs\":900`,
        String.raw`\"source\":\"owner/stale-repo\",\"skillId\":\"stale-skill\",\"name\":\"Stale skill\",\"installs\":800`,
      ].join("\n");
      const fetchMock = vi.fn(async (input: string | URL) => {
        const url = String(input);
        if (url === "https://www.skills.sh/trending") {
          return new Response(homepage, { status: 200 });
        }
        if (url === "https://www.skills.sh/") {
          return new Response(allTime, { status: 200 });
        }
        return new Response(null, { status: 404 });
      });
      vi.stubGlobal("fetch", fetchMock);

      const response = await harness.app.request(
        "/api/v1/skills-registry?page=0&perPage=24",
      );

      expect(response.status).toBe(200);
      const body = (await readJson(response)) as {
        skills: Array<{ id: string }>;
        pagination: { total: number; hasMore: boolean };
        ranking: string;
      };
      expect(body.skills.map((skill) => skill.id)).toEqual([
        "owner/available-repo/available-skill",
        "owner/stale-repo/stale-skill",
      ]);
      expect(body.pagination).toMatchObject({ total: 2, hasMore: false });
      expect(body.ranking).toBe("trending");
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith("https://www.skills.sh/trending", {
        signal: expect.any(AbortSignal),
      });

      const searchResponse = await harness.app.request(
        "/api/v1/skills-registry?q=stale&page=0&perPage=24",
      );
      expect(searchResponse.status).toBe(200);
      const searchBody = (await readJson(searchResponse)) as {
        skills: Array<{ id: string }>;
        ranking: string;
      };
      expect(searchBody.skills.map((skill) => skill.id)).toEqual([
        "owner/stale-repo/stale-skill",
      ]);
      expect(searchBody.ranking).toBe("all-time");
      expect(fetchMock).toHaveBeenLastCalledWith("https://www.skills.sh/", {
        signal: expect.any(AbortSignal),
      });

      const staleDetail = await harness.app.request(
        "/api/v1/skills-registry/detail?source=owner%2Fstale-repo&skillId=stale-skill",
      );
      expect(staleDetail.status).toBe(404);
    });
  });

  it("loads and caches GitHub stars separately from the registry list", async () => {
    await withTestHarness(async (harness) => {
      vi.stubEnv("VERCEL_OIDC_TOKEN", "");
      const homepage = [
        String.raw`\"source\":\"owner/shared-repo\",\"skillId\":\"first-skill\",\"name\":\"First skill\",\"installs\":200`,
        String.raw`\"source\":\"owner/shared-repo\",\"skillId\":\"second-skill\",\"name\":\"Second skill\",\"installs\":100`,
      ].join("\n");
      const fetchMock = vi.fn(async (input: string | URL) => {
        const url = String(input);
        if (url === "https://www.skills.sh/trending") {
          return new Response(homepage, { status: 200 });
        }
        if (url === "https://api.github.com/repos/owner/shared-repo") {
          return Response.json({ stargazers_count: 27_053 });
        }
        return new Response(null, { status: 404 });
      });
      vi.stubGlobal("fetch", fetchMock);

      const listResponse = await harness.app.request(
        "/api/v1/skills-registry?page=0&perPage=24",
      );
      const listBody = (await readJson(listResponse)) as {
        skills: Array<{ stars: number | null }>;
      };

      expect(listResponse.status).toBe(200);
      expect(listBody.skills.map((skill) => skill.stars)).toEqual([null, null]);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const firstStarsResponse = await harness.app.request(
        "/api/v1/skills-registry/repository-stars?source=owner%2Fshared-repo",
      );
      const secondStarsResponse = await harness.app.request(
        "/api/v1/skills-registry/repository-stars?source=github.com%2Fowner%2Fshared-repo",
      );

      expect(firstStarsResponse.status).toBe(200);
      expect(await readJson(firstStarsResponse)).toEqual({ stars: 27_053 });
      expect(secondStarsResponse.status).toBe(200);
      expect(await readJson(secondStarsResponse)).toEqual({ stars: 27_053 });
      expect(
        fetchMock.mock.calls.filter(
          ([input]) =>
            String(input) === "https://api.github.com/repos/owner/shared-repo",
        ),
      ).toHaveLength(1);
    });
  });

  it("caches registry card descriptions independently of the list", async () => {
    await withTestHarness(async (harness) => {
      const registryEntryHtml = [
        registryHtml({
          source: "owner/summary-repo",
          skillId: "summary-skill",
        }),
        "Summary</div><p>Loaded card description.</p>SKILL.md",
      ].join("");
      const fetchMock = vi.fn(async (input: string | URL) => {
        if (
          String(input) ===
          "https://www.skills.sh/owner/summary-repo/summary-skill"
        ) {
          return new Response(registryEntryHtml, { status: 200 });
        }
        return new Response(null, { status: 404 });
      });
      vi.stubGlobal("fetch", fetchMock);

      const firstResponse = await harness.app.request(
        "/api/v1/skills-registry/entry?id=owner%2Fsummary-repo%2Fsummary-skill",
      );
      const secondResponse = await harness.app.request(
        "/api/v1/skills-registry/entry?id=owner%2Fsummary-repo%2Fsummary-skill",
      );

      expect(firstResponse.status).toBe(200);
      expect(await readJson(firstResponse)).toMatchObject({
        summary: "Loaded card description.",
      });
      expect(secondResponse.status).toBe(200);
      expect(await readJson(secondResponse)).toMatchObject({
        summary: "Loaded card description.",
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  it("imports a registry package into server-owned bb user storage", async () => {
    await withTestHarness(async (harness) => {
      const filePath = "/data/skills/find-skills/SKILL.md";
      installServerRegistrySkillMock.mockResolvedValueOnce({ filePath });
      vi.stubGlobal(
        "fetch",
        vi.fn(
          async () =>
            new Response(
              registryHtml({
                source: "github.com/vercel-labs/skills",
                skillId: "find-skills",
              }),
              { status: 200 },
            ),
        ),
      );

      const response = await harness.app.request(
        "/api/v1/skills-registry/install",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            registrySkillId: "github.com/vercel-labs/skills/find-skills",
          }),
        },
      );

      expect(response.status).toBe(200);
      expect(await readJson(response)).toEqual({ ok: true, filePath });
      expect(installServerRegistrySkillMock).toHaveBeenCalledWith({
        dataDir: harness.deps.config.dataDir,
        packageRef: "vercel-labs/skills",
        registrySkillId: "github.com/vercel-labs/skills/find-skills",
        skillId: "find-skills",
      });
    });
  });

  it("runs a registry install as a job that outlives its request", async () => {
    await withTestHarness(async (harness) => {
      const filePath = "/data/skills/find-skills/SKILL.md";
      installServerRegistrySkillMock.mockResolvedValueOnce({ filePath });
      vi.stubGlobal(
        "fetch",
        vi.fn(
          async () =>
            new Response(
              registryHtml({
                source: "github.com/vercel-labs/skills",
                skillId: "find-skills",
              }),
              { status: 200 },
            ),
        ),
      );
      const registrySkillId = "github.com/vercel-labs/skills/find-skills";

      const started = await harness.app.request(
        "/api/v1/skills-registry/install-jobs",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ registrySkillId }),
        },
      );
      expect(started.status).toBe(202);
      const { job } = registrySkillInstallJobResponseSchema.parse(
        await readJson(started),
      );
      await vi.waitFor(async () => {
        const current = await harness.app.request(
          `/api/v1/skills-registry/install-jobs/${job.id}`,
        );
        expect(await readJson(current)).toEqual({
          job: { id: job.id, registrySkillId, state: "completed", filePath },
        });
      });
    });
  });

  it("rejects obsolete provider install fields", async () => {
    await withTestHarness(async (harness) => {
      const response = await harness.app.request(
        "/api/v1/skills-registry/install",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            registrySkillId: "vercel-labs/skills/find-skills",
            providers: ["codex"],
          }),
        },
      );

      expect(response.status).toBe(400);
    });
  });

  it("rejects a parent-directory segment before any upstream request", async () => {
    await withTestHarness(async (harness) => {
      installServerRegistrySkillMock.mockClear();
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);

      const response = await harness.app.request(
        "/api/v1/skills-registry/install",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            registrySkillId: "github.com/../find-skills",
          }),
        },
      );

      expect(response.status).toBe(400);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(installServerRegistrySkillMock).not.toHaveBeenCalled();
    });
  });

  it("rejects a dash exposed by stripping the github.com prefix", async () => {
    await withTestHarness(async (harness) => {
      installServerRegistrySkillMock.mockClear();
      vi.stubGlobal(
        "fetch",
        vi.fn(
          async () =>
            new Response(
              registryHtml({
                source: "github.com/-x",
                skillId: "find-skills",
              }),
              { status: 200 },
            ),
        ),
      );

      const response = await harness.app.request(
        "/api/v1/skills-registry/install",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            registrySkillId: "github.com/-x/find-skills",
          }),
        },
      );

      expect(response.status).toBe(400);
      expect(installServerRegistrySkillMock).not.toHaveBeenCalled();
    });
  });

  it("rejects a parent-directory segment on the detail route", async () => {
    await withTestHarness(async (harness) => {
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);

      const response = await harness.app.request(
        "/api/v1/skills-registry/detail?source=github.com%2F..&skillId=x",
      );

      expect(response.status).toBe(400);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it("opens a listed skill with one host read, and re-lists only for a skill the last listing did not have", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-skill-open",
      });
      seedPrimaryHost(harness.deps, host.id);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/skill-open",
      });
      const listed = discovered(
        "listed",
        "provider-user",
        "/home/.claude/skills/listed/SKILL.md",
      );
      const added = discovered(
        "added",
        "provider-user",
        "/home/.claude/skills/added/SKILL.md",
      );
      const skillsByProvider = { "claude-code": [listed] };
      const stub = registerSkillRpc(harness, {
        hostId: host.id,
        sessionId: session.id,
        skillsByProvider,
      });
      const hostCommands = () =>
        stub.requests
          .map((request) => request.command.type)
          .filter((type) => type !== "provider.health");

      const list = await harness.app.request(
        `/api/v1/projects/${project.id}/skills?environmentId=`,
      );
      expect(list.status).toBe(200);
      expect(hostCommands()).toEqual(["host.list_skills"]);

      const [content, files] = await Promise.all([
        harness.app.request(
          `/api/v1/projects/${project.id}/skills/content?environmentId=&skillId=${listed.id}&path=SKILL.md`,
        ),
        harness.app.request(
          `/api/v1/projects/${project.id}/skills/files?environmentId=&skillId=${listed.id}`,
        ),
      ]);
      expect(content.status).toBe(200);
      expect(files.status).toBe(200);
      expect(hostCommands().slice(1).sort()).toEqual([
        "host.list_files",
        "host.read_file",
      ]);

      skillsByProvider["claude-code"] = [listed, added];
      const fresh = await harness.app.request(
        `/api/v1/projects/${project.id}/skills/content?environmentId=&skillId=${added.id}&path=SKILL.md`,
      );
      expect(fresh.status).toBe(200);
      expect(hostCommands().slice(3)).toEqual([
        "host.list_skills",
        "host.read_file",
      ]);

      const missing = await harness.app.request(
        `/api/v1/projects/${project.id}/skills/content?environmentId=&skillId=skill_${"f".repeat(64)}&path=SKILL.md`,
      );
      expect(missing.status).toBe(404);
      expect(hostCommands().slice(5)).toEqual(["host.list_skills"]);
    });
  });

  it("maps scope, de-dupes shared bb skills, and sorts the listing", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-skills",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/skills-project",
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/skills-env",
      });
      const bbSkill = discovered(
        "bb-helper",
        "bb-data-dir",
        "/data/skills/bb-helper/SKILL.md",
      );
      const stub = registerSkillRpc(harness, {
        hostId: host.id,
        sessionId: session.id,
        skillsByProvider: {
          "claude-code": [
            bbSkill,
            discovered(
              "cp",
              "provider-project",
              "/cwd/.claude/skills/cp/SKILL.md",
            ),
            discovered(
              "cu",
              "provider-user",
              "/home/.claude/skills/cu/SKILL.md",
            ),
          ],
          codex: [
            bbSkill,
            discovered(
              "cx",
              "provider-user",
              "/home/.codex/skills/cx/SKILL.md",
            ),
          ],
          "acp-grok": [
            {
              ...discovered(
                "impeccable",
                "provider-project",
                "/cwd/.grok/skills/impeccable/SKILL.md",
              ),
              linked: true,
            },
          ],
        },
      });

      const response = await harness.app.request(
        `/api/v1/projects/${project.id}/skills?environmentId=${environment.id}`,
      );

      expect(response.status).toBe(200);
      const body = skillListResponseSchema.parse(await readJson(response));
      expect(body.skills).toEqual([
        {
          id: skillId("/data/skills/bb-helper/SKILL.md"),
          name: "bb-helper",
          description: "bb-helper skill",
          providers: [],
          scope: "bb-user",
          pluginId: null,
          filePath: "/data/skills/bb-helper/SKILL.md",
          manageable: true,
          registrySkillId: null,
        },
        {
          id: skillId("/cwd/.grok/skills/impeccable/SKILL.md"),
          name: "impeccable",
          description: "impeccable skill",
          providers: ["acp-grok"],
          scope: "provider-project",
          pluginId: null,
          filePath: "/cwd/.grok/skills/impeccable/SKILL.md",
          manageable: false,
          registrySkillId: null,
        },
        {
          id: skillId("/cwd/.claude/skills/cp/SKILL.md"),
          name: "cp",
          description: "cp skill",
          providers: ["claude-code"],
          scope: "provider-project",
          pluginId: null,
          filePath: "/cwd/.claude/skills/cp/SKILL.md",
          manageable: true,
          registrySkillId: null,
        },
        {
          id: skillId("/home/.claude/skills/cu/SKILL.md"),
          name: "cu",
          description: "cu skill",
          providers: ["claude-code"],
          scope: "provider-user",
          pluginId: null,
          filePath: "/home/.claude/skills/cu/SKILL.md",
          manageable: true,
          registrySkillId: null,
        },
        {
          id: skillId("/home/.codex/skills/cx/SKILL.md"),
          name: "cx",
          description: "cx skill",
          providers: ["codex"],
          scope: "provider-user",
          pluginId: null,
          filePath: "/home/.codex/skills/cx/SKILL.md",
          manageable: true,
          registrySkillId: null,
        },
      ]);
      const listed = stub.requests
        .map((request) => request.command)
        .filter((command) => command.type === "host.list_skills");
      const surfaced = harness.deps.providerRegistry
        .list()
        .filter(providerHasNativeRootSurface)
        .map((registration) => registration.info.id);
      expect(listed).toHaveLength(1);
      const [command] = listed;
      const scanned = (command?.providers ?? [])
        .map((provider) => provider.providerId)
        .sort();
      expect(scanned).toEqual(["acp-grok", "claude-code", "codex", "pi"]);
      expect(surfaced).toEqual(
        expect.arrayContaining([...scanned, "acp-omp", "acp-opencode"]),
      );
      expect(command).toEqual({
        type: "host.list_skills",
        cwd: "/tmp/skills-env",
        providers: expect.any(Array),
        sharedRoots: { user: [], project: [] },
        resolution: { contributedEnv: [], timeoutMs: expect.any(Number) },
      });
      for (const provider of command?.providers ?? []) {
        expect(provider).toEqual(
          declaredNativeRootScan(harness.deps, provider.providerId),
        );
      }
    });
  });

  it("lists a skill file that several installed providers read once, with every reader, instead of under the first provider", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-shared-provider-skills",
      });
      seedPrimaryHost(harness.deps, host.id);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/shared-provider-skills",
      });
      const readByProvider = (
        provider: string,
        skill: DiscoveredSkill,
      ): DiscoveredSkill => ({
        ...skill,
        id: skillId(`${provider}:${skill.filePath}`),
      });
      const agentsSkill = discovered(
        "bb-cli",
        "provider-user",
        "/home/.agents/skills/bb-cli/SKILL.md",
      );
      const claudePluginSkill = discovered(
        "pstack:poteto",
        "plugin",
        "/home/.claude/plugins/cache/m/pstack/1.0.0/skills/poteto/SKILL.md",
      );
      const grokOnly = discovered(
        "grok-only",
        "provider-user",
        "/home/.grok/skills/grok-only/SKILL.md",
      );
      const claudeCopy = discovered(
        "review",
        "provider-user",
        "/home/.claude/skills/review/SKILL.md",
      );
      const codexCopy = {
        ...discovered(
          "review",
          "provider-user",
          "/home/.codex/skills/review/SKILL.md",
        ),
        contentSha256: claudeCopy.contentSha256,
      };
      const stub = registerSkillRpc(harness, {
        hostId: host.id,
        sessionId: session.id,
        installedProviders: ["acp-opencode"],
        skillsByProvider: {
          "acp-grok": [readByProvider("acp-grok", agentsSkill), grokOnly],
          "acp-opencode": [readByProvider("acp-opencode", claudePluginSkill)],
          "acp-omp": [
            readByProvider("acp-omp", agentsSkill),
            readByProvider("acp-omp", claudePluginSkill),
          ],
          "claude-code": [
            readByProvider("claude-code", claudePluginSkill),
            claudeCopy,
          ],
          codex: [readByProvider("codex", agentsSkill), codexCopy],
          pi: [readByProvider("codex", agentsSkill)],
        },
      });

      const response = await harness.app.request(
        `/api/v1/projects/${project.id}/skills?environmentId=`,
      );

      expect(response.status).toBe(200);
      const raw = await readJson(response);
      expect(raw).toMatchObject({
        skills: [
          { name: "grok-only", provider: "acp-grok" },
          { name: "bb-cli", provider: null },
          { name: "review", provider: null },
          { name: "pstack:poteto", provider: null },
        ],
      });
      const body = skillListResponseSchema.parse(raw);
      expect(
        body.skills.map((skill) => ({
          name: skill.name,
          scope: skill.scope,
          providers: skill.providers,
          pluginId: skill.pluginId,
          manageable: skill.manageable,
        })),
      ).toEqual([
        {
          name: "grok-only",
          scope: "provider-user",
          providers: ["acp-grok"],
          pluginId: null,
          manageable: true,
        },
        {
          name: "bb-cli",
          scope: "provider-user",
          providers: ["acp-grok", "codex", "pi"],
          pluginId: null,
          manageable: true,
        },
        {
          name: "review",
          scope: "provider-user",
          providers: ["claude-code", "codex"],
          pluginId: null,
          manageable: false,
        },
        {
          name: "pstack:poteto",
          scope: "plugin",
          providers: ["acp-opencode", "claude-code"],
          pluginId: "pstack",
          manageable: false,
        },
      ]);

      const pluginEntry = body.skills.find(
        (skill) => skill.name === "pstack:poteto",
      );
      const read = await harness.app.request(
        `/api/v1/projects/${project.id}/skills/content?environmentId=&skillId=${pluginEntry?.id}&path=SKILL.md`,
      );
      expect(read.status).toBe(200);
      expect(stub.requests.map((request) => request.command)).toContainEqual(
        expect.objectContaining({
          type: "host.read_file",
          path: claudePluginSkill.filePath,
        }),
      );

      const sharedFile = body.skills.find((skill) => skill.name === "bb-cli");
      const remove = await harness.app.request(
        `/api/v1/projects/${project.id}/skills`,
        {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            skillId: sharedFile?.id,
            environmentId: null,
          }),
        },
      );
      expect(remove.status).toBe(200);
      expect(stub.requests.map((request) => request.command)).toContainEqual(
        expect.objectContaining({
          type: "host.delete_skill",
          rootPath: "/home/.agents/skills",
          name: "bb-cli",
        }),
      );
    });
  });

  it("lists byte-identical copies under several provider roots once, with every provider that loads a copy", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-identical-skill-copies",
      });
      seedPrimaryHost(harness.deps, host.id);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/identical-skill-copies",
      });
      const copyOf = (
        source: DiscoveredSkill,
        filePath: string,
      ): DiscoveredSkill => ({
        ...discovered(source.name, source.rootKind, filePath),
        contentSha256: source.contentSha256,
      });
      const claudeCopy = discovered(
        "animations",
        "provider-user",
        "/home/.claude/skills/animations/SKILL.md",
      );
      const codexCopy = copyOf(
        claudeCopy,
        "/home/.codex/skills/animations/SKILL.md",
      );
      const grokCopy = {
        ...copyOf(claudeCopy, "/home/.grok/skills/animations/SKILL.md"),
        realPath: "/home/dotfiles/skills/animations/SKILL.md",
        linked: true,
      };
      const agentsCopy = copyOf(
        claudeCopy,
        "/home/.agents/skills/animations/SKILL.md",
      );
      const piVariant = discovered(
        "animations",
        "provider-user",
        "/home/.pi/agent/skills/animations/SKILL.md",
      );
      const bbNotes = discovered(
        "notes",
        "bb-data-dir",
        "/data/skills/notes/SKILL.md",
      );
      const claudeNotes = {
        ...copyOf(bbNotes, "/home/.claude/skills/notes/SKILL.md"),
        rootKind: "provider-user" as const,
      };
      const codexNotes = {
        ...copyOf(bbNotes, "/home/.codex/skills/notes/SKILL.md"),
        rootKind: "provider-user" as const,
      };
      const stub = registerSkillRpc(harness, {
        hostId: host.id,
        sessionId: session.id,
        skillsByProvider: {
          "acp-grok": [grokCopy],
          "claude-code": [bbNotes, claudeCopy, claudeNotes],
          codex: [agentsCopy, codexCopy, codexNotes],
          pi: [piVariant],
        },
      });

      const response = await harness.app.request(
        `/api/v1/projects/${project.id}/skills?environmentId=`,
      );

      expect(response.status).toBe(200);
      const raw = await readJson(response);
      for (const listed of (raw as { skills: object[] }).skills) {
        expect(listed).not.toHaveProperty("realPath");
        expect(listed).not.toHaveProperty("separateCopyDirs");
      }
      const body = skillListResponseSchema.parse(raw);
      expect(
        body.skills.map((skill) => ({
          id: skill.id,
          scope: skill.scope,
          providers: skill.providers,
          manageable: skill.manageable,
        })),
      ).toEqual([
        {
          id: bbNotes.id,
          scope: "bb-user",
          providers: [],
          manageable: true,
        },
        {
          id: grokCopy.id,
          scope: "provider-user",
          providers: ["acp-grok", "claude-code", "codex"],
          manageable: false,
        },
        {
          id: piVariant.id,
          scope: "provider-user",
          providers: ["pi"],
          manageable: true,
        },
      ]);
      expect(raw).toMatchObject({
        skills: [
          { name: "notes", provider: null },
          { name: "animations", provider: null },
          { name: "animations", provider: "pi" },
        ],
      });

      const read = await harness.app.request(
        `/api/v1/projects/${project.id}/skills/content?environmentId=&skillId=${codexCopy.id}&path=SKILL.md`,
      );
      expect(read.status).toBe(200);
      expect(stub.requests.map((request) => request.command)).toContainEqual(
        expect.objectContaining({
          type: "host.read_file",
          path: codexCopy.filePath,
        }),
      );
      for (const copy of [codexCopy, grokCopy]) {
        const remove = await harness.app.request(
          `/api/v1/projects/${project.id}/skills`,
          {
            method: "DELETE",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ skillId: copy.id, environmentId: null }),
          },
        );
        expect(remove.status).toBe(403);
        const refusal = (await readJson(remove)) as { message: string };
        for (const realCopy of [agentsCopy, claudeCopy, codexCopy, grokCopy]) {
          expect(refusal.message).toContain(dirname(realCopy.realPath));
        }
        expect(refusal.message).toContain("in its provider's skills folder");
      }
      expect(
        stub.requests.filter(
          (request) => request.command.type === "host.delete_skill",
        ),
      ).toEqual([]);
    });
  });

  it("keeps the target file editable and its linked reader read-only when providers read one file through a link", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-linked-skills-folder",
      });
      seedPrimaryHost(harness.deps, host.id);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/linked-skills-folder",
      });
      const agentsFile = discovered(
        "linked-review",
        "provider-user",
        "/home/.agents/skills/linked-review/SKILL.md",
      );
      const throughLinkedFolder = {
        ...discovered(
          "linked-review",
          "provider-user",
          "/home/.claude/skills/linked-review/SKILL.md",
        ),
        realPath: agentsFile.filePath,
        contentSha256: agentsFile.contentSha256,
        linked: true,
      };
      const stub = registerSkillRpc(harness, {
        hostId: host.id,
        sessionId: session.id,
        skillsByProvider: {
          "claude-code": [throughLinkedFolder],
          codex: [agentsFile],
        },
      });

      const response = await harness.app.request(
        `/api/v1/projects/${project.id}/skills?environmentId=`,
      );

      expect(response.status).toBe(200);
      const body = skillListResponseSchema.parse(await readJson(response));
      expect(
        body.skills.map((skill) => ({
          id: skill.id,
          providers: skill.providers,
          manageable: skill.manageable,
        })),
      ).toEqual([
        {
          id: throughLinkedFolder.id,
          providers: ["claude-code", "codex"],
          manageable: false,
        },
      ]);
      const deleteSkill = (skillId: string) =>
        harness.app.request(`/api/v1/projects/${project.id}/skills`, {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ skillId, environmentId: null }),
        });
      expect((await deleteSkill(throughLinkedFolder.id)).status).toBe(403);
      expect(
        stub.requests.filter(
          (request) => request.command.type === "host.delete_skill",
        ),
      ).toEqual([]);
      expect((await deleteSkill(agentsFile.id)).status).toBe(200);
      expect(stub.requests.map((request) => request.command)).toContainEqual(
        expect.objectContaining({
          type: "host.delete_skill",
          rootPath: "/home/.agents/skills",
          name: "linked-review",
        }),
      );
    });
  });

  it("keeps a skill read-only when one provider loads two identical copies, refuses an edit naming both folders, and allows it once one copy is left", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-one-provider-two-copies",
      });
      seedPrimaryHost(harness.deps, host.id);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/one-provider-two-copies",
      });
      const agentsCopy = discovered(
        "twice",
        "provider-user",
        "/home/.agents/skills/twice/SKILL.md",
      );
      const codexCopy = {
        ...discovered(
          "twice",
          "provider-user",
          "/home/.codex/skills/twice/SKILL.md",
        ),
        contentSha256: agentsCopy.contentSha256,
      };
      const codexSkills = [agentsCopy, codexCopy];
      const stub = registerSkillRpc(harness, {
        hostId: host.id,
        sessionId: session.id,
        skillsByProvider: { codex: codexSkills },
      });

      const response = await harness.app.request(
        `/api/v1/projects/${project.id}/skills?environmentId=`,
      );

      expect(response.status).toBe(200);
      const body = skillListResponseSchema.parse(await readJson(response));
      expect(
        body.skills.map((skill) => ({
          id: skill.id,
          providers: skill.providers,
          manageable: skill.manageable,
        })),
      ).toEqual([
        { id: agentsCopy.id, providers: ["codex"], manageable: false },
      ]);
      for (const skillId of [agentsCopy.id, codexCopy.id]) {
        const edit = await harness.app.request(
          `/api/v1/projects/${project.id}/skills/content`,
          {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              skillId,
              environmentId: null,
              content: "# Diverged copy",
              revision: "0".repeat(64),
            }),
          },
        );
        expect(edit.status).toBe(403);
        const refusal = (await readJson(edit)) as { message: string };
        expect(refusal.message).toContain("/home/.agents/skills/twice");
        expect(refusal.message).toContain("/home/.codex/skills/twice");
      }
      expect(
        stub.requests.filter(
          (request) =>
            request.command.type === "host.write_file" ||
            request.command.type === "host.write_skill",
        ),
      ).toEqual([]);

      codexSkills.splice(codexSkills.indexOf(codexCopy), 1);
      const retry = await harness.app.request(
        `/api/v1/projects/${project.id}/skills/content`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            skillId: agentsCopy.id,
            environmentId: null,
            content: "# Only copy left",
            revision: "0".repeat(64),
          }),
        },
      );
      expect(retry.status).toBe(200);
      expect(stub.requests.map((request) => request.command)).toContainEqual(
        expect.objectContaining({
          type: "host.write_file",
          path: agentsCopy.filePath,
          content: "# Only copy left",
        }),
      );
    });
  });

  it("reports exact registry provenance only for registry-installed user skills", async () => {
    await withTestHarness(async (harness) => {
      const registrySkillDirectory = join(
        harness.deps.config.dataDir,
        "skills",
        "find-skills",
      );
      const builtinCollisionDirectory = join(
        harness.deps.config.builtinSkillsRootPath,
        "find-skills",
      );
      const manualSkillDirectory = join(
        harness.deps.config.dataDir,
        "skills",
        "manual-skill",
      );
      await Promise.all([
        mkdir(registrySkillDirectory, { recursive: true }),
        mkdir(builtinCollisionDirectory, { recursive: true }),
        mkdir(manualSkillDirectory, { recursive: true }),
      ]);
      const collidingSkillContent =
        "---\nname: find-skills\ndescription: Find skills.\n---\n";
      await Promise.all([
        writeFile(
          join(registrySkillDirectory, "SKILL.md"),
          collidingSkillContent,
        ),
        writeFile(
          join(builtinCollisionDirectory, "SKILL.md"),
          collidingSkillContent,
        ),
        writeFile(
          join(manualSkillDirectory, "SKILL.md"),
          "---\nname: manual-skill\ndescription: Manual skill.\n---\n",
        ),
        writeRegistrySkillProvenance({
          registrySkillId: "github.com/vercel-labs/skills/find-skills",
          skillDirectoryPath: registrySkillDirectory,
        }),
      ]);

      const { host, session } = seedHostSession(harness.deps, {
        id: "host-registry-provenance",
      });
      seedPrimaryHost(harness.deps, host.id);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/registry-provenance-project",
      });
      registerSkillRpc(harness, {
        hostId: host.id,
        sessionId: session.id,
      });

      const response = await harness.app.request(
        `/api/v1/projects/${project.id}/skills?environmentId=`,
      );

      expect(response.status).toBe(200);
      const listed = skillListResponseSchema.parse(await readJson(response));
      const collidingSkills = listed.skills
        .filter((skill) => skill.name === "find-skills")
        .map(({ filePath, registrySkillId, scope }) => ({
          filePath,
          registrySkillId,
          scope,
        }));
      expect(collidingSkills).toHaveLength(1);
      expect(collidingSkills).toEqual(
        expect.arrayContaining([
          {
            filePath: join(registrySkillDirectory, "SKILL.md"),
            registrySkillId: "github.com/vercel-labs/skills/find-skills",
            scope: "bb-user",
          },
        ]),
      );
      expect(
        listed.skills.find((skill) => skill.name === "manual-skill"),
      ).toMatchObject({ scope: "bb-user", registrySkillId: null });
    });
  });

  it("lists and reads a bb plugin skill from the authoritative runtime catalog", async () => {
    const workDir = await mkdtemp(join(tmpdir(), "bb-plugin-skill-route-"));
    try {
      await withTestHarness(async (harness) => {
        setExperiments(harness.db, {
          ...defaultExperiments,
        });
        const { pluginRootPath, skillFilePath } =
          await writePluginSkillFixture(workDir);
        const installed =
          await harness.pluginService.installPath(pluginRootPath);
        const { host, session } = seedHostSession(harness.deps, {
          id: "host-plugin-skill",
        });
        seedPrimaryHost(harness.deps, host.id);
        const { project } = seedProjectWithSource(harness.deps, {
          hostId: host.id,
          path: "/tmp/plugin-skill-project",
        });
        const stub = registerSkillRpc(harness, {
          hostId: host.id,
          sessionId: session.id,
        });

        const listResponse = await harness.app.request(
          `/api/v1/projects/${project.id}/skills?environmentId=`,
        );
        expect(listResponse.status).toBe(200);
        const listed = skillListResponseSchema.parse(
          await readJson(listResponse),
        );
        const matches = listed.skills.filter(
          (skill) => skill.name === "plugin-notes",
        );
        expect(matches).toHaveLength(1);
        expect(matches[0]).toMatchObject({
          name: "plugin-notes",
          description: "Read notes contributed by the fixture plugin.",
          providers: [],
          scope: "plugin",
          pluginId: installed.id,
          filePath: skillFilePath,
          manageable: false,
        });

        const skill = matches[0];
        if (skill === undefined) throw new Error("Expected plugin skill");
        const requestsBeforeRead = stub.requests.length;
        const query = new URLSearchParams({
          skillId: skill.id,
          environmentId: "",
          path: "reference.md",
        });
        const contentResponse = await harness.app.request(
          `/api/v1/projects/${project.id}/skills/content?${query}`,
        );
        expect(contentResponse.status).toBe(200);
        expect(
          skillContentResponseSchema.parse(await readJson(contentResponse)),
        ).toMatchObject({ content: "# Plugin reference\n" });
        expect(stub.requests.slice(requestsBeforeRead)).toEqual([]);
      });
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });

  it("deletes a bb skill via the confined daemon primitive", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-skill-delete",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/skill-delete-project",
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/skill-delete-env",
      });
      const stub = registerSkillRpc(harness, {
        hostId: host.id,
        sessionId: session.id,
        skillsByProvider: {
          "claude-code": [
            discovered(
              "bb-helper",
              "bb-data-dir",
              "/data/skills/bb-helper/SKILL.md",
            ),
          ],
        },
        deletedPath: "/data/skills/bb-helper",
      });

      const response = await harness.app.request(
        `/api/v1/projects/${project.id}/skills`,
        {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            skillId: skillId("/data/skills/bb-helper/SKILL.md"),
            environmentId: environment.id,
          }),
        },
      );

      expect(response.status).toBe(200);
      expect(await readJson(response)).toEqual({
        deletedPath: "/data/skills/bb-helper",
      });
      const deleteCommand = stub.requests
        .map((request) => request.command)
        .find((command) => command.type === "host.delete_skill");
      expect(deleteCommand).toEqual({
        type: "host.delete_skill",
        scope: "bb-user",
        name: "bb-helper",
        cwd: "/tmp/skill-delete-env",
        rootPath: null,
      });
    });
  });

  it("deletes a user-owned provider skill through its resolved root", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-provider-skill-delete",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/provider-skill-delete-project",
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/provider-skill-delete-env",
      });
      const stub = registerSkillRpc(harness, {
        hostId: host.id,
        sessionId: session.id,
        skillsByProvider: {
          "claude-code": [
            discovered(
              "moss-notes",
              "provider-user",
              "/home/.claude/skills/moss-notes/SKILL.md",
            ),
          ],
          codex: [],
        },
        deletedPath: "/home/.claude/skills/moss-notes",
      });

      const response = await harness.app.request(
        `/api/v1/projects/${project.id}/skills`,
        {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            skillId: skillId("/home/.claude/skills/moss-notes/SKILL.md"),
            environmentId: environment.id,
          }),
        },
      );

      expect(response.status).toBe(200);
      const deleteCommand = stub.requests
        .map((request) => request.command)
        .find((command) => command.type === "host.delete_skill");
      expect(deleteCommand).toEqual({
        type: "host.delete_skill",
        scope: "provider-user",
        name: "moss-notes",
        cwd: "/tmp/provider-skill-delete-env",
        rootPath: "/home/.claude/skills",
      });
    });
  });

  it("keeps a bare-named vendor plugin skill read-only under its plugin, including a plugin root listed as a skill", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-bare-plugin-skill",
      });
      seedPrimaryHost(harness.deps, host.id);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/bare-plugin-skill-project",
      });
      const pluginSkill = (
        name: string,
        pluginId: string,
        filePath: string,
      ): DiscoveredSkill => ({
        ...discovered(name, "plugin", filePath),
        pluginId,
      });
      const declared = pluginSkill(
        "code-review",
        "mattpocock-skills",
        "/home/.vendor/plugins/mattpocock-skills/skills/engineering/code-review/SKILL.md",
      );
      const conventional = pluginSkill(
        "impeccable",
        "impeccable",
        "/home/.vendor/plugins/impeccable/skills/impeccable/SKILL.md",
      );
      const pluginRoot = pluginSkill(
        "dot-root",
        "dot-root",
        "/home/.vendor/plugins/dot-root/SKILL.md",
      );
      const stub = registerSkillRpc(harness, {
        hostId: host.id,
        sessionId: session.id,
        skillsByProvider: {
          "acp-grok": [declared, conventional, pluginRoot],
        },
      });

      const response = await harness.app.request(
        `/api/v1/projects/${project.id}/skills?environmentId=`,
      );

      expect(response.status).toBe(200);
      const body = skillListResponseSchema.parse(await readJson(response));
      expect(
        body.skills.map((skill) => ({
          name: skill.name,
          scope: skill.scope,
          providers: skill.providers,
          pluginId: skill.pluginId,
          manageable: skill.manageable,
        })),
      ).toEqual([
        {
          name: "code-review",
          scope: "plugin",
          providers: ["acp-grok"],
          pluginId: "mattpocock-skills",
          manageable: false,
        },
        {
          name: "dot-root",
          scope: "plugin",
          providers: ["acp-grok"],
          pluginId: "dot-root",
          manageable: false,
        },
        {
          name: "impeccable",
          scope: "plugin",
          providers: ["acp-grok"],
          pluginId: "impeccable",
          manageable: false,
        },
      ]);

      for (const skill of [declared, conventional, pluginRoot]) {
        const remove = await harness.app.request(
          `/api/v1/projects/${project.id}/skills`,
          {
            method: "DELETE",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ skillId: skill.id, environmentId: null }),
          },
        );
        expect(remove.status).toBe(403);
      }
      expect(
        stub.requests.filter(
          (request) => request.command.type === "host.delete_skill",
        ),
      ).toEqual([]);
    });
  });

  it("returns 413 when the daemon rejects an oversized skill file", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-skill-too-large",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/skill-too-large-project",
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/skill-too-large-env",
      });
      registerSkillRpc(harness, {
        hostId: host.id,
        sessionId: session.id,
        skillsByProvider: {
          codex: [
            discovered(
              "documents",
              "provider-user",
              "/home/.codex/skills/documents/SKILL.md",
            ),
          ],
        },
        readFileErrorCode: "file_too_large",
      });
      const query = new URLSearchParams({
        skillId: skillId("/home/.codex/skills/documents/SKILL.md"),
        environmentId: environment.id,
        path: "SKILL.md",
      });

      const response = await harness.app.request(
        `/api/v1/projects/${project.id}/skills/content?${query}`,
      );

      expect(response.status).toBe(413);
      expect(await readJson(response)).toMatchObject({
        code: "file_too_large",
      });
    });
  });

  it("lists bundled skill files and reads the selected file relative to the skill root", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-skill-files",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/skill-files-project",
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/skill-files-env",
      });
      const stub = registerSkillRpc(harness, {
        hostId: host.id,
        sessionId: session.id,
        skillsByProvider: {
          codex: [
            discovered(
              "documents",
              "provider-user",
              "/home/.codex/skills/documents/SKILL.md",
            ),
          ],
        },
        listedFiles: ["references/layout.md", "SKILL.md"],
        fileContents: {
          "/home/.codex/skills/documents/references/layout.md":
            "# Layout reference",
        },
      });
      const query = new URLSearchParams({
        skillId: skillId("/home/.codex/skills/documents/SKILL.md"),
        environmentId: environment.id,
      });

      const filesResponse = await harness.app.request(
        `/api/v1/projects/${project.id}/skills/files?${query}`,
      );
      expect(filesResponse.status).toBe(200);
      expect(
        skillFilesResponseSchema.parse(await readJson(filesResponse)),
      ).toEqual({
        files: ["SKILL.md", "references/layout.md"],
        truncated: false,
      });

      query.set("path", "references/layout.md");
      const contentResponse = await harness.app.request(
        `/api/v1/projects/${project.id}/skills/content?${query}`,
      );
      expect(contentResponse.status).toBe(200);
      expect(
        skillContentResponseSchema.parse(await readJson(contentResponse)),
      ).toEqual({
        content: "# Layout reference",
        revision: "0".repeat(64),
      });
      expect(stub.requests.map((request) => request.command)).toContainEqual({
        type: "host.read_file",
        path: "/home/.codex/skills/documents/references/layout.md",
        rootPath: "/home/.codex/skills/documents",
        followRootSymlink: true,
      });

      for (const [hiddenPath, status] of [
        [".env", 404],
        ["references/../../secrets.md", 400],
        ["/etc/passwd", 400],
      ] as const) {
        query.set("path", hiddenPath);
        const rejected = await harness.app.request(
          `/api/v1/projects/${project.id}/skills/content?${query}`,
        );
        expect(rejected.status).toBe(status);
      }
      expect(
        stub.requests.filter(
          (request) => request.command.type === "host.read_file",
        ),
      ).toHaveLength(1);
      expect(stub.requests.map((request) => request.command)).toContainEqual(
        expect.objectContaining({
          type: "host.list_files",
          followRootSymlink: true,
          path: "/home/.codex/skills/documents",
        }),
      );
    });
  });

  it("uses opaque IDs to read duplicate-name skills from distinct roots", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-duplicate-skills",
      });
      seedPrimaryHost(harness.deps, host.id);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/duplicate-skills-project",
      });
      const claudePath = "/home/.claude/skills/review/SKILL.md";
      const codexPath = "/home/.codex/skills/review/SKILL.md";
      registerSkillRpc(harness, {
        hostId: host.id,
        sessionId: session.id,
        skillsByProvider: {
          "claude-code": [discovered("review", "provider-user", claudePath)],
          codex: [discovered("review", "provider-user", codexPath)],
        },
        fileContentsByRoot: {
          "/home/.claude/skills/review": "# Claude review",
          "/home/.codex/skills/review": "# Codex review",
        },
      });

      const read = async (id: string) => {
        const query = new URLSearchParams({
          skillId: id,
          path: "SKILL.md",
          environmentId: "",
        });
        const response = await harness.app.request(
          `/api/v1/projects/${project.id}/skills/content?${query}`,
        );
        expect(response.status).toBe(200);
        return skillContentResponseSchema.parse(await readJson(response));
      };

      await expect(read(skillId(claudePath))).resolves.toMatchObject({
        content: "# Claude review",
      });
      await expect(read(skillId(codexPath))).resolves.toMatchObject({
        content: "# Codex review",
      });
    });
  });

  it("edits a Claude user skill through its authoritative local path", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-claude-skill-edit",
      });
      seedPrimaryHost(harness.deps, host.id);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/claude-skill-edit-project",
      });
      const stub = registerSkillRpc(harness, {
        hostId: host.id,
        sessionId: session.id,
        skillsByProvider: {
          "claude-code": [
            discovered(
              "moss-notes",
              "provider-user",
              "/home/.claude/skills/moss-notes/SKILL.md",
            ),
          ],
        },
      });

      const response = await harness.app.request(
        `/api/v1/projects/${project.id}/skills/content`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            skillId: skillId("/home/.claude/skills/moss-notes/SKILL.md"),
            environmentId: null,
            content: "# Updated Moss notes",
            revision: "0".repeat(64),
          }),
        },
      );

      expect(response.status).toBe(200);
      expect(await readJson(response)).toEqual({
        filePath: "/home/.claude/skills/moss-notes/SKILL.md",
        revision: "1".repeat(64),
      });
      expect(stub.requests.map((request) => request.command)).toContainEqual({
        type: "host.write_file",
        path: "/home/.claude/skills/moss-notes/SKILL.md",
        rootPath: "/home/.claude/skills/moss-notes",
        content: "# Updated Moss notes",
        contentEncoding: "utf8",
        createParents: false,
        expectedSha256: "0".repeat(64),
      });
    });
  });

  it("returns 409 for stale bb and provider skill revisions", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-stale-skill-edit",
      });
      seedPrimaryHost(harness.deps, host.id);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/stale-skill-edit-project",
      });
      const bbPath = "/data/skills/review/SKILL.md";
      const providerPath = "/home/.claude/skills/review/SKILL.md";
      const stub = registerSkillRpc(harness, {
        hostId: host.id,
        sessionId: session.id,
        skillsByProvider: {
          "claude-code": [
            discovered("review", "bb-data-dir", bbPath),
            discovered("review", "provider-user", providerPath),
          ],
        },
        writeConflicts: true,
      });

      for (const id of [skillId(bbPath), skillId(providerPath)]) {
        const response = await harness.app.request(
          `/api/v1/projects/${project.id}/skills/content`,
          {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              skillId: id,
              environmentId: null,
              content: "# Stale",
              revision: "0".repeat(64),
            }),
          },
        );
        expect(response.status).toBe(409);
      }

      expect(stub.requests.map((request) => request.command)).toContainEqual({
        type: "host.write_skill",
        scope: "bb-user",
        name: "review",
        cwd: "/tmp/stale-skill-edit-project",
        content: "# Stale",
        expectedSha256: "0".repeat(64),
      });
      expect(stub.requests.map((request) => request.command)).toContainEqual({
        type: "host.write_file",
        path: providerPath,
        rootPath: "/home/.claude/skills/review",
        content: "# Stale",
        contentEncoding: "utf8",
        createParents: false,
        expectedSha256: "0".repeat(64),
      });
    });
  });

  it("saves a server-owned bb user skill on the server's disk with a revision check", async () => {
    await withTestHarness(async (harness) => {
      const skillFilePath = join(
        harness.deps.config.dataDir,
        "skills",
        "notes",
        "SKILL.md",
      );
      await mkdir(join(skillFilePath, ".."), { recursive: true });
      await writeFile(
        skillFilePath,
        "---\nname: notes\ndescription: Notes.\n---\n",
      );
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-server-owned-skill-edit",
      });
      seedPrimaryHost(harness.deps, host.id);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/server-owned-skill-edit-project",
      });
      const stub = registerSkillRpc(harness, {
        hostId: host.id,
        sessionId: session.id,
      });
      const listed = skillListResponseSchema.parse(
        await readJson(
          await harness.app.request(
            `/api/v1/projects/${project.id}/skills?environmentId=`,
          ),
        ),
      );
      const skill = listed.skills.find((entry) => entry.name === "notes");
      if (skill === undefined) throw new Error("Expected server-owned skill");
      const read = skillContentResponseSchema.parse(
        await readJson(
          await harness.app.request(
            `/api/v1/projects/${project.id}/skills/content?${new URLSearchParams(
              { skillId: skill.id, environmentId: "", path: "SKILL.md" },
            )}`,
          ),
        ),
      );
      const savedContent = "---\nname: notes\ndescription: Saved.\n---\n";
      const save = (revision: string) =>
        harness.app.request(`/api/v1/projects/${project.id}/skills/content`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            skillId: skill.id,
            environmentId: null,
            content: savedContent,
            revision,
          }),
        });

      expect((await save(read.revision)).status).toBe(200);
      await expect(readFile(skillFilePath, "utf8")).resolves.toBe(savedContent);
      expect((await save(read.revision)).status).toBe(409);
      await expect(readFile(skillFilePath, "utf8")).resolves.toBe(savedContent);
      expect(
        stub.requests.some((request) =>
          ["host.write_file", "host.write_skill"].includes(
            request.command.type,
          ),
        ),
      ).toBe(false);
    });
  });

  it("rejects a bb-project delete when no workspace resolves", async () => {
    await withTestHarness(async (harness) => {
      const { host: hostA, session } = seedHostSession(harness.deps, {
        id: "host-primary",
      });
      const hostB = seedHost(harness.deps, { id: "host-source" });
      seedPrimaryHost(harness.deps, hostA.id);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: hostB.id,
        path: "/tmp/other-host-project",
      });
      registerSkillRpc(harness, {
        hostId: hostA.id,
        sessionId: session.id,
        skillsByProvider: {
          "claude-code": [
            discovered(
              "bb-helper",
              "bb-project",
              "/missing/.bb/skills/bb-helper/SKILL.md",
            ),
          ],
        },
      });

      const response = await harness.app.request(
        `/api/v1/projects/${project.id}/skills`,
        {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            skillId: skillId("/missing/.bb/skills/bb-helper/SKILL.md"),
            environmentId: null,
          }),
        },
      );

      expect(response.status).toBe(409);
    });
  });
});
