import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { experimental_createHostEntryHarness } from "@get-bb/plugin/testing/host";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { acpProviderDeclaration } from "../declaration.js";
import hostEntry from "../host.js";
import { KNOWN_ACP_AGENTS } from "../known-agents.js";
import { resolveAcpNativeRoots } from "./index.js";

let tempRoot: string;

beforeEach(async () => {
  tempRoot = await mkdtemp(path.join(tmpdir(), "bb-acp-native-roots-index-"));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(tempRoot, { recursive: true, force: true });
});

describe("resolveAcpNativeRoots", () => {
  it.each(["workspace", "workspace/nested"])(
    "exposes OpenCode project commands before a session exists in %s",
    async (workspace) => {
      const cwd = path.join(tempRoot, workspace);
      const answer = await resolveAcpNativeRoots({
        agentId: "acp-opencode",
        cwd,
        homeDir: path.join(tempRoot, "home"),
        env: {},
      });

      expect(answer.commands).toEqual([
        {
          path: path.join(cwd, ".opencode", "commands"),
          origin: "project",
          shape: "commands",
          ancestors: true,
        },
      ]);
    },
  );

  it("omits OpenCode project command roots without a workspace", async () => {
    const answer = await resolveAcpNativeRoots({
      agentId: "acp-opencode",
      cwd: null,
      homeDir: path.join(tempRoot, "home"),
      env: {},
    });

    expect(answer.commands).toEqual([]);
  });

  it("answers for the agent asked and nothing for the rest", async () => {
    const homeDir = path.join(tempRoot, "home");
    const args = { cwd: null, homeDir, env: { OPENCODE_CONFIG_DIR: "oc" } };

    const opencode = await resolveAcpNativeRoots({
      ...args,
      agentId: "acp-opencode",
    });
    expect(opencode.skills?.map((root) => root.path)).toEqual([
      path.join(homeDir, ".config", "opencode", "skills"),
      path.join(homeDir, "oc", "skills"),
    ]);
    expect(
      await resolveAcpNativeRoots({ ...args, agentId: "acp-amp" }),
    ).toEqual({});
  });

  it("drops only the root the contract refuses, with one warning", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const homeDir = path.join(tempRoot, "home");
    const pluginRoot = path.join(homeDir, ".grok", "plugins", "bad name");
    await mkdir(path.join(pluginRoot, "skills"), { recursive: true });
    await mkdir(path.join(homeDir, ".grok"), { recursive: true });
    await writeFile(
      path.join(homeDir, ".grok", "config.toml"),
      '[plugins]\nenabled = ["bad name"]\n',
      "utf8",
    );

    const answer = await resolveAcpNativeRoots({
      agentId: "acp-grok",
      cwd: null,
      homeDir,
      env: {},
    });
    expect(answer.skills?.map((root) => root.path)).toEqual([
      path.join(homeDir, ".grok", "skills"),
      path.join(homeDir, ".claude", "skills"),
      path.join(homeDir, ".cursor", "skills"),
    ]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain(
      `dropped the skills root "${path.join(pluginRoot, "skills")}"`,
    );
  });
});

describe("the ACP host entry", () => {
  it("answers the native-roots method the daemon calls by name", async () => {
    const cwd = path.join(tempRoot, "workspace");
    const harness = experimental_createHostEntryHarness(hostEntry);
    try {
      await expect(
        harness.experimental_call("resolveNativeRoots", {
          providerId: "acp-opencode",
          cwd,
        }),
      ).resolves.toMatchObject({
        commands: [
          { path: path.join(cwd, ".opencode", "commands"), origin: "project" },
        ],
      });
    } finally {
      await harness.experimental_dispose();
    }
  });
});

describe("known agent declarations", () => {
  it("declares the native-roots resolver flag for every shipped agent", () => {
    expect(
      KNOWN_ACP_AGENTS.filter(
        (agent) => acpProviderDeclaration(agent).resolvesNativeRoots === true,
      ).map((agent) => agent.id),
    ).toEqual(KNOWN_ACP_AGENTS.map((agent) => agent.id));
  });
});
