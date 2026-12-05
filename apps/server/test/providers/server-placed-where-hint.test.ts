import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { environments, hosts } from "@bb/db";
import { PERSONAL_PROJECT_ID, type PromptInput } from "@bb/domain";
import type { ThreadTimelineResponse } from "@bb/server-contract";
import {
  whereHintCaption,
  whereHintNote,
} from "../../src/services/threads/where-hint.js";
import { textInput } from "../helpers/prompt-input.js";
import { seedHost, seedProjectWithSource } from "../helpers/seed.js";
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

  it("tells the agent the hint once, with the first message, and provisions nothing", async () => {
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
      { projectId: project.id, whereHint: { hostId: bee.id } },
    );

    expect(thread.projectId).toBe(project.id);
    expect(thread.environmentId).toBeNull();
    const note =
      '[The person suggests working in project "bb", checkout /home/sawyer/projects/bb on the machine "bee". This is a hint, not an instruction: start there unless the message says otherwise. Nothing was started, cloned or reserved for it.]';
    await waitForTimeline(harness, thread.id, "echo: fix the build");
    await waitForStatus(harness, thread.id, "idle");
    expect(requestedInputs(harness, thread.id)).toEqual([
      [
        { type: "text", text: "fix the build", mentions: [] },
        {
          type: "text",
          text: `\n\n${note}`,
          mentions: [],
          caption: "Hint: bb on bee",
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
    expect(rows.map((row) => [row.text, row.contextCaptions ?? null])).toEqual([
      ["fix the build", ["Hint: bb on bee"]],
      ["and the tests", null],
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

  it("sends nothing when the agent decides", async () => {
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
    const [row] = await userRows(harness, thread.id);
    expect(row?.contextCaptions).toBeUndefined();
  });

  it("suggests a machine alone for a thread under no project", async () => {
    const bee = seedHost(harness.deps, { name: "bee" });

    const thread = await createServerPlacedThread(
      harness,
      PROVIDER_ID,
      "check the disk",
      { whereHint: { hostId: bee.id } },
    );

    await waitForTimeline(harness, thread.id, "echo: check the disk");
    expect(thread.projectId).toBe(PERSONAL_PROJECT_ID);
    const [, hint] = requestedInputs(harness, thread.id)[0] ?? [];
    expect(hint).toMatchObject({
      caption: "Hint: bee",
      visibility: "agent-only",
    });
    expect(hint?.type === "text" ? hint.text : "").toContain(
      'The person suggests working on the machine "bee".',
    );
  });

  it("refuses a hint that names nothing or an unknown machine", async () => {
    const bee = seedHost(harness.deps, { name: "bee" });
    const { project } = seedProjectWithSource(harness.deps, {
      hostId: bee.id,
      name: "bb",
    });

    const nothing = await createRejected(harness, {
      projectId: PERSONAL_PROJECT_ID,
      providerId: PROVIDER_ID,
      whereHint: { hostId: null },
    });
    expect(nothing.status).toBe(400);
    expect(nothing.text).toContain("whereHint needs a machine");

    const unknown = await createRejected(harness, {
      projectId: project.id,
      providerId: PROVIDER_ID,
      whereHint: { hostId: "host_missing" },
    });
    expect(unknown.status).toBe(400);
    expect(unknown.text).toContain("whereHint names no known machine");
  });
});

describe("a where hint for a provider that works in an environment", () => {
  it("is refused instead of ignored", async () => {
    const harness = await createTestAppHarness();
    try {
      const bee = seedHost(harness.deps, { name: "bee" });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: bee.id,
        name: "bb",
      });

      const hostPlaced = await createRejected(harness, {
        projectId: project.id,
        providerId: "codex",
        whereHint: { hostId: bee.id },
      });

      expect(hostPlaced.status).toBe(400);
      expect(hostPlaced.text).toContain(
        "whereHint is only for a provider that runs in the bb server",
      );
    } finally {
      await harness.cleanup();
    }
  });
});

describe("the where-hint sentence", () => {
  const project = { name: "bb", gitRemoteUrl: "git@github.com:get-bb/bb.git" };

  it("names the git remote and the checkout on the machine", () => {
    const facts = {
      project,
      machine: { name: "bee" },
      checkoutPath: "/home/sawyer/projects/bb",
      otherCheckouts: [],
    };
    expect(whereHintCaption(facts)).toBe("Hint: bb on bee");
    expect(whereHintNote(facts)).toBe(
      '[The person suggests working in project "bb" (git remote git@github.com:get-bb/bb.git), checkout /home/sawyer/projects/bb on the machine "bee". This is a hint, not an instruction: start there unless the message says otherwise. Nothing was started, cloned or reserved for it.]',
    );
  });

  it("says when the project has no checkout on the machine, and where it has one", () => {
    const facts = {
      project,
      machine: { name: "omarchy" },
      checkoutPath: null,
      otherCheckouts: [{ hostName: "bee", path: "/home/sawyer/projects/bb" }],
    };
    expect(whereHintCaption(facts)).toBe("Hint: bb on omarchy");
    expect(whereHintNote(facts)).toContain(
      'on the machine "omarchy", where it has no checkout yet (it is checked out at /home/sawyer/projects/bb on "bee").',
    );
  });

  it("lists the checkouts of a project suggested without a machine", () => {
    const facts = {
      project: { name: "bb", gitRemoteUrl: null },
      machine: null,
      checkoutPath: null,
      otherCheckouts: [
        { hostName: "bee", path: "/a" },
        { hostName: "omarchy", path: "/b" },
        { hostName: "asus", path: "/c" },
        { hostName: "chinamax", path: "/d" },
      ],
    };
    expect(whereHintCaption(facts)).toBe("Hint: bb");
    expect(whereHintNote(facts)).toContain(
      'in project "bb", checked out at /a on "bee", /b on "omarchy", /c on "asus" and 1 more.',
    );
  });
});
