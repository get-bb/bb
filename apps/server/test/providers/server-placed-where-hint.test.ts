import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { environments, hosts } from "@bb/db";
import type { PromptInput } from "@bb/domain";
import type { ThreadTimelineResponse } from "@bb/server-contract";
import {
  WHERE_HINT_WAY_OUT,
  whereHintNote,
  type WhereHintFacts,
} from "../../src/services/threads/where-hint.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  seedEnvironment,
  seedHost,
  seedProjectWithSource,
} from "../helpers/seed.js";
import {
  api,
  createServerPlacedThread,
  send,
  storedRows,
  waitForStatus,
  waitForTimeline,
} from "../helpers/server-placed.js";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";

const PLUGIN_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../fixtures/plugins/bb-plugin-echo-server",
);
const PROVIDER_ID = "echo-server-placed";

function requestedInputs(
  harness: TestAppHarness,
  threadId: string,
): PromptInput[][] {
  return storedRows(harness, threadId)
    .filter((row) => row.type === "client/turn/requested")
    .map((row) => row.data.input as PromptInput[]);
}

async function userRows(harness: TestAppHarness, threadId: string) {
  const timeline = await api<ThreadTimelineResponse>(
    harness,
    "GET",
    `/threads/${threadId}/timeline`,
  );
  return timeline.rows.flatMap((row) =>
    row.kind === "conversation" && row.role === "user" ? [row] : [],
  );
}

async function createRejected(
  harness: TestAppHarness,
  body: Record<string, unknown>,
): Promise<{ status: number; text: string }> {
  const response = await harness.app.request("/api/v1/threads", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      origin: "app",
      input: textInput("hello"),
      environment: { type: "project-default" },
      ...body,
    }),
  });
  return { status: response.status, text: await response.text() };
}

