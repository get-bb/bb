import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { Host } from "@bb/domain";
import {
  collectLogPayloads,
  runCommand,
  setupCommandOutputTestEnvironment,
  stubServerApi,
} from "../helpers/command-output-harness.js";
import type { CommandRegistrar } from "../helpers/command-output-harness.js";
import {
  parseMachineKindOption,
  parseOfflineWarningOption,
  registerMachineCommands,
  resolveMachineId,
} from "../../commands/machine.js";

const hosts: Host[] = [
  {
    id: "host-primary",
    name: "workstation",
    type: "persistent",
    status: "connected",
    machineProviderId: null,
    ownerThreadId: null,
    kind: null,
    os: null,
    model: null,
    detectedKind: null,
    kindOverride: null,
    notifyWhenOffline: null,
    warnWhenOffline: true,
    lifecycle: {
      phase: "active",
      suspendedAt: null,
      message: null,
      pendingLog: "",
      teardown: null,
    },
    maxPermissionMode: "full",
    lastSeenAt: 1_700_000_000_000,
    route: null,
    lastRejectedProtocolVersion: null,
    createdAt: 1,
    updatedAt: 2,
  },
  {
    id: "host-remote",
    name: "laptop",
    type: "persistent",
    status: "disconnected",
    machineProviderId: "ssh",
    ownerThreadId: null,
    kind: null,
    os: null,
    model: null,
    detectedKind: null,
    kindOverride: null,
    notifyWhenOffline: null,
    warnWhenOffline: true,
    lifecycle: {
      phase: "active",
      suspendedAt: null,
      message: null,
      pendingLog: "",
      teardown: null,
    },
    maxPermissionMode: "full",
    lastSeenAt: null,
    route: null,
    lastRejectedProtocolVersion: null,
    createdAt: 1,
    updatedAt: 2,
  },
];

const creating: Host = {
  ...hosts[1]!,
  lifecycle: {
    ...hosts[1]!.lifecycle,
    phase: "creating",
    message: "Creating SSH machine…",
  },
};

