import { replaceMachineEnvironment } from "../../src/services/machines/environment-settings.js";
import * as gitCredentials from "../../src/services/machines/git-credentials.js";
import { updateHost } from "@bb/db";
import {
  countProjectSources,
  getAppSettings,
  getProject,
  setAppSettings,
  setExperiments,
} from "@bb/db";
import { defaultExperiments } from "@bb/domain";
import { describe, expect, it, vi } from "vitest";
import {
  listQueuedCommands,
  reportQueuedCommandError,
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import { readJson } from "../helpers/json.js";
import {
  seedHostSession,
  seedPrimaryHost,
  seedProjectWithSource,
} from "../helpers/seed.js";
import { withTestHarness, startTestServer } from "../helpers/test-app.js";
import { installServiceReader } from "../helpers/service-reader.js";
import { Projects, ProjectSources } from "@get-bb/plugin/projects";

function cloneSourceRequest(args: {
  hostId: string;
  projectId: string;
  remoteUrl?: string;
  targetPath?: string;
}) {
  return new Request(
    `http://localhost/api/v1/projects/${args.projectId}/sources`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "clone",
        hostId: args.hostId,
        ...(args.remoteUrl !== undefined ? { remoteUrl: args.remoteUrl } : {}),
        ...(args.targetPath !== undefined
          ? { targetPath: args.targetPath }
          : {}),
      }),
    },
  );
}

