import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import type { JsonValue } from "@get-bb/plugin-sdk";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { approvalPayloadSchema, secretPayloadSchema } from "../cards.js";
import { EXPERIMENT_KEY, setUpGateway } from "../server.js";
import { launchDigest } from "./contract.js";
import { createStdioHostEntry } from "./host-entry.js";
import { createHostRuntime } from "./host-runtime.js";
import { commandLine } from "./spec.js";

const SERVER = fileURLToPath(
  new URL("../testing/fake-stdio-server.mjs", import.meta.url),
);
const VALUE = "sv_" + randomBytes(12).toString("hex");

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function load(options: { permission?: string } = {}) {
  const home = mkdtempSync(join(tmpdir(), "mcp-stdio-manage-"));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const runtime = createHostRuntime({
    baseEnv: () => ({ ...process.env }),
    resolve: (command) => (command === "node" ? process.execPath : null),
    home,
    graceMs: 500,
  });
  cleanups.push(() => runtime.dispose());
  const entry = experimental_createHostEntryHarness(
    createStdioHostEntry(() => runtime),
    { experimental_paths: { dataDir: home, tempDir: home } },
  );
  const host = createFakePluginHost({
    pluginId: "bb--mcp-gateway",
    loopbackBaseUrl: "http://127.0.0.1:4000",
    experiments: [EXPERIMENT_KEY],
    experimental_callHostRpc: (call) =>
      entry.experimental_call(call.method as never, call.input as never),
  });
  cleanups.push(() => host.harness.lifecycle.dispose());
  host.harness.sdk.stub("projects.list", () => [
    { id: "proj_a", name: "Alpha project" },
  ]);
  host.harness.sdk.stub("hosts.list", () => [
    { id: "host_bee", name: "bee", status: "connected" },
  ]);
  host.harness.sdk.stub("system.config", () => ({ primaryHostId: "host_bee" }));
  host.harness.sdk.stub("hosts.get", () => ({
    id: "host_bee",
    name: "bee",
    status: "connected",
    maxPermissionMode: options.permission ?? "full",
  }));
  host.harness.sdk.stub("threads.get", (input: unknown) => {
    const { threadId } = z.object({ threadId: z.string() }).parse(input);
    return {
      id: threadId,
      projectId: "proj_a",
      host: { id: "host_bee", name: "bee" },
      environment: { hostId: "host_bee", path: "/work/alpha" },
    };
  });
  setUpGateway(host.bb, {});
  const pending = () => host.harness.inspection.pendingInteractions;
  const card = async (rendererId: string) => {
    for (let attempt = 0; attempt < 500; attempt += 1) {
      const found = pending().find((item) => item.rendererId === rendererId);
      if (found !== undefined) return found;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("no " + rendererId + " card");
  };
  const approval = async () => {
    const found = await card("approval");
    return {
      entry: found,
      payload: approvalPayloadSchema.parse(found.payload),
    };
  };
  const secret = async () => {
    const found = await card("secret");
    return { entry: found, payload: secretPayloadSchema.parse(found.payload) };
  };
  const submit = (id: string, value: JsonValue) =>
    host.harness.behavior.submitInteraction(id, value);
  const agentTool = (name: string, input: unknown) =>
    host.harness.behavior.callAgentTool(name, input, {
      threadId: "thr_a1",
      projectId: "proj_a",
    });
  const rpc = (method: string, input: unknown) =>
    host.harness.behavior.callRpc(method, input);
  const started = () =>
    host.harness.inspection.experimental_hostRpcCalls.filter(
      (call) => call.method === "stdio.start",
    ).length;
  const connections = async () =>
    z
      .object({
        connections: z.array(
          z.looseObject({
            id: z.string(),
            slug: z.string(),
            transport: z.string(),
            launch: z
              .looseObject({
                digest: z.string(),
                approved: z.boolean(),
                approvedBy: z.string().nullable(),
                missingValues: z.array(z.string()),
              })
              .nullable(),
          }),
        ),
      })
      .parse(await rpc("connections.list", null)).connections;
  const cli = (argv: string[], threadId?: string) =>
    host.harness.behavior.runCli(
      argv,
      threadId === undefined ? {} : { threadId, projectId: "proj_a" },
    );
  return {
    host,
    cli,
    runtime,
    approval,
    secret,
    submit,
    agentTool,
    rpc,
    started,
    connections,
    pending,
  };
}

function parsed(result: unknown): Record<string, unknown> {
  const body =
    typeof result === "string"
      ? result
      : (z
          .object({ content: z.array(z.object({ text: z.string() })) })
          .parse(result).content[0]?.text ?? "{}");
  return z.record(z.string(), z.unknown()).parse(JSON.parse(body));
}

function textOf(result: unknown): string {
  return typeof result === "string" ? result : JSON.stringify(result);
}

const files = (args: string[] = [SERVER], env: string[] = []) => ({
  name: "Files",
  command: { program: "node", args, env },
  reason: "To read files on this machine.",
});

function line(...args: string[]): string {
  return commandLine({ command: process.execPath, args });
}

describe("an agent proposes a local command", () => {
  it("shows one card bound to the exact command and runs nothing until the person approves", async () => {
    const rig = load();
    const call = rig.agentTool("bb_mcp_add_connection", files());
    const { entry, payload } = await rig.approval();
    expect(payload.title).toBe("Add Files and run it on bee?");
    expect(payload.approveLabel).toBe("Approve and run");
    expect(payload.rows.map((row) => [row.label, row.value])).toEqual([
      ["Machine", "bee"],
      ["Command", line(SERVER)],
      ["Working directory", "The home directory"],
      ["Environment", "Nothing of yours"],
    ]);
    expect(payload.warnings[0]).toMatch(
      /any change, or another machine, asks again/u,
    );
    expect(rig.started()).toBe(0);
    expect(await rig.connections()).toEqual([]);
    rig.submit(entry.id, {
      decision: "approve",
      proposalId: payload.proposalId,
      digest: payload.digest,
    });
    const result = parsed(await call);
    expect(result).toMatchObject({ status: "applied", connection: "files" });
    expect(result.tools).toContain("files__echo");
    const [connection] = await rig.connections();
    expect(connection).toMatchObject({
      transport: "stdio",
      launch: { approved: true, approvedBy: "user:thread:thr_a1" },
    });
    expect(connection?.launch?.digest).toBe(
      launchDigest({
        hostId: "host_bee",
        command: process.execPath,
        args: [SERVER],
        cwd: null,
        env: [],
      }),
    );
    expect(
      textOf(
        await rig.agentTool("bb_mcp_call_tool", {
          name: "files__echo",
          arguments: { text: "hi" },
        }),
      ),
    ).toContain("echo: hi");
  });

  it("still shows its card in a thread allowed to add this project's connections", async () => {
    const rig = load();
    await rig.rpc("access.setManagement", {
      threadId: "thr_a1",
      management: "allow",
    });
    const call = rig.agentTool("bb_mcp_add_connection", {
      ...files(),
      home: "project",
    });
    const { entry, payload } = await rig.approval();
    expect(payload.title).toBe("Add Files and run it on bee?");
    expect(rig.started()).toBe(0);
    rig.host.harness.behavior.cancelInteraction(entry.id);
    expect(textOf(await call)).toContain("declined");
    expect(await rig.connections()).toEqual([]);
  });

  it("adds and starts nothing when the person declines or the card is closed", async () => {
    const rig = load();
    const declined = rig.agentTool("bb_mcp_add_connection", files());
    const first = await rig.approval();
    rig.submit(first.entry.id, {
      decision: "decline",
      proposalId: first.payload.proposalId,
    });
    expect(parsed(await declined)).toMatchObject({ status: "declined" });
    const closed = rig.agentTool("bb_mcp_add_connection", files());
    const second = await rig.approval();
    rig.host.harness.behavior.cancelInteraction(second.entry.id);
    expect(parsed(await closed).status).not.toBe("applied");
    expect(await rig.connections()).toEqual([]);
    expect(rig.started()).toBe(0);
  });

  it("refuses an approval for another digest, or for a command the agent changed since", async () => {
    const rig = load();
    const wrong = rig.agentTool("bb_mcp_add_connection", files());
    const card = await rig.approval();
    rig.submit(card.entry.id, {
      decision: "approve",
      proposalId: card.payload.proposalId,
      digest: "0".repeat(64),
    });
    expect(parsed(await wrong)).toMatchObject({ status: "refused" });
    const first = rig.agentTool("bb_mcp_add_connection", files());
    const old = await rig.approval();
    const second = rig.agentTool(
      "bb_mcp_add_connection",
      files([SERVER, "--root", "/"]),
    );
    expect(parsed(await first)).toMatchObject({ status: "refused" });
    const fresh = await rig.approval();
    expect(fresh.payload.digest).not.toBe(old.payload.digest);
    expect(fresh.payload.rows[1]?.value).toBe(line(SERVER, "--root", "/"));
    rig.submit(fresh.entry.id, {
      decision: "approve",
      proposalId: fresh.payload.proposalId,
      digest: old.payload.digest,
    });
    expect(parsed(await second)).toMatchObject({ status: "refused" });
    expect(await rig.connections()).toEqual([]);
    expect(rig.started()).toBe(0);
  });

  it("refuses to propose a command on a restricted machine", async () => {
    const rig = load({ permission: "default" });
    const result = parsed(
      await rig.agentTool("bb_mcp_add_connection", files()),
    );
    expect(result).toMatchObject({ status: "refused" });
    expect(String(result.message)).toMatch(/bee/u);
    expect(rig.pending()).toEqual([]);
    expect(rig.started()).toBe(0);
  });

  it("asks for environment values in a masked card and keeps them out of every result", async () => {
    const rig = load();
    const call = rig.agentTool(
      "bb_mcp_add_connection",
      files([SERVER], ["FILES_TOKEN"]),
    );
    const card = await rig.approval();
    expect(card.payload.rows[3]).toMatchObject({
      label: "Environment",
      value: "FILES_TOKEN",
    });
    rig.submit(card.entry.id, {
      decision: "approve",
      proposalId: card.payload.proposalId,
      digest: card.payload.digest,
    });
    const key = await rig.secret();
    expect(key.payload.fields).toMatchObject([{ name: "FILES_TOKEN" }]);
    expect(key.payload.description).toMatch(/the agent never sees them/u);
    rig.submit(key.entry.id, {
      proposalId: key.payload.proposalId,
      digest: key.payload.digest,
      values: { FILES_TOKEN: VALUE },
    });
    const result = await call;
    expect(parsed(result)).toMatchObject({ status: "applied" });
    expect(textOf(result)).not.toContain(VALUE);
    const env = await rig.agentTool("bb_mcp_call_tool", {
      name: "files__env",
      arguments: { name: "FILES_TOKEN" },
    });
    expect(textOf(env)).toContain(VALUE);
    expect(JSON.stringify(await rig.connections())).not.toContain(VALUE);
    expect(
      JSON.stringify(
        await rig.rpc("connections.logs", { connection: "files" }),
      ),
    ).not.toContain(VALUE);
    expect(
      JSON.stringify(rig.host.harness.inspection.logEntries),
    ).not.toContain(VALUE);
  });
});

describe("a command added without the agent's card", () => {
  async function added(rig: ReturnType<typeof load>, env: string[] = []) {
    const review = z.object({ spec: z.unknown(), digest: z.string() }).parse(
      await rig.rpc("connections.reviewCommand", {
        hostId: "host_bee",
        command: "node",
        args: [SERVER],
        cwd: null,
        env,
      }),
    );
    await rig.rpc("connections.addCommand", {
      connection: { name: "Files", command: review.spec },
      approveDigest: null,
    });
    return review.digest;
  }

  it("asks in the thread on first use, and runs only after the person approves", async () => {
    const rig = load();
    await added(rig);
    expect(rig.started()).toBe(0);
    const call = rig.agentTool("bb_mcp_call_tool", {
      name: "files__echo",
      arguments: { text: "later" },
    });
    const card = await rig.approval();
    expect(card.payload.title).toBe("Run Files on bee?");
    const again = rig.agentTool("bb_mcp_test_connection", {
      connection: "files",
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(rig.pending()).toHaveLength(1);
    expect(rig.started()).toBe(0);
    rig.submit(card.entry.id, {
      decision: "approve",
      proposalId: card.payload.proposalId,
      digest: card.payload.digest,
    });
    expect(textOf(await call)).toContain("echo: later");
    expect(parsed(await again)).toMatchObject({ status: "applied" });
    expect((await rig.connections())[0]?.launch).toMatchObject({
      approved: true,
      approvedBy: "user:thread:thr_a1",
    });
  });

  it("asks on first use also in a thread where changing connections is off", async () => {
    const rig = load();
    await added(rig);
    await rig.rpc("access.setManagement", {
      threadId: "thr_a1",
      management: "off",
    });
    const call = rig.agentTool("bb_mcp_call_tool", {
      name: "files__echo",
      arguments: { text: "off" },
    });
    const card = await rig.approval();
    expect(card.payload.title).toBe("Run Files on bee?");
    rig.submit(card.entry.id, {
      decision: "approve",
      proposalId: card.payload.proposalId,
      digest: card.payload.digest,
    });
    expect(textOf(await call)).toContain("echo: off");
  });

  it("asks for missing values on the launch card before it starts", async () => {
    const rig = load();
    await added(rig, ["FILES_TOKEN"]);
    expect((await rig.connections())[0]?.launch?.missingValues).toEqual([
      "FILES_TOKEN",
    ]);
    const call = rig.agentTool("bb_mcp_test_connection", {
      connection: "files",
    });
    const card = await rig.approval();
    rig.submit(card.entry.id, {
      decision: "approve",
      proposalId: card.payload.proposalId,
      digest: card.payload.digest,
    });
    const key = await rig.secret();
    rig.submit(key.entry.id, {
      proposalId: key.payload.proposalId,
      digest: key.payload.digest,
      values: { FILES_TOKEN: VALUE },
    });
    const result = await call;
    expect(textOf(result)).not.toContain(VALUE);
    expect((await rig.connections())[0]?.launch).toMatchObject({
      approved: true,
      missingValues: [],
    });
  });

  it("does not launch when the thread's card is declined", async () => {
    const rig = load();
    await added(rig);
    const call = rig.agentTool("bb_mcp_call_tool", {
      name: "files__echo",
      arguments: { text: "no" },
    });
    const card = await rig.approval();
    rig.submit(card.entry.id, {
      decision: "decline",
      proposalId: card.payload.proposalId,
    });
    const result = await call;
    expect(result).toMatchObject({ isError: true });
    expect(rig.started()).toBe(0);
  });

  it("approves through Settings only the digest that was shown, and asks again after a change", async () => {
    const rig = load();
    const digest = await added(rig);
    const [connection] = await rig.connections();
    await expect(
      rig.rpc("connections.approveLaunch", {
        connection: connection?.id,
        digest: "0".repeat(64),
      }),
    ).rejects.toThrow();
    expect(rig.started()).toBe(0);
    await rig.rpc("connections.approveLaunch", {
      connection: connection?.id,
      digest,
    });
    expect((await rig.connections())[0]?.launch).toMatchObject({
      approved: true,
      approvedBy: "user:settings",
    });
    await rig.rpc("connections.update", {
      connection: connection?.id,
      update: {
        command: {
          hostId: "host_bee",
          command: process.execPath,
          args: [SERVER, "--changed"],
          cwd: null,
          env: [],
        },
      },
    });
    expect((await rig.connections())[0]?.launch?.approved).toBe(false);
  });
});

describe("the CLI for local commands", () => {
  it("adds from a terminal without running it, and approves only the digest it printed", async () => {
    const rig = load();
    const added = await rig.cli([
      "add-command",
      "node",
      "--arg",
      SERVER,
      "--machine",
      "bee",
      "--name",
      "Files",
    ]);
    expect(added.exitCode, added.stderr).toBe(0);
    expect(added.stdout).toContain("It runs nothing until you approve it.");
    expect(added.stdout).toContain("Command: " + line(SERVER));
    const digest = /Digest: ([0-9a-f]{64})/u.exec(added.stdout ?? "")?.[1];
    expect(digest).toBeDefined();
    expect(rig.started()).toBe(0);
    const shown = await rig.cli(["approve", "files"]);
    expect(shown.stdout).toContain("Status: needs approval");
    expect(rig.started()).toBe(0);
    const stale = await rig.cli([
      "approve",
      "files",
      "--digest",
      "0".repeat(64),
    ]);
    expect(stale.exitCode).not.toBe(0);
    expect(rig.started()).toBe(0);
    const approved = await rig.cli([
      "approve",
      "files",
      "--digest",
      digest ?? "",
    ]);
    expect(approved.exitCode, approved.stderr).toBe(0);
    expect(approved.stdout).toContain("Approved: Files runs on bee.");
    expect((await rig.connections())[0]?.launch?.approvedBy).toBe("user:cli");
    expect((await rig.cli(["logs", "files"])).stdout).toMatch(/started/u);
    const revoked = await rig.cli(["revoke", "files"]);
    expect(revoked.stdout).toContain("needs approval again");
    expect((await rig.cli(["list"])).stdout).toContain("needs approval");
  });

  it("changes what a command runs from a terminal or a thread, and needs a new approval either way", async () => {
    const rig = load();
    const added = await rig.cli([
      "add-command",
      "node",
      "--arg",
      SERVER,
      "--machine",
      "bee",
      "--name",
      "Files",
    ]);
    const digest =
      /Digest: ([0-9a-f]{64})/u.exec(added.stdout ?? "")?.[1] ?? "";
    await rig.cli(["approve", "files", "--digest", digest]);
    expect((await rig.connections())[0]?.launch?.approved).toBe(true);
    const changed = await rig.cli([
      "update",
      "files",
      "--arg",
      SERVER,
      "--arg",
      "--verbose",
      "--env",
      "FILES_TOKEN",
    ]);
    expect(changed.exitCode, changed.stderr).toBe(0);
    expect(changed.stdout).toContain("Command: " + line(SERVER, "--verbose"));
    expect(changed.stdout).toContain("Environment: FILES_TOKEN");
    expect(changed.stdout).toContain("It runs nothing until you approve it");
    const [after] = await rig.connections();
    expect(after?.launch).toMatchObject({ approved: false });
    expect(after?.launch?.digest).not.toBe(digest);
    const updating = rig.cli(["update", "files", "--clear-env"], "thr_a1");
    const card = await rig.approval();
    expect(card.payload.title).toBe("Change what Files runs?");
    rig.submit(card.entry.id, {
      decision: "decline",
      proposalId: card.payload.proposalId,
    });
    expect((await updating).exitCode).not.toBe(0);
    expect((await rig.connections())[0]?.command).toMatchObject({
      env: ["FILES_TOKEN"],
    });
  });

  it("asks with a card from a thread, and refuses values passed on its command line", async () => {
    const rig = load();
    const adding = rig.cli(
      ["add-command", "node", "--arg", SERVER, "--name", "Files"],
      "thr_a1",
    );
    const card = await rig.approval();
    expect(card.payload.title).toBe("Add Files and run it on bee?");
    rig.submit(card.entry.id, {
      decision: "approve",
      proposalId: card.payload.proposalId,
      digest: card.payload.digest,
    });
    expect((await adding).exitCode).toBe(0);
    const refused = await rig.cli(
      ["set-env", "files", "TOKEN", "--value", VALUE],
      "thr_a1",
    );
    expect(refused.exitCode).not.toBe(0);
    expect(JSON.stringify(refused)).not.toContain(VALUE);
    await rig.cli(["revoke", "files"]);
    const approving = rig.cli(["approve", "files"], "thr_a1");
    const again = await rig.approval();
    expect(again.payload.title).toBe("Run Files on bee?");
    rig.submit(again.entry.id, {
      decision: "decline",
      proposalId: again.payload.proposalId,
    });
    expect((await approving).exitCode).not.toBe(0);
    expect((await rig.connections())[0]?.launch?.approved).toBe(false);
  });
});