describe("bb machine command output", () => {
  setupCommandOutputTestEnvironment();

  const register: CommandRegistrar = (program) =>
    registerMachineCommands(program, () => "http://server");

  it("sets a machine's type and offline warning", async () => {
    const patch = vi.fn(async () => ({
      ...hosts[1]!,
      kind: "server" as const,
      kindOverride: "server" as const,
      notifyWhenOffline: false,
      warnWhenOffline: false,
    }));
    stubServerApi({
      "v1.hosts.$get": vi.fn(async () => hosts),
      "v1.hosts.:id.$patch": patch,
    });
    await runCommand(
      [
        "machine",
        "set",
        "laptop",
        "--kind",
        "server",
        "--warn-when-offline",
        "off",
      ],
      register,
    );
    expect(patch).toHaveBeenCalledWith({
      param: { id: "host-remote" },
      json: { kindOverride: "server", notifyWhenOffline: false },
    });
    expect(collectLogPayloads(vi.mocked(console.log))).toEqual([
      "Machine host-remote: type server (set), warn when offline off (set)",
    ]);
  });

  it("goes back to the detected type and default warning", async () => {
    const patch = vi.fn(async () => hosts[1]!);
    stubServerApi({
      "v1.hosts.$get": vi.fn(async () => hosts),
      "v1.hosts.:id.$patch": patch,
    });
    await runCommand(
      [
        "machine",
        "set",
        "laptop",
        "--kind",
        "detected",
        "--warn-when-offline",
        "default",
      ],
      register,
    );
    expect(patch).toHaveBeenCalledWith({
      param: { id: "host-remote" },
      json: { kindOverride: null, notifyWhenOffline: null },
    });
  });

  it("polls the creating host until it becomes active", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const get = vi.fn(async () => hosts[1]);
    stubServerApi({
      "v1.hosts.$post": vi.fn(async () => creating),
      "v1.hosts.:id.enrollment-command.$get": vi.fn(async () => null),
      "v1.hosts.:id.$get": get,
    });
    const command = runCommand(
      ["machine", "create", "--provider", "ssh"],
      register,
    );
    await vi.runAllTimersAsync();
    await command;
    expect(get).toHaveBeenCalledOnce();
    expect(collectLogPayloads(vi.mocked(console.log))).toEqual([
      "Machine laptop created",
    ]);
  });

  it("prints the host from --no-wait without polling", async () => {
    const get = vi.fn(async () => hosts[1]);
    stubServerApi({
      "v1.hosts.$post": vi.fn(async () => creating),
      "v1.hosts.:id.$get": get,
    });
    await runCommand(
      ["machine", "create", "--provider", "ssh", "--no-wait", "--json"],
      register,
    );
    expect(get).not.toHaveBeenCalled();
    expect(JSON.parse(collectLogPayloads(vi.mocked(console.log))[0])).toEqual({
      ...creating,
      enrollment: null,
    });
  });

  it("includes the manual enrollment command in --no-wait --json once the server has it", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const manualCreating: Host = { ...creating, machineProviderId: "manual" };
    const enrollmentCommand = {
      command: "curl -fsSL https://machine.example/install.sh | sh",
      windowsCommand: "irm https://machine.example/install.ps1 | iex",
      expiresAt: 1_700_000_900_000,
    };
    const enrollment = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValue(enrollmentCommand);
    const get = vi.fn(async () => manualCreating);
    stubServerApi({
      "v1.hosts.$post": vi.fn(async () => manualCreating),
      "v1.hosts.:id.enrollment-command.$get": enrollment,
      "v1.hosts.:id.$get": get,
    });
    const running = runCommand(
      ["machine", "create", "--provider", "manual", "--no-wait", "--json"],
      register,
    );
    await vi.runAllTimersAsync();
    await running;
    expect(enrollment).toHaveBeenCalledTimes(2);
    expect(JSON.parse(collectLogPayloads(vi.mocked(console.log))[0])).toEqual({
      ...manualCreating,
      enrollment: enrollmentCommand,
    });
    expect(vi.mocked(console.error)).not.toHaveBeenCalled();
  });

  it("fails --no-wait --json when manual creation ends before an enrollment command", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const manualCreating: Host = { ...creating, machineProviderId: "manual" };
    stubServerApi({
      "v1.hosts.$post": vi.fn(async () => manualCreating),
      "v1.hosts.:id.enrollment-command.$get": vi.fn(async () => null),
      "v1.hosts.:id.$get": vi.fn(async () => ({
        ...manualCreating,
        lifecycle: {
          ...manualCreating.lifecycle,
          phase: "removing" as const,
          message: "Sign in to your bb account to use bb connect",
        },
      })),
    });
    const running = runCommand(
      ["machine", "create", "--provider", "manual", "--no-wait", "--json"],
      register,
    );
    const failed = expect(running).rejects.toThrow("process.exit:1");
    await vi.runAllTimersAsync();
    await failed;
    expect(collectLogPayloads(vi.mocked(console.log)).join("\n")).toContain(
      "Sign in to your bb account to use bb connect",
    );
  });

  it("prints a reconnect command and waits for the same host", async () => {
    const reconnect = vi.fn(async () => ({
      command: "curl -fsSL reconnect | sh",
      expiresAt: Date.now() + 60_000,
      hostId: "host-remote",
    }));
    const get = vi.fn(async () => ({
      ...hosts[1]!,
      status: "connected" as const,
    }));
    stubServerApi({
      "v1.hosts.$get": vi.fn(async () => hosts),
      "v1.hosts.:id.reconnect-commands.$post": reconnect,
      "v1.hosts.:id.$get": get,
    });
    await runCommand(["machine", "reconnect", "laptop"], register);
    expect(reconnect).toHaveBeenCalledOnce();
    expect(get).toHaveBeenCalledOnce();
    expect(collectLogPayloads(vi.mocked(console.log))).toEqual([
      "Machine host-remote keeps its host ID. Run this command on the machine within 15 minutes:",
      "",
      "curl -fsSL reconnect | sh",
      "Machine host-remote reconnected successfully.",
    ]);
  });

  it("prints the manual enrollment command while following", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const command = "curl -fsSL https://machine.example/install.sh | sh";
    stubServerApi({
      "v1.hosts.$post": vi.fn(async () => creating),
      "v1.hosts.:id.enrollment-command.$get": vi.fn(async () => ({
        command,
        windowsCommand: "irm https://machine.example/install.ps1 | iex",
        expiresAt: Date.now() + 60_000,
      })),
      "v1.hosts.:id.$get": vi.fn(async () => hosts[1]),
    });
    const running = runCommand(
      ["machine", "create", "--provider", "manual"],
      register,
    );
    await vi.runAllTimersAsync();
    await running;
    expect(collectLogPayloads(vi.mocked(console.error))).toContain(command);
  });

  it("waits for delayed manual enrollment readiness and prints the command once", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const command = "curl -fsSL https://machine.example/install.sh | sh";
    const enrollment = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValue({
        command,
        windowsCommand: "irm https://machine.example/install.ps1 | iex",
        expiresAt: Date.now() + 60_000,
      });
    const get = vi
      .fn()
      .mockResolvedValueOnce(creating)
      .mockResolvedValueOnce(creating)
      .mockResolvedValue(hosts[1]);
    stubServerApi({
      "v1.hosts.$post": vi.fn(async () => creating),
      "v1.hosts.:id.enrollment-command.$get": enrollment,
      "v1.hosts.:id.$get": get,
    });
    const running = runCommand(
      ["machine", "create", "--provider", "manual"],
      register,
    );
    await vi.runAllTimersAsync();
    await running;
    expect(
      collectLogPayloads(vi.mocked(console.error)).filter(
        (value) => value === command,
      ),
    ).toEqual([command]);
    expect(enrollment).toHaveBeenCalledTimes(2);
  });

  it("rejects malformed JSON without submitting inputs", async () => {
    const create = vi.fn(async () => creating);
    stubServerApi({ "v1.hosts.$post": create });
    await expect(
      runCommand(
        [
          "machine",
          "create",
          "--provider",
          "ssh",
          "--inputs",
          '{"credential":"secret"',
        ],
        register,
      ),
    ).rejects.toThrow("process.exit:1");
    expect(create).not.toHaveBeenCalled();
  });

  it("aborts the create request on SIGINT", async () => {
    const create = vi.fn(
      async (_request: object, options: { init: { signal: AbortSignal } }) => {
        process.emit("SIGINT");
        expect(options.init.signal.aborted).toBe(true);
        throw new Error("aborted");
      },
    );
    stubServerApi({ "v1.hosts.$post": create });
    await expect(
      runCommand(["machine", "create", "--provider", "ssh"], register),
    ).rejects.toThrow("process.exit:130");
    expect(collectLogPayloads(vi.mocked(console.error))).toEqual([
      "Error: Stopped following; creation continues. Use bb machine remove <host-id> to cancel.",
    ]);
  });

  it.each(["list", "show", "remove"] as const)(
    "can %s a machine before its first enrollment",
    async (command) => {
      const pending = { ...creating, id: "host-pending", name: "pending" };
      const get = vi.fn(async () => pending);
      const remove = vi.fn(async () => ({
        ok: true as const,
        progress: "complete" as const,
        warnings: [],
      }));
      stubServerApi({
        "v1.hosts.$get": vi.fn(
          async ({ query }: { query: { includeCreating?: string } }) =>
            query.includeCreating === "true" ? [...hosts, pending] : hosts,
        ),
        "v1.hosts.:id.$get": get,
        "v1.hosts.:id.$delete": remove,
      });

      await runCommand(
        command === "list"
          ? ["machine", "list", "--json"]
          : command === "show"
            ? ["machine", "show", pending.id, "--json"]
            : ["machine", "remove", pending.name, "--yes"],
        register,
      );

      if (command === "remove") {
        expect(remove).toHaveBeenCalledWith({
          param: { id: pending.id },
          query: {},
        });
      } else {
        expect(
          JSON.parse(String(vi.mocked(console.log).mock.calls[0]?.[0])),
        ).toEqual(command === "list" ? [...hosts, pending] : pending);
        if (command === "show")
          expect(get).toHaveBeenCalledWith({ param: { id: pending.id } });
      }
    },
  );

  it("bb machine list marks the server machine in the table", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1_700_000_120_000);
    stubServerApi({
      "v1.hosts.$get": vi.fn(async () => [
        hosts[0],
        {
          ...hosts[1],
          status: "connected",
          kind: "laptop",
          os: {
            family: "macos",
            id: null,
            idLike: [],
            name: "macOS",
            version: "26.6.2",
          },
          lastSeenAt: 1_700_000_060_000,
          route: {
            providerId: "local-network",
            kind: "local-network",
            displayName: "Local network",
          },
        },
      ]),
      "v1.system.config.$get": vi.fn(async () => ({
        primaryHostId: "host-primary",
      })),
    });

    await runCommand(["machine", "list"], register);

    expect(collectLogPayloads(vi.mocked(console.log))).toEqual([
      "",
      "Name         Role    ID            Type        Kind    OS            Status     Route          Provider       Last seen\n-----------  ------  ------------  ----------  ------  ------------  ---------  -------------  -------------  ---------\nworkstation  server  host-primary  persistent                        connected                 user-enrolled  2m ago\n-----------  ------  ------------  ----------  ------  ------------  ---------  -------------  -------------  ---------\nlaptop               host-remote   persistent  laptop  macOS 26.6.2  connected  Local network  ssh            1m ago",
      "",
    ]);
  });

  it("hides disposable sandboxes from bb machine list until --all", async () => {
    const sandbox: Host = {
      ...hosts[0]!,
      id: "host-sandbox",
      name: "sandbox",
      type: "ephemeral",
      machineProviderId: "modal-sandbox",
    };
    const list = vi.fn(async ({ query }: { query: { type?: string } }) =>
      [...hosts, sandbox].filter(
        (host) => query.type === undefined || host.type === query.type,
      ),
    );
    stubServerApi({ "v1.hosts.$get": list });

    await runCommand(["machine", "list", "--json"], register);
    expect(list).toHaveBeenLastCalledWith({
      query: { includeCreating: "true", type: "persistent" },
    });
    expect(
      JSON.parse(String(vi.mocked(console.log).mock.calls[0]?.[0])),
    ).toEqual(hosts);

    vi.mocked(console.log).mockClear();
    await runCommand(["machine", "list", "--all", "--json"], register);
    expect(list).toHaveBeenLastCalledWith({
      query: { includeCreating: "true" },
    });
    expect(
      JSON.parse(String(vi.mocked(console.log).mock.calls[0]?.[0])),
    ).toEqual([...hosts, sandbox]);
  });

  it("polls the host phase before reporting lifecycle completion", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const suspend = vi.fn(async () => ({
      ...hosts[1]!,
      lifecycle: { ...hosts[1]!.lifecycle, phase: "suspending" as const },
    }));
    const get = vi.fn(async () => ({
      ...hosts[1]!,
      lifecycle: { ...hosts[1]!.lifecycle, phase: "suspended" as const },
    }));
    stubServerApi({
      "v1.hosts.$get": vi.fn(async () => hosts),
      "v1.hosts.:id.$get": get,
      "v1.hosts.:id.suspend.$post": suspend,
    });

    const command = runCommand(["machine", "suspend", "laptop"], register);
    await vi.waitFor(() => expect(suspend).toHaveBeenCalledOnce());
    expect(collectLogPayloads(vi.mocked(console.log))).toEqual([]);
    await vi.advanceTimersByTimeAsync(500);
    await command;

    expect(get).toHaveBeenCalledWith({ param: { id: "host-remote" } });
    expect(collectLogPayloads(vi.mocked(console.log))).toEqual([
      "Machine host-remote suspended",
    ]);
  });

  it("bb machine provider-cli install exits non-zero when the install fails", async () => {
    const job = {
      id: "job_1",
      hostId: "host-primary",
      provider: "codex",
      actionKind: "install",
      startedAt: 1,
    };
    const events = [
      { type: "started", provider: "codex", command: "npm i -g codex" },
      { type: "error", provider: "codex", message: "npm exited with 1" },
    ];
    stubServerApi({
      "v1.hosts.$get": vi.fn(async () => hosts),
      "v1.hosts.:id.provider-clis.install-jobs.$post": vi.fn(async () => ({
        job: { ...job, state: "running" },
      })),
      "v1.hosts.:id.provider-clis.install-jobs.:jobId.$get": vi.fn(
        async () => ({
          job: { ...job, state: "completed", finishedAt: 2, events },
        }),
      ),
    });

    await expect(
      runCommand(
        [
          "machine",
          "provider-cli",
          "install",
          "workstation",
          "codex",
          "--json",
        ],
        register,
      ),
    ).rejects.toThrow("process.exit:1");

    expect(
      JSON.parse(String(vi.mocked(console.log).mock.calls[0]?.[0])),
    ).toEqual(events);
    expect(console.error).toHaveBeenCalledWith("Error: npm exited with 1");
  });

  it("bb machine remove reports a removal that is still in progress", async () => {
    stubServerApi({
      "v1.hosts.$get": vi.fn(async () => hosts),
      "v1.hosts.:id.$delete": vi.fn(async () => ({
        ok: true as const,
        progress: "in-progress" as const,
        warnings: [],
      })),
    });

    await runCommand(["machine", "remove", "laptop", "--yes"], register);

    expect(collectLogPayloads(vi.mocked(console.log))).toEqual([
      "Machine host-remote is still being removed; check progress with bb machine show host-remote",
    ]);
  });

  it("bb machine remove --force skips cleanup for a stranded machine", async () => {
    const remove = vi.fn(async () => ({
      ok: true as const,
      progress: "complete" as const,
      warnings: [],
    }));
    stubServerApi({
      "v1.hosts.$get": vi.fn(async () => hosts),
      "v1.hosts.:id.$delete": remove,
    });

    await runCommand(
      ["machine", "remove", "laptop", "--force", "--yes"],
      register,
    );

    expect(remove).toHaveBeenCalledWith({
      param: { id: "host-remote" },
      query: { force: "true" },
    });
    expect(collectLogPayloads(vi.mocked(console.log))).toEqual([
      "Machine host-remote removed",
    ]);
  });
});