describe("project clone sources", () => {
  it("contributes machine credentials to setup clones without persisting them", async () => {
    const resolve = vi
      .spyOn(gitCredentials, "resolveGitCredentials")
      .mockResolvedValue([
        {
          name: "GH_TOKEN",
          value: "clone-secret",
          source: { core: "machine-git" },
          reason: "Server gh login",
          recordValue: false,
        },
      ]);
    try {
      await withTestHarness(async (harness) => {
        setAppSettings(harness.db, {
          ...getAppSettings(harness.db),
          machineGitCredentialsEnabled: true,
        });
        const first = seedHostSession(harness.deps, { id: "host-source" });
        const machine = seedHostSession(harness.deps, { id: "host-machine" });
        seedPrimaryHost(harness.deps, first.host.id);
        updateHost(harness.db, harness.hub, machine.host.id, {
          machineProviderId: "manual",
        });
        const { project } = seedProjectWithSource(harness.deps, {
          hostId: first.host.id,
        });
        await replaceMachineEnvironment(harness.db, harness.config.dataDir, {
          variables: [
            { name: "CUSTOM_SETUP", value: "setup-value", note: null },
          ],
        });
        const response = harness.app.fetch(
          cloneSourceRequest({
            projectId: project.id,
            hostId: machine.host.id,
            remoteUrl: "git@github.com:octocat/private.git",
          }),
        );
        const queued = await waitForQueuedCommand(
          harness,
          ({ command }) => command.type === "project.clone",
        );
        expect(queued.command).toMatchObject({
          contributedEnv: [
            ...(await resolve()),
            expect.objectContaining({
              name: "CUSTOM_SETUP",
              value: "setup-value",
            }),
          ],
        });
        await reportQueuedCommandSuccess(harness, queued, {
          path: "/private",
          gitRemoteUrl: "git@github.com:octocat/private.git",
        });
        expect((await response).status).toBe(201);
        expect(
          JSON.stringify(getProject(harness.db, project.id)),
        ).not.toContain("clone-secret");
      });
    } finally {
      resolve.mockRestore();
    }
  });

  it("sends one source command for an explicit host, without expanding a project reader", async () => {
    const server = await startTestServer();
    try {
      const { host } = seedHostSession(server.deps, { id: "project-primary" });
      const other = seedHostSession(server.deps, { id: "project-checkout" })
        .host.id;
      seedPrimaryHost(server.deps, host.id);
      const {
        project: { id },
      } = seedProjectWithSource(server.deps, { hostId: host.id });
      server.pluginService.bindSdk({ baseUrl: server.baseUrl });
      const { client: reader, refused } = await installServiceReader(
        server,
        "project-reader",
        Projects,
        (client) => client.get(id),
      );
      expect(refused).toContain("active plugin");
      expect(Object.keys(reader).sort()).toEqual(["get", "list"]);
      await expect(
        Reflect.apply(reader.list, null, [{ include: "threads" }]),
      ).rejects.toThrow();
      const { client: sources, refused: draft } = await installServiceReader(
        server,
        "checkout-editor",
        ProjectSources,
        (client) => client.add(other, id, { type: "clone" }),
      );
      expect(draft).toContain("active plugin");
      expect(sources).not.toHaveProperty("delete");
      const request = {
        type: "clone" as const,
        remoteUrl: "ssh://git.example.test/team/docs.git",
      };
      for (const extra of [
        { projectId: id },
        { hostId: host.id },
        { targetPath: "relative/path" },
      ]) {
        await expect(
          sources.add(other, id, { ...request, ...extra }),
        ).rejects.toThrow();
      }
      const pending = () => listQueuedCommands(server, "project.clone");
      expect(pending()).toEqual([]);
      const next = () =>
        waitForQueuedCommand(
          server,
          ({ command }) => command.type === "project.clone",
          5000,
        );
      const rejected = expect(
        sources.add(other, id, request),
      ).rejects.toMatchObject({ status: 502, code: "target_not_empty" });
      const attempt = await next();
      expect(pending()).toHaveLength(1);
      expect(attempt.command).toMatchObject({ remoteUrl: request.remoteUrl });
      await reportQueuedCommandError(server, attempt, {
        errorCode: "target_not_empty",
        errorMessage: "Not empty",
      });
      await rejected;
      expect(pending()).toEqual([]);
      expect((await reader.get(id)).sources).toHaveLength(1);
      const accepted = sources.add(other, id, request);
      const second = await next();
      expect(pending()).toHaveLength(1);
      await reportQueuedCommandSuccess(server, second, {
        path: "/project/docs",
        gitRemoteUrl: request.remoteUrl,
      });
      const checkout = await accepted;
      expect(checkout).toMatchObject({
        projectId: id,
        hostId: other,
        path: "/project/docs",
      });
      expect((await reader.get(id)).sources).toContainEqual(checkout);
      expect(pending()).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
      await server.close();
    }
  });

  it("rejects an already-sourced host before dispatching clone", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-clone-conflict",
      });
      seedPrimaryHost(harness.deps, host.id);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });

      const response = await harness.app.fetch(
        cloneSourceRequest({
          projectId: project.id,
          hostId: host.id,
          remoteUrl: "ssh://git.example.test/team/repo.git",
        }),
      );

      expect(response.status).toBe(409);
      await expect(readJson(response)).resolves.toMatchObject({
        code: "project_source_host_conflict",
      });
      expect(listQueuedCommands(harness, "project.clone")).toEqual([]);
    });
  });

  it("creates resolved sources, anchors origin, and defaults later clones to it", async () => {
    await withTestHarness(async (harness) => {
      const first = seedHostSession(harness.deps, { id: "host-clone-first" });
      const second = seedHostSession(harness.deps, { id: "host-clone-second" });
      seedPrimaryHost(harness.deps, first.host.id);
      setExperiments(harness.db, {
        ...defaultExperiments,
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: first.host.id,
        name: "Clone Me",
      });

      const firstResponsePromise = harness.app.fetch(
        cloneSourceRequest({
          projectId: project.id,
          hostId: second.host.id,
          remoteUrl: "ssh://git.example.test/team/repo.git",
        }),
      );
      const firstCommand = await waitForQueuedCommand(
        harness,
        ({ command }) => command.type === "project.clone",
      );
      expect(firstCommand.command).toEqual({
        type: "project.clone",
        operationId: expect.any(String),
        contributedEnv: [],
        projectSlug: "Clone Me",
        remoteUrl: "ssh://git.example.test/team/repo.git",
      });
      await reportQueuedCommandSuccess(harness, firstCommand, {
        path: "/remote/checkouts/clone-me",
        gitRemoteUrl: "ssh://git.example.test/team/repo.git",
      });
      const firstResponse = await firstResponsePromise;
      expect(firstResponse.status).toBe(201);
      await expect(readJson(firstResponse)).resolves.toMatchObject({
        type: "local_path",
        hostId: second.host.id,
        path: "/remote/checkouts/clone-me",
      });
      expect(getProject(harness.db, project.id)?.gitRemoteUrl).toBe(
        "ssh://git.example.test/team/repo.git",
      );

      const third = seedHostSession(harness.deps, { id: "host-clone-third" });
      const secondResponsePromise = harness.app.fetch(
        cloneSourceRequest({ projectId: project.id, hostId: third.host.id }),
      );
      const secondCommand = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "project.clone" &&
          command.remoteUrl.includes("repo.git"),
      );
      expect(secondCommand.command).toMatchObject({
        remoteUrl: "ssh://git.example.test/team/repo.git",
      });
      await reportQueuedCommandSuccess(harness, secondCommand, {
        path: "/third/checkouts/clone-me",
        gitRemoteUrl: "ssh://git.example.test/team/repo.git",
      });
      expect((await secondResponsePromise).status).toBe(201);
    });
  });

  it("propagates structured clone failures and creates no source row", async () => {
    await withTestHarness(async (harness) => {
      const primary = seedHostSession(harness.deps, {
        id: "host-clone-primary",
      });
      const target = seedHostSession(harness.deps, { id: "host-clone-target" });
      seedPrimaryHost(harness.deps, primary.host.id);
      setExperiments(harness.db, {
        ...defaultExperiments,
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: primary.host.id,
      });
      const before = countProjectSources(harness.db, { projectId: project.id });

      const missingRemoteResponse = await harness.app.fetch(
        cloneSourceRequest({
          projectId: project.id,
          hostId: target.host.id,
        }),
      );
      expect(missingRemoteResponse.status).toBe(400);
      await expect(readJson(missingRemoteResponse)).resolves.toMatchObject({
        code: "missing_git_remote",
      });

      const responsePromise = harness.app.fetch(
        cloneSourceRequest({
          projectId: project.id,
          hostId: target.host.id,
          remoteUrl: "ssh://git.example.test/team/repo.git",
        }),
      );
      const command = await waitForQueuedCommand(
        harness,
        ({ command }) => command.type === "project.clone",
      );
      await reportQueuedCommandError(harness, command, {
        errorCode: "target_not_empty",
        errorMessage: "Clone target is not empty: /target",
      });
      const response = await responsePromise;
      expect(response.status).toBe(502);
      await expect(readJson(response)).resolves.toMatchObject({
        code: "target_not_empty",
        message: "Clone target is not empty: /target",
      });
      expect(countProjectSources(harness.db, { projectId: project.id })).toBe(
        before,
      );
    });
  });
});
