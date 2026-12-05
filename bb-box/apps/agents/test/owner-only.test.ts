/**
 * What only the owner changes, through Agents' catalog on a real platform: every operation
 * behind a Settings page that says "only the owner can change these" (skills, workspace memory,
 * workspace models, the server's credentials, thread behaviour, the server's tool rules, usage,
 * worktree rules, connectors) and another person's schedule, called by a member, is refused, and
 * nothing changes. What a member keeps for herself (her memory, her skills, her rules, her
 * credentials, her model sign-ins) is hers to change. Ada is the owner, Bea a member. The list is
 * checked against every operation the workspace's Settings pages call (web
 * `lib/doors.generated.ts`): what they call and this app does not serve (API tokens, webhooks,
 * MCP clients) is refused to everyone, and is not here. Connectors have a test of their own
 * (`connectors.test.ts`).
 */
import type { ThreadState } from "@bb-box/agents-protocol";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  cleanUp,
  type Running,
  withTwo,
} from "../../../platform/test/platform.ts";
import {
  Client,
  agentsApps,
  echoEnv,
  requestId,
  settled,
  toolsOf,
} from "./helpers.ts";

let platform: Running;
let ada: Client;
let bea: Client;

beforeAll(async () => {
  const two = await withTwo({ apps: agentsApps(), env: echoEnv });
  platform = two.platform;
  await platform.waitFor(/\[agents\] ready/, 60_000);
  ada = new Client(platform, two.ada, two.workspace);
  bea = new Client(platform, two.bea, two.workspace);
});
afterAll(async () => {
  if (process.env.SHOW) console.log(platform.output());
  await cleanUp();
});

type Skills = { skills: { name: string; enabled: boolean }[] };
type Memory = { notes: string; places: { name: string }[] };

/** A schedule Ada's agent makes in a thread every member reads. */
async function adasSchedule() {
  const { id: threadId } = (await ada.ok("threads.create", {
    requestId: requestId(),
  })) as {
    id: string;
  };
  const view = await ada.follow(threadId);
  await ada.ok("threads.send", {
    threadId,
    text: `/tool schedule ${JSON.stringify({ action: "create", schedule: "every 1d", prompt: "Count the open issues" })}`,
    requestId: requestId(),
  });
  await view.until(
    (one: ThreadState) => settled(one) && toolsOf(one).length > 0,
    60_000,
  );
  const { schedules } = (await ada.ok("schedules.list", {})) as {
    schedules: { id: string; threadId: string }[];
  };
  return schedules.find((one) => one.threadId === threadId)!.id;
}

