import { describe, expect, it, vi } from "vitest";
import {
  collectLogPayloads,
  runCommand,
  setupCommandOutputTestEnvironment,
  type CommandRegistrar,
} from "../helpers/command-output-harness.js";
import { registerPluginCommands } from "../../commands/plugin.js";

const enableResponse = (
  status: string,
  statusDetail: string | null,
  offeredBy: {
    sourceId: string;
    sourceName: string;
    installedBy: "source" | "user";
  } | null = null,
) =>
  Response.json(
    {
      ...(status === "error"
        ? { ok: false, error: `plugin "boom" did not start: ${statusDetail}` }
        : { ok: true }),
      plugin: {
        id: "boom",
        source: "path:/plugins/boom",
        rootDir: "/plugins/boom",
        version: "0.0.1",
        provenance: "direct",
        publisherLabel: null,
        isOrphanedBuiltin: false,
        offeredBy,
        sourceDisplay: "path · /plugins/boom",
        sourceNotice: null,
        updateState: {},
        enabled: true,
        description: null,
        name: null,
        icon: null,
        iconUrl: null,
        status,
        statusDetail,
        handlerStats: { count: 0, totalMs: 0, maxMs: 0, errorCount: 0 },
        services: [],
        schedules: [],
        cliCommand: null,
        hasSettings: false,
        app: { hasApp: false, bundle: null },
        logoUrl: null,
        logoDarkUrl: null,
      },
    },
    { status: status === "error" ? 422 : 200 },
  );

describe("bb plugin graph", () => {
  setupCommandOutputTestEnvironment();
  it("sends IDs and JSON separately to the selected user operation", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ result: ["a"] }));
    await runCommand(
      [
        "plugin",
        "call",
        "tasks",
        "list",
        "--id",
        "p1",
        "--provider",
        "acme",
        "--input",
        '{"page":1}',
        "--json",
      ],
      (program) => registerPluginCommands(program, () => "http://server"),
    );
    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe("http://server/api/v1/plugins/services/call");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({
      contractId: "tasks",
      member: "list",
      providerId: "acme",
      id: "p1",
      input: { page: 1 },
    });
    expect(
      JSON.parse(collectLogPayloads(vi.mocked(console.log))[0] ?? ""),
    ).toEqual(["a"]);
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
  });
  it("chooses an installed owner by contract through the product SDK", async () => {
    const choice = { contractId: "tasks", pluginId: "acme" };
    vi.mocked(fetch).mockResolvedValueOnce(Response.json(choice));
    await runCommand(["plugin", "use", "tasks", "acme", "--json"], (program) =>
      registerPluginCommands(program, () => "http://server"),
    );
    expect(vi.mocked(fetch)).toHaveBeenCalledWith(
      "http://server/api/v1/plugins/services/provider",
      expect.objectContaining({ method: "PUT", body: JSON.stringify(choice) }),
    );
    expect(
      JSON.parse(collectLogPayloads(vi.mocked(console.log))[0] ?? ""),
    ).toEqual(choice);
  });
  it("filters explicit legacy dependencies by exact service key, not plugin id or entry style", async () => {
    const { plugin } = (await enableResponse("running", null).json()) as {
      plugin: Record<string, unknown>;
    };
    const context = {
      state: "active",
      requires: ["@bb/legacy", "@bb/cli"],
      missing: [],
      provides: [],
    };
    vi.mocked(fetch).mockResolvedValueOnce(
      Response.json({
        plugins: [
          {
            ...plugin,
            id: "legacy",
            context: { ...context, requires: ["provider:legacy"] },
          },
          { ...plugin, id: "old" },
          { ...plugin, id: "consumer", context },
        ],
      }),
    );
    await runCommand(["plugin", "graph", "--legacy", "--json"], (program) =>
      registerPluginCommands(program, () => "http://server"),
    );
    expect(
      JSON.parse(collectLogPayloads(vi.mocked(console.log))[0] ?? ""),
    ).toEqual({ nodes: [{ id: "consumer", ...context }] });
  });
  it.each([false, true])(
    "explains service activation without fetching configuration (JSON: %s)",
    async (json) => {
      const { plugin } = await enableResponse(
        "needs-configuration",
        "Unrelated status",
      ).json();
      const context = {
        state: "waiting",
        provides: [],
        requires: [],
        missing: [],
        waitingReason: "Waiting for setting: region",
        restartSettings: ["region", "store"],
        offers: [{ id: "tasks", version: "1.0.0", selected: false }],
      };
      vi.mocked(fetch).mockResolvedValueOnce(
        Response.json({ plugins: [{ ...plugin, context }] }),
      );
      await runCommand(
        ["plugin", "graph", ...(json ? ["--json"] : [])],
        (program) => registerPluginCommands(program, () => "http://server"),
      );
      const lines = collectLogPayloads(vi.mocked(console.log));
      if (json)
        expect(JSON.parse(lines[0] ?? "")).toEqual({
          nodes: [{ id: "boom", ...context }],
        });
      else
        expect(lines).toEqual([
          "boom (waiting)",
          "  reason: Waiting for setting: region",
          "  restart on change: region, store",
          "  offers: tasks@1.0.0",
        ]);
      expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
    },
  );
  it("shows waiting services without leaking other installed plugin fields or legacy entries", async () => {
    const { plugin } = (await enableResponse("degraded", null).json()) as {
      plugin: Record<string, unknown>;
    };
    const context = {
      state: "waiting",
      requires: ["provider:todos"],
      missing: ["provider:todos"],
      provides: [],
    };
    vi.mocked(fetch).mockResolvedValueOnce(
      Response.json({
        plugins: [
          { ...plugin, context },
          { ...plugin, id: "legacy" },
        ],
      }),
    );
    await runCommand(["plugin", "graph", "--json"], (program) =>
      registerPluginCommands(program, () => "http://server"),
    );
    expect(
      JSON.parse(collectLogPayloads(vi.mocked(console.log))[0] ?? ""),
    ).toEqual({ nodes: [{ id: "boom", ...context }] });
  });
});

