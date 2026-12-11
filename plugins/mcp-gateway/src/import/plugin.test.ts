import { experimental_BbHttpError } from "@get-bb/plugin-sdk";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import plugin, { EXPERIMENT_KEY } from "../server.js";
import { importScanSchema } from "./contract.js";
import { importRpcMethods } from "./plugin.js";

it("scans the machine the command runs on, even from a thread without an environment, and never guesses the server's", async () => {
  const { bb, harness } = createFakePluginHost({
    pluginId: "bb--mcp-gateway",
    experiments: [EXPERIMENT_KEY],
  });
  const server = { id: "host_srv", name: "Server", status: "connected" };
  const invoker = { id: "host_inv", name: "Laptop", status: "connected" };
  harness.sdk.stub("system.config", () => ({ primaryHostId: server.id }));
  harness.sdk.stub("hosts.list", () => [server, invoker]);
  harness.sdk.stub("hosts.get", (raw: unknown) =>
    z.object({ hostId: z.string() }).parse(raw).hostId === invoker.id
      ? invoker
      : server,
  );
  harness.sdk.stub("hosts.directory", () => ({ directory: "/fake-home" }));
  harness.sdk.stub("threads.get", () => ({ environmentId: null }));
  harness.sdk.stub("files.read", () => {
    throw new experimental_BbHttpError({
      code: null,
      status: 404,
      message: "not found",
      body: null,
    });
  });
  try {
    plugin(bb);
    const scanned = await harness.behavior.runCli(["import", "--json"], {
      threadId: "thr_hostless",
      experimental_hostId: invoker.id,
      cwd: "/w",
    });
    expect(scanned.exitCode, scanned.stderr).toBe(0);
    expect(
      new Set(
        harness.sdk
          .callsTo("files.read")
          .map(
            (call) => z.object({ hostId: z.string() }).parse(call[0]).hostId,
          ),
      ),
    ).toEqual(new Set([invoker.id]));
    const unknown = await harness.behavior.runCli(["import"], {
      threadId: "thr_hostless",
    });
    expect(unknown.exitCode).not.toBe(0);
    expect(unknown.stderr).toContain("pass --machine <machine>");
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("lists on the chosen machine, re-reads approved keys and imports without a probe, a file write or a copied credential", async () => {
  const { bb, harness } = createFakePluginHost({
    pluginId: "bb--mcp-gateway",
    experiments: [EXPERIMENT_KEY],
  });
  const primary = { id: "remote", name: "Test machine", status: "connected" };
  const scope = { hostId: primary.id, projectPath: "/project" };
  harness.sdk.stub("system.config", () => ({ primaryHostId: primary.id }));
  harness.sdk.stub("hosts.list", () => [
    { ...primary, id: "other", name: "Other" },
    primary,
  ]);
  harness.sdk.stub("hosts.get", () => primary);
  harness.sdk.stub("hosts.directory", () => ({ directory: "/fake-home" }));
  const data = {
    mcpServers: {
      first: {
        type: "http",
        url: "https://one.test/mcp",
        headers: { "X-Key": "marker-private" },
      },
      second: { url: "https://two.test/mcp" },
      alias: { url: "https://one.test/mcp" },
      local: { command: "do-not-run", env: { A: "marker-private" } },
    },
  };
  harness.sdk.stub("files.read", (raw: unknown) => {
    const target = z
      .object({ hostId: z.literal(primary.id), path: z.string() })
      .parse(raw);
    if (target.path === "/project/.mcp.json")
      return { contentEncoding: "utf8", content: JSON.stringify(data) };
    throw new experimental_BbHttpError({
      code: null,
      status: 404,
      message: "not found",
      body: null,
    });
  });
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("No upstream requests during import"));
  try {
    plugin(bb);
    const scan = importScanSchema.parse(
      await harness.behavior.callRpc("imports.scan", scope),
    );
    expect(scan.unreadable).toEqual([]);
    const keys = scan.found.map((e) => e.key);
    const cli = (...argv: string[]) =>
      harness.behavior.runCli(
        ["import", "--project-path", "/project", ...argv],
        { experimental_hostId: primary.id },
      );
    const listing = await cli("--machine", "Test machine", "--json");
    expect(listing.exitCode, listing.stderr).toBe(0);
    expect(importScanSchema.parse(JSON.parse(listing.stdout ?? ""))).toEqual(
      scan,
    );
    const applied = await cli(
      "--apply",
      keys[0]!,
      keys[1]!,
      keys[2]!,
      "--off",
      "--home",
      "project",
      "--json",
    );
    expect(applied.exitCode, applied.stderr).toBe(0);
    const result = importRpcMethods["imports.apply"].output.parse(
      JSON.parse(applied.stdout ?? ""),
    );
    expect(result.added).toHaveLength(2);
    expect(result.added[0]).toMatchObject({
      connection: {
        name: "first",
        slug: "first",
        homeProjectId: "project",
        enabled: false,
        headerNames: [],
        createdBy: "user",
        importedFrom: {
          hostId: primary.id,
          agent: "Claude Code",
          path: "/project/.mcp.json",
          name: "first",
        },
      },
      needsValues: ["X-Key"],
    });
    expect(result.skipped).toEqual([
      { key: keys[2], reason: "Already connected." },
    ]);
    const reference = { connection: "first" };
    expect(
      (
        await harness.behavior.runCli([
          "import",
          "--needs-values",
          "first",
          "--json",
        ])
      ).stdout,
    ).toContain("X-Key");
    expect(
      await harness.behavior.callRpc("imports.needsValues", reference),
    ).toEqual(["X-Key"]);
    expect(
      await harness.behavior.callRpc("imports.apply", { ...scope, keys }),
    ).toMatchObject({ added: [], skipped: expect.any(Array) });
    await expect(
      harness.behavior.callRpc("imports.apply", {
        ...scope,
        keys,
        url: "https://injected.test/",
      }),
    ).rejects.toThrow();
    expect((await cli("--all")).stdout).toContain("Imported 0.");
    expect(harness.sdk.callsTo("files.write")).toEqual([]);
    expect(harness.sdk.callsTo("hosts.directory")).toContainEqual([
      { hostId: "remote" },
    ]);
    expect(fetch).not.toHaveBeenCalled();
    const shown = JSON.stringify([
      scan,
      listing,
      applied,
      harness.inspection.logEntries,
      harness.inspection.realtimeSignals,
    ]);
    expect(shown).not.toContain("marker-private");
    await harness.behavior.callRpc("connections.update", {
      ...reference,
      update: { headers: { "x-key": "new-private" } },
    });
    expect(
      await harness.behavior.callRpc("imports.needsValues", reference),
    ).toEqual([]);
  } finally {
    fetch.mockRestore();
    await harness.lifecycle.dispose();
  }
});