test("a member is refused every change of what the owner keeps for everyone, and changes her own", async () => {
  const before = {
    skills: (await ada.ok("skills.list", { scope: "workspace" })) as Skills,
    memory: (await ada.ok("memory.read", { scope: "workspace" })) as Memory,
  };
  await ada.ok("memory.setNotes", { scope: "workspace", notes: "Ada's line" });
  await ada.ok("memory.setPlace", {
    scope: "workspace",
    name: "adas-place",
    path: "/srv/app",
  });
  const skill = before.skills.skills[0]!.name;
  const schedule = await adasSchedule();
  const rules = {
    threadDeleted: false,
    archivedDays: 0,
    prMerged: false,
    idleDays: null,
    keepAtMost: null,
  };

  const owners: [string, Record<string, unknown>][] = [
    // Settings, Skills: the server's skills; with no scope, as the page sent them.
    [
      "skills.save",
      { scope: "workspace", name: "beas", files: { "SKILL.md": "# Bea's" } },
    ],
    [
      "skills.install",
      { scope: "workspace", url: "https://example.com/SKILL.md" },
    ],
    ["skills.setEnabled", { scope: "workspace", name: skill, enabled: false }],
    ["skills.setEnabled", { name: skill, enabled: false }],
    ["skills.remove", { scope: "workspace", name: skill }],
    ["skills.remove", { name: skill }],
    // Settings, Memory: the workspace's.
    ["memory.setNotes", { scope: "workspace", notes: "Bea's line" }],
    ["memory.setNotes", { notes: "Bea's line" }],
    [
      "memory.editNotes",
      { scope: "workspace", action: "add", content: "Bea's line" },
    ],
    [
      "memory.setPlace",
      { scope: "workspace", name: "adas-place", path: "/tmp" },
    ],
    ["memory.removePlace", { scope: "workspace", name: "adas-place" }],
    // Settings, Workspace models: the server's sign-ins.
    [
      "modelAccess.setKey",
      { scope: "workspace", provider: "anthropic", key: "sk-bea" },
    ],
    [
      "modelAccess.startSignIn",
      { scope: "workspace", provider: "anthropic", kind: "key" },
    ],
    // The step a sign-in under way has come to, which the page reads while it waits: a read,
    // but it carries the sign-in's link and code, so it is the owner's alone as well.
    ["modelAccess.signIn", { scope: "workspace", provider: "anthropic" }],
    [
      "modelAccess.completeSignIn",
      { scope: "workspace", provider: "anthropic", code: "x" },
    ],
    ["modelAccess.cancelSignIn", { scope: "workspace", provider: "anthropic" }],
    ["modelAccess.signOut", { scope: "workspace", provider: "anthropic" }],
    [
      "modelAccess.updateAccount",
      { scope: "workspace", accountId: "acct", label: "Bea's" },
    ],
    // Settings, the server's credentials.
    [
      "credentials.set",
      {
        scope: "workspace",
        kind: "env",
        name: "TOKEN",
        value: "x",
        inject: "always",
      },
    ],
    [
      "credentials.setInject",
      { scope: "workspace", id: "cred", inject: "ask" },
    ],
    ["credentials.remove", { scope: "workspace", id: "cred" }],
    // Settings, Skills and connectors: the server's connectors.
    [
      "connectors.add",
      { name: "Bea's", url: "https://mcp.example.com/mcp", token: "x" },
    ],
    ["connectors.connect", { connectorId: "cnone" }],
    ["connectors.setEnabled", { connectorId: "cnone", enabled: false }],
    ["connectors.remove", { connectorId: "cnone" }],
    // Settings, Thread behaviour.
    ["server.setSettings", { autoSettleAfterDays: 1 }],
    // Settings, Tools: the server's rules.
    [
      "approvals.setRules",
      { scope: "workspace", rules: { "tool:bash": "ask" } },
    ],
    // Settings, Usage.
    ["usage.setBudget", { monthlyUsd: 1 }],
    ["usage.setLimits", { perRoundUsd: 1, perThreadUsd: 1 }],
    // Settings, Worktrees: the rules.
    ["git.setWorktreeRules", { rules }],
    ["git.sweepWorktrees", {}],
    // Settings, Schedules: Ada's.
    ["schedules.update", { id: schedule, enabled: false }],
    ["schedules.run", { id: schedule }],
    ["schedules.tryCheck", { id: schedule }],
    ["schedules.remove", { id: schedule }],
  ];
  const answered: [string, string][] = [];
  for (const [op, input] of owners) {
    const { status, body } = await bea.call(op, input);
    // Refused for her permission (403), or by the operation, in words (Denied or Forbidden).
    const name = (body as { error?: { name?: string } }).error?.name;
    const refused =
      status === 403 ||
      (status === 422 && /^(Denied|Forbidden)$/.test(name ?? ""));
    answered.push([
      `${op} ${JSON.stringify(input)}`,
      refused ? "refused" : `${status} ${name}`,
    ]);
  }
  expect(answered.filter(([, outcome]) => outcome !== "refused")).toEqual([]);

  // Nothing of Ada's changed.
  expect(await ada.ok("skills.list", { scope: "workspace" })).toEqual(
    before.skills,
  );
  expect(await ada.ok("memory.read", { scope: "workspace" })).toMatchObject({
    notes: "Ada's line",
    places: [expect.objectContaining({ name: "adas-place", path: "/srv/app" })],
  });
  const { schedules } = (await ada.ok("schedules.list", {})) as {
    schedules: { id: string; enabled: boolean }[];
  };
  expect(schedules.find((one) => one.id === schedule)).toMatchObject({
    enabled: true,
  });

  // What is hers, she changes.
  for (const [op, input] of [
    ["memory.setNotes", { scope: "person", notes: "Bea's own line" }],
    [
      "memory.setPlace",
      { scope: "person", name: "beas-place", path: "/home/bea" },
    ],
    ["skills.setEnabled", { scope: "person", name: skill, enabled: false }],
    [
      "approvals.setRules",
      { scope: "personal", rules: { "tool:bash": "ask" } },
    ],
    [
      "credentials.set",
      {
        scope: "personal",
        kind: "env",
        name: "TOKEN",
        value: "x",
        inject: "always",
      },
    ],
    [
      "modelAccess.setKey",
      { scope: "personal", provider: "anthropic", key: "sk-bea" },
    ],
  ] as const) {
    const { status, body } = await bea.call(op, input);
    expect(status, `${op} ${JSON.stringify(body)}`).toBe(200);
  }
  expect(await bea.ok("memory.read", { scope: "person" })).toMatchObject({
    notes: "Bea's own line",
  });
});