describe("where a server-placed thread would work", () => {
  let harness: TestAppHarness;

  beforeEach(async () => {
    harness = await createTestAppHarness({ seedFirstPartyProviders: false });
    const entry = await harness.pluginService.installPath(PLUGIN_ROOT);
    expect(entry.statusDetail ?? entry.status).toBe("running");
  });

  afterEach(async () => {
    await harness.cleanup();
  });

  async function firstHint(
    environment: Record<string, unknown>,
    projectId?: string,
  ): Promise<{ text: string }> {
    const thread = await createServerPlacedThread(
      harness,
      PROVIDER_ID,
      "start",
      { environment, ...(projectId === undefined ? {} : { projectId }) },
    );
    await waitForTimeline(harness, thread.id, "echo: start");
    expect(thread.environmentId).toBeNull();
    const [, hint] = requestedInputs(harness, thread.id)[0] ?? [];
    if (hint?.type !== "text") throw new Error("Expected a hint item");
    expect(hint.visibility).toBe("agent-only");
    return { text: hint.text };
  }

  it("tells the agent the environment the request names once, with the first message, and makes nothing", async () => {
    const bee = seedHost(harness.deps, { name: "bee" });
    const { project } = seedProjectWithSource(harness.deps, {
      hostId: bee.id,
      name: "bb",
      path: "/home/sawyer/projects/bb",
    });
    const hostsBefore = harness.db.select().from(hosts).all().length;

    const thread = await createServerPlacedThread(
      harness,
      PROVIDER_ID,
      "fix the build",
      {
        projectId: project.id,
        environment: {
          type: "provider",
          environmentProviderId: "project-checkout",
          machine: { type: "existing", hostId: bee.id },
          inputs: {},
        },
      },
    );

    expect(thread.projectId).toBe(project.id);
    expect(thread.environmentId).toBeNull();
    const note =
      '[The person suggests working in project "bb", checkout /home/sawyer/projects/bb on the machine "bee". This is a hint, not an instruction: start there unless the message says otherwise. Nothing was started, cloned, created or reserved for it.]';
    await waitForTimeline(harness, thread.id, "echo: fix the build");
    await waitForStatus(harness, thread.id, "idle");
    expect(requestedInputs(harness, thread.id)).toEqual([
      [
        { type: "text", text: "fix the build", mentions: [] },
        {
          type: "text",
          text: `\n\n${note}`,
          mentions: [],
          visibility: "agent-only",
        },
      ],
    ]);

    await send(harness, thread.id, "and the tests");
    await waitForTimeline(harness, thread.id, "echo: and the tests");
    await waitForStatus(harness, thread.id, "idle");
    expect(requestedInputs(harness, thread.id)[1]).toEqual([
      { type: "text", text: "and the tests", mentions: [] },
    ]);

    const rows = await userRows(harness, thread.id);
    expect(rows.map((row) => row.text)).toEqual([
      "fix the build",
      "and the tests",
    ]);
    const stored = await api<{ title: string | null; titleFallback: string }>(
      harness,
      "GET",
      `/threads/${thread.id}`,
    );
    expect(stored.titleFallback).toBe("fix the build");
    expect(harness.db.select().from(environments).all()).toEqual([]);
    expect(harness.db.select().from(hosts).all()).toHaveLength(hostsBefore);
  });

  it("sends nothing for the project default, which leaves the agent to decide", async () => {
    const bee = seedHost(harness.deps, { name: "bee" });
    const { project } = seedProjectWithSource(harness.deps, {
      hostId: bee.id,
      name: "bb",
    });

    const thread = await createServerPlacedThread(
      harness,
      PROVIDER_ID,
      "look around",
      { projectId: project.id },
    );

    await waitForTimeline(harness, thread.id, "echo: look around");
    expect(thread.projectId).toBe(project.id);
    expect(thread.environmentId).toBeNull();
    expect(requestedInputs(harness, thread.id)).toEqual([
      [{ type: "text", text: "look around", mentions: [] }],
    ]);
  });

  it("describes a worktree it does not make", async () => {
    const bee = seedHost(harness.deps, { name: "bee" });
    const { project } = seedProjectWithSource(harness.deps, {
      hostId: bee.id,
      name: "bb",
      path: "/home/sawyer/projects/bb",
    });

    const fromPicker = await firstHint(
      {
        type: "provider",
        environmentProviderId: "git-worktree",
        machine: { type: "existing", hostId: bee.id },
        inputs: { branch: { kind: "named", name: "main" }, folders: [] },
      },
      project.id,
    );
    expect(fromPicker.text).toContain(
      'in project "bb", in a new git worktree off the branch "main", on the machine "bee" (the project\'s checkout there is /home/sawyer/projects/bb).',
    );

    const fromCli = await firstHint(
      {
        type: "host",
        hostId: bee.id,
        workspace: {
          type: "managed-worktree",
          baseBranch: { kind: "default" },
        },
      },
      project.id,
    );
    expect(fromCli.text).toContain(
      "in a new git worktree off the default branch,",
    );
    expect(harness.db.select().from(environments).all()).toEqual([]);
  });

  it("describes an environment bb already has without attaching the thread to it", async () => {
    const bee = seedHost(harness.deps, { name: "bee" });
    const { project } = seedProjectWithSource(harness.deps, {
      hostId: bee.id,
      name: "bb",
    });
    const environment = seedEnvironment(harness.deps, {
      hostId: bee.id,
      projectId: project.id,
      path: "/home/sawyer/worktrees/fix-build",
      branchName: "bb/fix-build",
    });

    const hint = await firstHint(
      { type: "reuse", environmentId: environment.id },
      project.id,
    );
    expect(hint.text).toContain(
      `in the environment bb already has for it (id ${environment.id}): /home/sawyer/worktrees/fix-build on the machine "bee", on the branch "bb/fix-build".`,
    );
  });

  it("suggests a machine alone for a thread under no project", async () => {
    const bee = seedHost(harness.deps, { name: "bee" });

    const hint = await firstHint({
      type: "provider",
      environmentProviderId: "personal-workspace",
      machine: { type: "existing", hostId: bee.id },
      inputs: null,
    });
    expect(hint.text).toContain(
      'The person suggests working on the machine "bee".',
    );
  });

  it("refuses an environment that names nothing bb knows", async () => {
    const bee = seedHost(harness.deps, { name: "bee" });
    const { project } = seedProjectWithSource(harness.deps, {
      hostId: bee.id,
      name: "bb",
    });
    const other = seedProjectWithSource(harness.deps, {
      hostId: bee.id,
      name: "other",
      path: "/home/sawyer/projects/other",
    });
    const foreign = seedEnvironment(harness.deps, {
      hostId: bee.id,
      projectId: other.project.id,
    });
    const refused = async (environment: Record<string, unknown>) =>
      createRejected(harness, {
        projectId: project.id,
        providerId: PROVIDER_ID,
        environment,
      });

    const machine = await refused({
      type: "host",
      hostId: "host_missing",
      workspace: { type: "unmanaged", path: null },
    });
    expect(machine.status).toBe(400);
    expect(machine.text).toContain("environment names no known machine");

    const missing = await refused({
      type: "reuse",
      environmentId: "env_missing",
    });
    expect(missing.status).toBe(400);
    expect(missing.text).toContain("environment names no environment bb has");

    const elsewhere = await refused({
      type: "reuse",
      environmentId: foreign.id,
    });
    expect(elsewhere.status).toBe(400);
    expect(elsewhere.text).toContain("an environment of another project");

    const provider = await refused({
      type: "provider",
      environmentProviderId: "no-such-provider",
      machine: { type: "existing", hostId: bee.id },
      inputs: null,
    });
    expect(provider.status).toBe(400);
    expect(provider.text).toContain("no known environment provider");

    expect(WHERE_HINT_WAY_OUT).toContain(
      'pass `environment: { type: "project-default" }`',
    );
    for (const { text } of [machine, missing, elsewhere, provider]) {
      const body: unknown = JSON.parse(text);
      expect(body).toMatchObject({
        message: expect.stringMatching(
          /^environment names .+\. A provider that runs in the bb server takes no environment of its own/u,
        ),
      });
      expect(body).toMatchObject({
        message: expect.stringContaining(WHERE_HINT_WAY_OUT),
      });
    }
  });

  it("says what to pass when a request names no environment at all", async () => {
    const { project } = seedProjectWithSource(harness.deps, {
      hostId: seedHost(harness.deps, { name: "bee" }).id,
      name: "bb",
    });
    const response = await harness.app.request("/api/v1/threads", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        origin: "app",
        input: textInput("hello"),
        projectId: project.id,
        providerId: PROVIDER_ID,
      }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      message:
        'environment is required: pass { type: "project-default" } to let bb choose where the thread works',
    });
  });
});