describe("machine selection", () => {
  it("resolves an ID before names", () => {
    expect(resolveMachineId(hosts, "host-primary")).toBe("host-primary");
  });

  it("lists matching IDs for an ambiguous name", () => {
    expect(() =>
      resolveMachineId(
        [...hosts, { ...hosts[0], id: "host-other" }],
        "workstation",
      ),
    ).toThrow(
      "Machine name 'workstation' is ambiguous. Matches: workstation (host-primary), workstation (host-other).",
    );
  });

  it("counts other threads' sandboxes instead of listing them for an unknown selector", () => {
    vi.stubEnv("BB_THREAD_ID", "thr_mine");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const sandbox = (id: string, ownerThreadId: string | null): Host => ({
      ...hosts[0],
      id,
      name: id,
      type: "ephemeral",
      ownerThreadId,
    });
    const all = [
      hosts[0],
      sandbox("mine", "thr_mine"),
      sandbox("other-1", "thr_other"),
      sandbox("other-2", null),
    ];
    expect(() => resolveMachineId(all, "desktop")).toThrow(
      "Machine 'desktop' was not found. Available machines: workstation (host-primary), mine (mine). Not listed: 2 sandboxes; run `bb machine list --all` to see every machine.",
    );
    expect(resolveMachineId(all, "other-1")).toBe("other-1");
  });

  it("lists available machines for an unknown selector", () => {
    expect(() => resolveMachineId(hosts, "desktop")).toThrow(
      "Machine 'desktop' was not found. Available machines: workstation (host-primary), laptop (host-remote).",
    );
  });
});

describe("machine set options", () => {
  it("rejects unknown values", () => {
    expect(() => parseMachineKindOption("phone")).toThrow(
      "--kind must be one of laptop, desktop, server, cloud or detected, not 'phone'.",
    );
    expect(() => parseOfflineWarningOption("yes")).toThrow(
      "--warn-when-offline must be on, off or default, not 'yes'.",
    );
  });
});
