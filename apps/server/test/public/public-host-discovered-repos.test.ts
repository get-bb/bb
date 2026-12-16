import { describe, expect, it, vi } from "vitest";
import {
  listQueuedCommands,
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import { readJson } from "../helpers/json.js";
import {
  seedHostSession,
  seedPrimaryHost,
  seedProjectWithSource,
} from "../helpers/seed.js";
import { HostWorkspace, HostLabels, HostPicker } from "@get-bb/plugin/hosts";
import { installServiceReader } from "../helpers/service-reader.js";
import {
  type HostRpcHandlerResult,
  registerHostRpcResponder,
} from "../helpers/host-rpc.js";
import { startTestServer, withTestHarness } from "../helpers/test-app.js";

it("keeps host workspace reads, native choice and machine labels independent", async () => {
  const server = await startTestServer();
  try {
    const { host, session } = seedHostSession(server.deps, {
      id: "host-folders",
    });
    const hostId = host.id;
    seedPrimaryHost(server.deps, hostId);
    const { host: other } = seedHostSession(server.deps, { id: "host-remote" });
    const { project } = seedProjectWithSource(server.deps, {
      hostId,
      path: "/projects/known",
      name: "Known",
    });
    server.pluginService.bindSdk({ baseUrl: server.baseUrl });
    const { client: files, refused } = await installServiceReader(
      server,
      "workspace-reader",
      HostWorkspace,
      (c) => c.directory(hostId),
    );
    const { client: picker } = await installServiceReader(
      server,
      "pick",
      HostPicker,
      (c) => c.pickFolder(hostId, { clientHostId: hostId }),
    );
    const { client: labels } = await installServiceReader(
      server,
      "labels",
      HostLabels,
      (c) => c.update(hostId, { name: "Draft" }),
    );
    expect(refused).toContain("active plugin");
    expect(files).not.toHaveProperty("pickFolder");
    expect(picker).not.toHaveProperty("update");
    expect(labels).not.toHaveProperty("delete");
    const sdk = server.pluginService.getApi("workspace-reader")!.sdk.hosts;
    let chosen: string | null = null;
    const responder = registerHostRpcResponder(server, {
      hostId,
      sessionId: session.id,
      handle({ command }): HostRpcHandlerResult {
        switch (command.type) {
          case "host.browse_directory":
            return {
              ok: true,
              result: {
                directory: command.path ?? "/projects",
                parent: "/",
                entries: [
                  {
                    kind: "directory" as const,
                    name: "known",
                    path: "/projects/known",
                  },
                ],
                roots: ["/"],
              },
            };
          case "host.paths_exist":
            return {
              ok: true,
              result: {
                existence: Object.fromEntries(
                  command.paths.map((path) => [
                    path,
                    path === "/projects/known",
                  ]),
                ),
              },
            };
          case "project.clone_default_path":
            return {
              ok: true,
              result: { path: "/projects/" + command.projectSlug },
            };
          case "host.discover_repos":
            return {
              ok: true,
              result: {
                repos: [
                  {
                    name: "known",
                    path: "/projects/known",
                    originUrl: null,
                    lastActivityAt: "2026-10-06T10:00:00.000Z",
                  },
                ],
                truncated: false,
                unreadableCount: 1,
              },
            };
          case "host.pick_folder":
            return { ok: true, result: { path: chosen } };
          default:
            throw Error("Unexpected machine operation: " + command.type);
        }
      },
    });
    await expect(
      picker.pickFolder(hostId, { clientHostId: other.id }),
    ).rejects.toMatchObject({ status: 409, code: "native_picker_unavailable" });
    await expect(
      Reflect.apply(files.directory, null, [hostId, { hostId: other.id }]),
    ).rejects.toThrow();
    await expect(
      files.pathsExist(
        hostId,
        Array.from({ length: 201 }, (_, index) => "/projects/" + index),
      ),
    ).rejects.toThrow();
    await expect(files.pathsExist(hostId, [])).rejects.toThrow();
    await expect(
      files.discoverRepos(hostId, AbortSignal.abort()),
    ).rejects.toThrow();
    expect(responder.requests).toHaveLength(0);
    expect(await files.directory(hostId)).toEqual(
      await sdk.directory({ hostId }),
    );
    const checks = ["/projects/known", "/projects/missing", "/projects/known"];
    expect(await files.pathsExist(hostId, checks)).toEqual({
      existence: { "/projects/known": true, "/projects/missing": false },
    });
    expect(responder.requests.at(-1)?.command).toMatchObject({
      type: "host.paths_exist",
      paths: checks.slice(0, 2),
    });
    expect(await files.cloneDefaultPath(hostId, project.id)).toEqual({
      path: "/projects/" + project.name,
    });
    expect(await files.discoverRepos(hostId)).toMatchObject({
      repos: [{ projectId: project.id }],
      unreadableCount: 1,
    });
    expect(await picker.pickFolder(hostId, { clientHostId: hostId })).toEqual({
      path: null,
    });
    expect(
      responder.requests.filter((r) => r.command.type === "host.pick_folder"),
    ).toHaveLength(1);
    await expect(
      Reflect.apply(labels.update, null, [
        hostId,
        { name: "forged", maxPermissionMode: "auto" },
      ]),
    ).rejects.toThrow();
    expect((await sdk.get({ hostId })).name).not.toBe("forged");
    chosen = "/projects/known";
    const selected = await picker.pickFolder(hostId, { clientHostId: hostId });
    expect(selected).toEqual({ path: chosen });
    expect((await files.directory(hostId, { path: chosen })).directory).toEqual(
      chosen,
    );
    expect(
      responder.requests.filter((r) => r.command.type === "host.pick_folder"),
    ).toHaveLength(2);
    const result = await labels.update(hostId, {
      name: "  Review  ",
      kindOverride: "desktop",
      notifyWhenOffline: true,
    });
    expect(result).toMatchObject({
      name: "Review",
      kindOverride: "desktop",
      notifyWhenOffline: true,
    });
    expect(await sdk.get({ hostId })).toMatchObject(result);
    expect((await sdk.get({ hostId: other.id })).name).not.toBe("Review");
    await server.pluginService.setEnabled("pick", false);
    expect(() => picker.pickFolder(hostId, { clientHostId: hostId })).toThrow();
    expect((await files.directory(hostId)).directory).toBe("/projects");
    responder.unregister();
    await server.pluginService.setEnabled("labels", false);
    expect(() => labels.update(hostId, { name: "retired" })).toThrow();
  } finally {
    vi.unstubAllGlobals();
    await server.close();
  }
});

describe("GET /hosts/:id/discovered-repos", () => {
  it("asks the machine for recent repos and marks the ones that are already projects", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-repo-discovery",
      });
      seedPrimaryHost(harness.deps, host.id);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        name: "Known",
        path: "/home/user/code/known",
      });
      const { host: otherHost } = seedHostSession(harness.deps, {
        id: "host-repo-discovery-other",
      });
      seedProjectWithSource(harness.deps, {
        hostId: otherHost.id,
        name: "Elsewhere",
        path: "/home/user/code/fresh",
      });

      const responsePromise = harness.app.request(
        `/api/v1/hosts/${host.id}/discovered-repos`,
      );
      const command = await waitForQueuedCommand(
        harness,
        ({ command }) => command.type === "host.discover_repos",
      );
      expect(command.command).toEqual({
        type: "host.discover_repos",
        maxDepth: 5,
        sinceDays: 30,
        limit: 10,
      });
      await reportQueuedCommandSuccess(harness, command, {
        repos: [
          {
            path: "/home/user/code/known",
            name: "known",
            lastActivityAt: "2026-10-06T10:00:00.000Z",
            originUrl: "git@github.com:example/known.git",
          },
          {
            path: "/home/user/code/fresh",
            name: "fresh",
            lastActivityAt: "2026-10-05T10:00:00.000Z",
            originUrl: null,
          },
        ],
        truncated: true,
        unreadableCount: 2,
      });

      const response = await responsePromise;
      expect(response.status).toBe(200);
      await expect(readJson(response)).resolves.toEqual({
        repos: [
          {
            path: "/home/user/code/known",
            name: "known",
            lastActivityAt: "2026-10-06T10:00:00.000Z",
            originUrl: "git@github.com:example/known.git",
            projectId: project.id,
          },
          {
            path: "/home/user/code/fresh",
            name: "fresh",
            lastActivityAt: "2026-10-05T10:00:00.000Z",
            originUrl: null,
            projectId: null,
          },
        ],
        truncated: true,
        unreadableCount: 2,
      });
    });
  });

  it("keeps waiting while the machine is waiting on a folder access prompt", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-repo-discovery-prompt",
      });
      seedPrimaryHost(harness.deps, host.id);

      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const responsePromise = harness.app.request(
          `/api/v1/hosts/${host.id}/discovered-repos`,
        );
        const command = await waitForQueuedCommand(
          harness,
          ({ command }) => command.type === "host.discover_repos",
        );
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        expect(listQueuedCommands(harness, "host.discover_repos")).toHaveLength(
          1,
        );
        await reportQueuedCommandSuccess(harness, command, {
          repos: [],
          truncated: false,
          unreadableCount: 2,
        });

        const response = await responsePromise;
        expect(response.status).toBe(200);
        await expect(readJson(response)).resolves.toEqual({
          repos: [],
          truncated: false,
          unreadableCount: 2,
        });
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("refuses when the machine is not connected", async () => {
    await withTestHarness(async (harness) => {
      const response = await harness.app.request(
        "/api/v1/hosts/host-missing/discovered-repos",
      );

      expect(response.status).toBeGreaterThanOrEqual(400);
    });
  });
});
