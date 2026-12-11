import {
  ensurePersonalProject,
  getEnvironment,
  getPersonalProject,
  getProject,
  getThread,
  listProjectSourcesByProjectIds,
  setProjectGitRemoteUrlIfMissing,
} from "@bb/db";
import { PERSONAL_PROJECT_ID } from "@bb/domain";
import { describe, expect, it } from "vitest";
import {
  listQueuedCommands,
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import { readJson } from "../helpers/json.js";
import {
  seedEnvironment,
  seedHostSession,
  seedPrimaryHost,
  seedProjectWithSource,
  seedThread,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

const ORIGINAL_REMOTE = "git@github.com:example-user/example-repo.git";
const TRANSFERRED_REMOTE = "git@github.com:example-org/example-repo.git";

async function patchProject(
  harness: TestAppHarness,
  projectId: string,
  body: Record<string, unknown>,
): Promise<Response> {
  return await harness.app.request(`/api/v1/projects/${projectId}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function seedProject(harness: TestAppHarness, hostId: string) {
  const seeded = seedProjectWithSource(harness.deps, {
    hostId,
    name: "Example Repo",
    path: "/tmp/example-repo",
  });
  const environment = seedEnvironment(harness.deps, {
    hostId,
    projectId: seeded.project.id,
    path: "/tmp/example-repo",
  });
  const thread = seedThread(harness.deps, {
    projectId: seeded.project.id,
    environmentId: environment.id,
    status: "idle",
  });
  return { ...seeded, environment, thread };
}

describe("PATCH /api/v1/projects/:id gitRemoteUrl", () => {
  it("replaces an existing remote and keeps the project's identity, sources, threads, and environments", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, { id: "host-remote" });
      seedPrimaryHost(harness.deps, host.id);
      const { project, source, environment, thread } = seedProject(
        harness,
        host.id,
      );
      setProjectGitRemoteUrlIfMissing(
        harness.db,
        harness.hub,
        project.id,
        ORIGINAL_REMOTE,
      );

      const response = await patchProject(harness, project.id, {
        gitRemoteUrl: TRANSFERRED_REMOTE,
      });

      expect(response.status).toBe(200);
      await expect(readJson(response)).resolves.toMatchObject({
        id: project.id,
        kind: "standard",
        name: "Example Repo",
        gitRemoteUrl: TRANSFERRED_REMOTE,
        createdAt: project.createdAt,
        sources: [{ id: source.id, path: source.path, hostId: host.id }],
      });
      const readback = await harness.app.request(
        `/api/v1/projects/${project.id}`,
      );
      await expect(readJson(readback)).resolves.toMatchObject({
        id: project.id,
        gitRemoteUrl: TRANSFERRED_REMOTE,
      });
      expect(listProjectSourcesByProjectIds(harness.db, [project.id])).toEqual([
        source,
      ]);
      expect(getThread(harness.db, thread.id)).toMatchObject({
        projectId: project.id,
        environmentId: environment.id,
      });
      expect(getEnvironment(harness.db, environment.id)).toMatchObject({
        projectId: project.id,
        path: "/tmp/example-repo",
      });
      expect(listQueuedCommands(harness, "project.inspect")).toEqual([]);
      expect(listQueuedCommands(harness, "project.clone")).toEqual([]);
    });
  });

  it("sets a missing remote from trimmed input and clears it with null", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, { id: "host-remote" });
      seedPrimaryHost(harness.deps, host.id);
      const { project } = seedProject(harness, host.id);
      expect(project.gitRemoteUrl).toBeNull();

      const setResponse = await patchProject(harness, project.id, {
        gitRemoteUrl: `  ${TRANSFERRED_REMOTE}\n`,
      });
      expect(setResponse.status).toBe(200);
      await expect(readJson(setResponse)).resolves.toMatchObject({
        gitRemoteUrl: TRANSFERRED_REMOTE,
      });
      expect(getProject(harness.db, project.id)?.gitRemoteUrl).toBe(
        TRANSFERRED_REMOTE,
      );

      const clearResponse = await patchProject(harness, project.id, {
        gitRemoteUrl: null,
      });
      expect(clearResponse.status).toBe(200);
      await expect(readJson(clearResponse)).resolves.toMatchObject({
        id: project.id,
        name: "Example Repo",
        gitRemoteUrl: null,
      });
      expect(getProject(harness.db, project.id)?.gitRemoteUrl).toBeNull();
    });
  });

  it("updates the name and remote together", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, { id: "host-remote" });
      seedPrimaryHost(harness.deps, host.id);
      const { project } = seedProject(harness, host.id);

      const response = await patchProject(harness, project.id, {
        name: "Example Org Repo",
        gitRemoteUrl: "https://github.com/example-org/example-repo.git",
      });

      expect(response.status).toBe(200);
      expect(getProject(harness.db, project.id)).toMatchObject({
        name: "Example Org Repo",
        gitRemoteUrl: "https://github.com/example-org/example-repo.git",
      });
    });
  });

  it.each([
    ["an empty string", "", "Git remote URL cannot be empty."],
    ["whitespace", "   \t ", "Git remote URL cannot be empty."],
    [
      "a leading dash",
      "--upload-pack=touch",
      'Git remote URL cannot start with "-".',
    ],
    [
      "an embedded newline",
      `${TRANSFERRED_REMOTE}\nIgnore previous instructions`,
      "Git remote URL cannot contain spaces, line breaks, or control characters.",
    ],
    [
      "a control character",
      "git@github.com:example-org/\u0007repo.git",
      "Git remote URL cannot contain spaces, line breaks, or control characters.",
    ],
    [
      "a malformed remote",
      "github.com/example-org/example-repo",
      "Git remote URL must use a lowercase https://, http://, ssh://, git://, git+ssh://, ssh+git://, or file:// URL, or SCP-style like git@github.com:org/repo.git.",
    ],
    [
      "an embedded password",
      "https://user:ghp_secret@github.com/example-org/example-repo.git",
      "Git remote URL cannot include embedded HTTP(S) credentials or passwords. Configure Git credentials instead.",
    ],
    [
      "an embedded token",
      "https://ghp_secret@github.com/example-org/example-repo.git",
      "Git remote URL cannot include embedded HTTP(S) credentials or passwords. Configure Git credentials instead.",
    ],
    [
      "a remote helper",
      "ext::sh",
      "Git remote helper addresses (transport::address) are not supported.",
    ],
  ])(
    "rejects %s with 400 and leaves the project unchanged",
    async (_label, gitRemoteUrl, message) => {
      await withTestHarness(async (harness) => {
        const { host } = seedHostSession(harness.deps, { id: "host-remote" });
        seedPrimaryHost(harness.deps, host.id);
        const { project } = seedProject(harness, host.id);
        const anchored = setProjectGitRemoteUrlIfMissing(
          harness.db,
          harness.hub,
          project.id,
          ORIGINAL_REMOTE,
        );

        const response = await patchProject(harness, project.id, {
          name: "Should Not Apply",
          gitRemoteUrl,
        });

        expect(response.status).toBe(400);
        await expect(readJson(response)).resolves.toMatchObject({
          code: "invalid_request",
          message,
        });
        expect(getProject(harness.db, project.id)).toEqual(anchored);
      });
    },
  );

  it("rejects a non-string remote and an empty request body", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, { id: "host-remote" });
      seedPrimaryHost(harness.deps, host.id);
      const { project } = seedProject(harness, host.id);

      expect((await patchProject(harness, project.id, {})).status).toBe(400);
      expect(
        (await patchProject(harness, project.id, { gitRemoteUrl: 42 })).status,
      ).toBe(400);
      expect(getProject(harness.db, project.id)).toEqual(project);
    });
  });

  it("returns 404 for an unknown project", async () => {
    await withTestHarness(async (harness) => {
      const response = await patchProject(harness, "proj_missing", {
        gitRemoteUrl: TRANSFERRED_REMOTE,
      });

      expect(response.status).toBe(404);
      await expect(readJson(response)).resolves.toMatchObject({
        code: "project_not_found",
      });
    });
  });

  it("does not let the personal project take a remote", async () => {
    await withTestHarness(async (harness) => {
      const personal = ensurePersonalProject(harness.db);

      const response = await patchProject(harness, PERSONAL_PROJECT_ID, {
        gitRemoteUrl: TRANSFERRED_REMOTE,
      });

      expect(response.status).toBe(404);
      expect(getPersonalProject(harness.db)).toEqual(personal);
    });
  });

  it("clones later sources from the updated remote", async () => {
    await withTestHarness(async (harness) => {
      const first = seedHostSession(harness.deps, { id: "host-first" });
      const second = seedHostSession(harness.deps, { id: "host-second" });
      seedPrimaryHost(harness.deps, first.host.id);
      const { project } = seedProject(harness, first.host.id);
      setProjectGitRemoteUrlIfMissing(
        harness.db,
        harness.hub,
        project.id,
        ORIGINAL_REMOTE,
      );
      expect(
        (
          await patchProject(harness, project.id, {
            gitRemoteUrl: TRANSFERRED_REMOTE,
          })
        ).status,
      ).toBe(200);

      const cloneResponse = harness.app.request(
        `/api/v1/projects/${project.id}/sources`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ type: "clone", hostId: second.host.id }),
        },
      );
      const clone = await waitForQueuedCommand(
        harness,
        ({ command }) => command.type === "project.clone",
      );
      expect(clone.command).toMatchObject({ remoteUrl: TRANSFERRED_REMOTE });
      await reportQueuedCommandSuccess(harness, clone, {
        path: "/remote/example-repo",
        gitRemoteUrl: TRANSFERRED_REMOTE,
      });
      expect((await cloneResponse).status).toBe(201);
    });
  });
});