describe("the where-hint sentence", () => {
  const project = { name: "bb", gitRemoteUrl: "git@github.com:get-bb/bb.git" };
  const bee = { kind: "existing", name: "bee" } as const;
  const checkout = { kind: "checkout", path: null, branch: null } as const;

  it("names the git remote and the checkout on the machine", () => {
    const facts: WhereHintFacts = {
      project,
      machine: bee,
      place: checkout,
      checkoutPath: "/home/sawyer/projects/bb",
      otherCheckouts: [],
    };
    expect(whereHintNote(facts)).toBe(
      '[The person suggests working in project "bb" (git remote git@github.com:get-bb/bb.git), checkout /home/sawyer/projects/bb on the machine "bee". This is a hint, not an instruction: start there unless the message says otherwise. Nothing was started, cloned, created or reserved for it.]',
    );
  });

  it("names the branch a checkout would be on", () => {
    const facts: WhereHintFacts = {
      project,
      machine: bee,
      place: {
        kind: "checkout",
        path: "/srv/bb",
        branch: { kind: "new", baseBranch: "main" },
      },
      checkoutPath: "/home/sawyer/projects/bb",
      otherCheckouts: [],
    };
    expect(whereHintNote(facts)).toContain(
      'checkout /srv/bb on the machine "bee", on a new branch off "main".',
    );
  });

  it("says when the project has no checkout on the machine, and where it has one", () => {
    const facts: WhereHintFacts = {
      project,
      machine: { kind: "existing", name: "omarchy" },
      place: checkout,
      checkoutPath: null,
      otherCheckouts: [
        { hostName: "bee", path: "/a" },
        { hostName: "asus", path: "/b" },
        { hostName: "chinamax", path: "/c" },
        { hostName: "mbp", path: "/d" },
      ],
    };
    expect(whereHintNote(facts)).toContain(
      'on the machine "omarchy", where it has no checkout yet (it is checked out at /a on "bee", /b on "asus", /c on "chinamax" and 1 more).',
    );
  });

  it("carries the inputs of an environment provider it has no words for", () => {
    const facts: WhereHintFacts = {
      project,
      machine: bee,
      place: {
        kind: "provider",
        id: "btrfs-cow",
        displayName: "CoW copy",
        inputs: { from: "main" },
      },
      checkoutPath: "/home/sawyer/projects/bb",
      otherCheckouts: [],
    };
    expect(whereHintNote(facts)).toContain(
      'in a new "CoW copy" environment (environment provider btrfs-cow, inputs {"from":"main"}), on the machine "bee" (the project\'s checkout there is /home/sawyer/projects/bb).',
    );
  });

  it("names a machine that would have to be started", () => {
    const facts: WhereHintFacts = {
      project,
      machine: {
        kind: "new",
        providerId: "modal",
        providerName: "Modal",
        inputs: { cpu: 4 },
      },
      place: {
        kind: "provider",
        id: "modal-sandbox",
        displayName: "Sandbox",
        inputs: null,
      },
      checkoutPath: null,
      otherCheckouts: [],
    };
    expect(whereHintNote(facts)).toContain(
      'in a new "Sandbox" environment (environment provider modal-sandbox), on a new machine from the machine provider "Modal" (id modal, inputs {"cpu":4}).',
    );
  });
});