describe("bb plugin enable", () => {
  setupCommandOutputTestEnvironment();

  const register: CommandRegistrar = (program) =>
    registerPluginCommands(program, () => "http://server");

  it("exits 1 with the server's load error when the enabled plugin fails to load", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(enableResponse("error", "boom"));

    await expect(
      runCommand(["plugin", "enable", "boom"], register),
    ).rejects.toThrow("process.exit:1");

    expect(collectLogPayloads(vi.mocked(console.log))).toEqual([
      "boom@0.0.1  error  (boom)",
      "  source: path:/plugins/boom",
    ]);
    expect(console.error).toHaveBeenCalledWith(
      'Error: plugin "boom" did not start: boom',
    );
  });

  it("reports ok false in JSON when the enabled plugin fails to load", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(enableResponse("error", "boom"));

    await expect(
      runCommand(["plugin", "enable", "boom", "--json"], register),
    ).rejects.toThrow("process.exit:1");

    const [payload] = collectLogPayloads(vi.mocked(console.log));
    expect(JSON.parse(payload ?? "")).toMatchObject({
      ok: false,
      error: 'plugin "boom" did not start: boom',
      plugin: { id: "boom", status: "error" },
    });
  });

  it("succeeds when safe mode holds the enabled plugin back", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      enableResponse("disabled", "held by plugin safe mode"),
    );

    await runCommand(["plugin", "enable", "boom"], register);

    expect(collectLogPayloads(vi.mocked(console.log))).toEqual([
      "boom@0.0.1  disabled  (held by plugin safe mode)",
      "  source: path:/plugins/boom",
    ]);
    expect(console.error).not.toHaveBeenCalled();
  });
});
