import { describe, expect, it, vi } from "vitest";
import { createProjectSourceFolder, setEnvironmentColumns } from "@bb/db";
import { registerHostRpcResponder } from "../helpers/host-rpc.js";
import { readJson } from "../helpers/json.js";
import {
  seedEnvironment,
  seedHostSession,
  seedPrimaryHost,
  seedProjectWithSource,
} from "../helpers/seed.js";
import {
  EnvironmentWorkspace,
  EnvironmentEdits,
} from "@get-bb/plugin/environments";
import { installServiceReader } from "../helpers/service-reader.js";
import { startTestServer, withTestHarness } from "../helpers/test-app.js";

const GIT_ROOTS: Record<string, string> = {
  "/mono/packages/app": "/mono",
  "/work/api": "/work/api",
  "/work/also-mono": "/mono",
};
const FOUND: Record<string, { path: string; gitRoot: string }[]> = {
  "/data/stack": [
    { path: "/data/stack/infra", gitRoot: "/data/stack/infra" },
    { path: "/data/stack/api", gitRoot: "/data/stack/api" },
    { path: "/data/stack/api-link", gitRoot: "/work/api" },
  ],
};

it("reads only the resolved environment folders and changes metadata without acquiring commit authority", async () => {
  const server = await startTestServer();
  try {
    const { host, session } = seedHostSession(server.deps, {
      id: "host-workspace-search",
    });
    seedPrimaryHost(server.deps, host.id);
    const { project, source } = seedProjectWithSource(server.deps, {
      hostId: host.id,
      path: "/mono/packages/app",
    });
    for (const path of ["/work/api", "/work/also-mono"])
      createProjectSourceFolder(server.db, server.hub, {
        projectId: project.id,
        projectSourceId: source.id,
        path,
      });
    const ids = { projectId: project.id, hostId: host.id };
    const { id } = seedEnvironment(server.deps, {
      ...ids,
      path: "/mono/packages/app",
    });
    setEnvironmentColumns(server.db, id, {
      additionalPaths: [{ path: "/data/stack", replaces: null }],
    });
    const pending = seedEnvironment(server.deps, {
      ...ids,
      status: "provisioning",
      path: null,
    });
    server.pluginService.bindSdk({ baseUrl: server.baseUrl });
    const { client, refused } = await installServiceReader(
      server,
      "repo-reader",
      EnvironmentWorkspace,
      (c) => c.repos(id),
    );
    const { client: edits } = await installServiceReader(
      server,
      "rename",
      EnvironmentEdits,
      (c) => c.update(id, { name: "Pending" }),
    );
    expect(refused).toContain("active plugin");
    expect(client).not.toHaveProperty("update");
    expect(edits).not.toHaveProperty("commit");
    const sdk = server.pluginService.getApi("repo-reader")!.sdk.environments;
    const responder = registerHostRpcResponder(server, {
      hostId: host.id,
      sessionId: session.id,
      handle({ command }) {
        if (command.type === "host.find_git_repos")
          return {
            ok: true,
            result: {
              folders: command.folderPaths.map((path) => ({
                path,
                exists: true,
                gitRoot: GIT_ROOTS[path] ?? null,
                repos: FOUND[path] ?? [],
                truncated: false,
              })),
            },
          };
        if (command.type === "host.list_paths")
          return {
            ok: true,
            result: {
              paths: command.rootPaths.map((rootPath) => ({
                kind: "file" as const,
                path: "api.ts",
                name: "api.ts",
                rootPath,
                score: 10,
                positions: [],
              })),
              truncated: false,
            },
          };
        throw Error("Unexpected machine operation: " + command.type);
      },
    });
    const search = {
      query: "api",
      includeFiles: true,
      includeDirectories: false,
    };
    await expect(client.paths(pending.id, search)).rejects.toMatchObject({
      status: 409,
    });
    await expect(
      Reflect.apply(client.paths, null, [
        id,
        { ...search, rootPath: "/other" },
      ]),
    ).rejects.toThrow();
    await expect(client.repos(id, AbortSignal.abort())).rejects.toThrow();
    expect(responder.requests).toHaveLength(0);
    const all = await client.repos(id);
    expect(all).toEqual(await sdk.experimental_repos({ environmentId: id }));
    expect(all.repos.map((r) => r.rootPath)).toEqual([
      "/mono",
      "/work/api",
      "/data/stack/infra",
      "/data/stack/api",
    ]);
    expect(responder.requests).toHaveLength(1);
    const paths = await client.paths(id, search);
    expect(paths).toEqual(await sdk.paths({ environmentId: id, ...search }));
    expect(paths.paths.map((p) => p.folderPath)).toEqual([
      null,
      "/work/api",
      "/work/also-mono",
      "/data/stack",
    ]);
    expect(
      (await client.paths(id, { ...search, folders: "main" })).paths,
    ).toMatchObject([{ folderPath: null }]);
    const changed = vi.spyOn(server.hub, "notifyEnvironment");
    await expect(Reflect.apply(edits.update, null, [id, {}])).rejects.toThrow();
    await expect(
      Reflect.apply(edits.update, null, [
        id,
        { name: "no", environmentId: pending.id },
      ]),
    ).rejects.toThrow();
    await expect(
      edits.update(id, { mergeBaseBranch: "bad branch" }),
    ).rejects.toThrow();
    expect(changed).not.toHaveBeenCalled();
    const updated = await edits.update(id, {
      name: "  API  ",
      mergeBaseBranch: "release",
    });
    expect(updated).toEqual(await sdk.get({ environmentId: id }));
    expect(updated).toMatchObject({ name: "API", mergeBaseBranch: "release" });
    await edits.update(id, { name: "API" });
    expect(changed).toHaveBeenCalledTimes(1);
    expect(
      await edits.update(id, { name: null, mergeBaseBranch: null }),
    ).toMatchObject({ name: null, mergeBaseBranch: null });
    responder.unregister();
    await server.pluginService.setEnabled("rename", false);
    expect(() => edits.update(id, { name: "retired" })).toThrow();
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await server.close();
  }
});

