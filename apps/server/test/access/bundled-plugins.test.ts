import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { expect, it } from "vitest";

const root = join(import.meta.dirname, "../../../../plugins");

const ownerOnly = {
  services: [
    "account-pool",
    "account-pool/retry",
    "account-pool/route",
    "account-pool/usage",
    "bb--harness",
    "bb--mcp",
    "bb--mcp-gateway",
    "bb--provider-usage/usage",
    "bb--storage-retention",
    "bb--tailscale",
    "bb-account",
    "bb-account/setup",
    "bb-ai",
    "concurrency-limit",
    "connect",
    "environment-modal-sandbox",
    "github",
    "github-star",
    "keep-awake",
    "provider-acp",
    "provider-acp/usage",
    "provider-claude-code/usage",
    "provider-codex/usage",
    "secrets",
    "simple-notes",
    "theme-preview",
  ],
  members: [
    "bb--dots.status",
    "bb--dots.connect",
    "bb--dots.disconnect",
    "bb--dots.bbConnection",
    "bb--dots.setupBb",
    "bb--dots.links",
    "bb--dots.add",
    "bb--dots.list",
    "bb--dots.voice",
    "bb--dots.activity",
    "bb--grok-bot.status",
    "bb--grok-bot.connect",
    "bb--grok-bot.disconnect",
    "bb--grok-bot.bbAccess",
    "bb--grok-bot.setupBb",
    "bb--grok-bot.removeBb",
    "bb--grok-bot.links",
    "bb--grok-bot.add",
    "bb--grok-bot.list",
    "bb--grok-bot.answerApproval",
    "bb--github-pr-status.markReady",
    "bb--github-pr-status.markDraft",
    "bb--github-pr-status.merge",
    "environment-git-worktree.warmPoolStatus",
    "environment-git-worktree.setWarmPoolSize",
    "environment-git-worktree.setWarmPoolHostSize",
    "environment-git-worktree.setWarmPoolFolders",
    "environment-git-worktree.warmPoolsChanged",

    "tasks.changed",
  ],
  commands: [
    "account",
    "acp",
    "ai",
    "concurrency-limit",
    "connect",
    "docs",
    "dots",
    "github",
    "grok-bot",
    "instructions",
    "keep-awake",
    "mcp",
    "mcp-gateway",
    "modal",
    "pool",
    "secret",
    "storage",
    "tailscale",
    "worktree",
  ],
};

interface Contract {
  id: string;
  on: string;
  members: Record<string, { kind: string; access?: unknown }>;
}

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory())
      return ["node_modules", "dist", "conformance"].includes(entry.name)
        ? []
        : sources(path);
    return /\.tsx?$/u.test(entry.name) &&
      !/\.test\.|__tests__/u.test(entry.name)
      ? [path]
      : [];
  });
}
const files = sources(root).map((path) => ({
  path,
  name: relative(root, path),
  text: readFileSync(path, "utf8"),
}));

it("says for every call and event of bb's plugins who may use it", async () => {
  const forgotten: string[] = [];
  const ownerServices = new Set<string>();
  for (const { path, text } of files) {
    if (!text.includes("defineService(")) continue;
    const exported = Object.values(
      (await import(path)) as Record<string, unknown>,
    ).filter(
      (value): value is Contract =>
        value !== null &&
        typeof value === "object" &&
        "members" in value &&
        "on" in value,
    );
    for (const { id, on, members } of exported) {
      if (on !== "server") continue;
      for (const [name, member] of Object.entries(members)) {
        if (["local", "slot", "hook"].includes(member.kind)) continue;
        if (ownerOnly.services.includes(id)) {
          ownerServices.add(id);
          expect(member.access, `${id}.${name}`).toBeUndefined();
        } else if (
          (member.access === undefined) !==
          ownerOnly.members.includes(`${id}.${name}`)
        )
          forgotten.push(`${id}.${name}`);
      }
    }
  }
  expect(forgotten).toEqual([]);
  expect([...ownerServices].sort()).toEqual([...ownerOnly.services].sort());
}, 60_000);

it("says for every command of bb's plugins who may use it", () => {
  const commands = files.flatMap(({ name, text }) =>
    [...text.matchAll(/defineCli\(\{\s*name: ([^,]+),([\s\S]{0,60})/gu)].map(
      ([, command, rest]) => ({
        command: command!.replaceAll('"', ""),
        open: rest!.includes('access: "everyone"'),
        name,
      }),
    ),
  );
  expect(commands.length).toBeGreaterThan(25);
  for (const { command, open, name } of commands)
    expect(open, `${command} in ${name}`).toBe(
      !ownerOnly.commands.includes(command),
    );
});