describe("environment repos", () => {
  it("lists the main repo, each extra folder's repo and repos found inside plain folders, once each by resolved root", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-environment-repos",
      });
      seedPrimaryHost(harness.deps, host.id);
      const responder = registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle: ({ command }) => {
          if (command.type !== "host.find_git_repos") {
            throw new Error(`Unexpected RPC ${command.type}`);
          }
          return {
            ok: true,
            result: {
              folders: command.folderPaths.map((folderPath) => ({
                path: folderPath,
                exists: folderPath !== "/work/gone",
                gitRoot: GIT_ROOTS[folderPath] ?? null,
                repos: FOUND[folderPath] ?? [],
                truncated: false,
              })),
            },
          };
        },
      });
      const { project, source } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/mono/packages/app",
      });
      for (const folderPath of ["/work/api", "/work/gone", "/work/also-mono"]) {
        createProjectSourceFolder(harness.db, harness.hub, {
          projectId: project.id,
          projectSourceId: source.id,
          path: folderPath,
        });
      }
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/mono/packages/app",
      });
      setEnvironmentColumns(harness.db, environment.id, {
        additionalPaths: [{ path: "/data/stack", replaces: null }],
      });
      const url = `/api/v1/environments/${environment.id}/repos`;

      const response = await harness.app.request(url);

      expect(response.status).toBe(200);
      expect(await readJson(response)).toEqual({
        repos: [
          {
            rootPath: "/mono",
            path: "/mono/packages/app",
            label: "",
            source: "main",
          },
          {
            rootPath: "/work/api",
            path: "/work/api",
            label: "../../../work/api",
            source: "folder",
          },
          {
            rootPath: "/data/stack/infra",
            path: "/data/stack/infra",
            label: "../../../data/stack/infra",
            source: "discovered",
          },
          {
            rootPath: "/data/stack/api",
            path: "/data/stack/api",
            label: "../../../data/stack/api",
            source: "discovered",
          },
        ],
        truncated: false,
      });

      await harness.app.request(url);
      expect(responder.requests).toHaveLength(1);
    });
  });
});
