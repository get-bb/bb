import { Buffer } from "node:buffer";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { TERMINAL_DATA_MAX_BYTES } from "@bb/domain";
import { generateDpopPrivateJwk } from "@bb/sdk/node";
import {
  collectLogLines,
  collectLogPayloads,
  runCommand,
  setupCommandOutputTestEnvironment,
  stubServerApi,
  type CommandRegistrar,
} from "../helpers/command-output-harness.js";
import {
  registerTerminalCommands,
  resolveSendData,
} from "../../commands/terminal.js";
import { saveServerCredential } from "../../server-credentials.js";

function makeTerminalSession(overrides: Record<string, unknown> = {}) {
  return {
    id: "term-1",
    threadId: "thr-1",
    environmentId: "env-1",
    hostId: "host-1",
    title: "Terminal 1",
    initialCwd: "/tmp/workspace",
    cols: 100,
    rows: 30,
    status: "running",
    exitCode: null,
    closeReason: null,
    createdAt: 1,
    updatedAt: 1,
    lastUserInputAt: null,
    ...overrides,
  };
}

function makeHost(overrides: Record<string, unknown> = {}) {
  return {
    id: "host-1",
    name: "laptop",
    status: "connected",
    lastSeenAt: 1,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe("bb terminal command output", () => {
  setupCommandOutputTestEnvironment();

  const register: CommandRegistrar = (program) =>
    registerTerminalCommands(program, () => "http://server");

  it("resolves an explicit machine and cwd without a primary-host fallback", async () => {
    const hosts = vi.fn(async () => [makeHost()]);
    const list = vi.fn(async () => ({ sessions: [] }));
    stubServerApi({
      "v1.hosts.$get": hosts,
      "v1.terminals.$get": list,
    });

    await runCommand(
      ["terminal", "list", "--machine", "laptop", "--cwd", "/srv/app"],
      register,
    );

    expect(hosts).toHaveBeenCalledOnce();
    expect(list).toHaveBeenCalledWith({
      query: { hostId: "host-1", cwd: "/srv/app" },
    });
  });

  it("sends positional command arguments unquoted for the machine to quote", async () => {
    const create = vi.fn(async () => makeTerminalSession());
    stubServerApi({ "v1.terminals.$post": create });

    await runCommand(
      [
        "terminal",
        "create",
        "--thread",
        "thr-1",
        "--",
        "C:\\Program Files\\tool.exe",
        "hello world",
        "it's",
      ],
      register,
    );

    expect(create).toHaveBeenCalledWith({
      json: expect.objectContaining({
        start: {
          mode: "argv",
          argv: ["C:\\Program Files\\tool.exe", "hello world", "it's"],
        },
      }),
    });
  });

  it("opens a thread's terminal in the environment it names, and refuses a machine beside it", async () => {
    const create = vi.fn(async () =>
      makeTerminalSession({ environmentId: "env-made" }),
    );
    stubServerApi({ "v1.terminals.$post": create });

    await runCommand(
      ["terminal", "create", "--thread", "thr-1", "--environment", "env-made"],
      register,
    );

    expect(create).toHaveBeenCalledWith({
      json: {
        cols: 200,
        rows: 50,
        title: undefined,
        start: { mode: "shell" },
        target: {
          kind: "thread",
          threadId: "thr-1",
          environmentId: "env-made",
        },
      },
    });

    create.mockClear();
    await expect(
      runCommand(
        [
          "terminal",
          "create",
          "--thread",
          "thr-1",
          "--environment",
          "env-made",
          "--host",
          "host-1",
        ],
        register,
      ),
    ).rejects.toThrow("process.exit:1");
    expect(create).not.toHaveBeenCalled();
  });

  it.each([
    [[], "Provide exactly one terminal scope"],
    [
      ["--thread", "thr-1", "--environment", "env-1"],
      "Provide exactly one terminal scope",
    ],
    [
      ["--thread", "thr-1", "--cwd", "/tmp"],
      "--cwd can only be used with --machine or --host",
    ],
    [
      ["--machine", "laptop", "--host", "host-1"],
      "Cannot combine --machine with --host",
    ],
  ])("rejects invalid scope selectors %#", async (scopeArgs, message) => {
    const list = vi.fn(async () => ({ sessions: [] }));
    stubServerApi({ "v1.terminals.$get": list });

    await expect(
      runCommand(["terminal", "list", ...scopeArgs], register),
    ).rejects.toThrow("process.exit:1");
    expect(collectLogLines(vi.mocked(console.error)).join("\n")).toContain(
      message,
    );
    expect(list).not.toHaveBeenCalled();
  });

  it("rejects unknown selectors instead of accepting and ignoring them", async () => {
    const create = vi.fn(async () => makeTerminalSession());
    stubServerApi({ "v1.terminals.$post": create });

    await expect(
      runCommand(
        ["terminal", "create", "--thread", "thr-1", "--project", "proj-1"],
        register,
      ),
    ).rejects.toThrow("process.exit:1");

    expect(create).not.toHaveBeenCalled();
  });

  it("rejects a wrong machine name before any terminal request", async () => {
    const hosts = vi.fn(async () => [makeHost()]);
    const list = vi.fn(async () => ({ sessions: [] }));
    stubServerApi({
      "v1.hosts.$get": hosts,
      "v1.terminals.$get": list,
    });

    await expect(
      runCommand(["terminal", "list", "--machine", "wrong-host"], register),
    ).rejects.toThrow("process.exit:1");

    expect(collectLogLines(vi.mocked(console.error)).join("\n")).toContain(
      "Machine 'wrong-host' was not found",
    );
    expect(list).not.toHaveBeenCalled();
  });

  it("surfaces an offline selected machine without retrying another host", async () => {
    const hosts = vi.fn(async () => [makeHost()]);
    const create = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            code: "host_disconnected",
            message: "Selected host is offline",
          }),
          {
            status: 502,
            headers: { "content-type": "application/json" },
          },
        ),
    );
    stubServerApi({
      "v1.hosts.$get": hosts,
      "v1.terminals.$post": create,
    });

    await expect(
      runCommand(["terminal", "create", "--machine", "laptop"], register),
    ).rejects.toThrow("process.exit:1");

    expect(collectLogLines(vi.mocked(console.error)).join("\n")).toContain(
      "Selected host is offline",
    );
    expect(create).toHaveBeenCalledOnce();
  });

  it("routes inspection and mutations by terminal ID only", async () => {
    const get = vi.fn(async () => makeTerminalSession());
    const rename = vi.fn(async () =>
      makeTerminalSession({ title: "Dev server" }),
    );
    const send = vi.fn(async () => makeTerminalSession({ lastUserInputAt: 2 }));
    const resize = vi.fn(async () =>
      makeTerminalSession({ cols: 120, rows: 40 }),
    );
    const close = vi.fn(async () =>
      makeTerminalSession({ status: "exited", closeReason: "user" }),
    );
    stubServerApi({
      "v1.terminals.:terminalId.$get": get,
      "v1.terminals.:terminalId.$patch": rename,
      "v1.terminals.:terminalId.input.$post": send,
      "v1.terminals.:terminalId.resize.$post": resize,
      "v1.terminals.:terminalId.close.$post": close,
    });

    await runCommand(["terminal", "show", "term-1", "--json"], register);
    await runCommand(["terminal", "rename", "term-1", "Dev server"], register);
    await runCommand(
      ["terminal", "send", "term-1", "--text", "echo hi", "--enter"],
      register,
    );
    await runCommand(
      ["terminal", "resize", "term-1", "--cols", "120", "--rows", "40"],
      register,
    );
    await runCommand(["terminal", "close", "term-1"], register);

    expect(get).toHaveBeenCalledWith({ param: { terminalId: "term-1" } });
    expect(rename).toHaveBeenCalledWith({
      param: { terminalId: "term-1" },
      json: { title: "Dev server" },
    });
    expect(send).toHaveBeenCalledWith({
      param: { terminalId: "term-1" },
      json: {
        dataBase64: Buffer.from("echo hi\r", "utf8").toString("base64"),
      },
    });
    expect(resize).toHaveBeenCalledWith({
      param: { terminalId: "term-1" },
      json: { cols: 120, rows: 40 },
    });
    expect(close).toHaveBeenCalledWith({
      param: { terminalId: "term-1" },
      json: { mode: "force", reason: "user" },
    });
  });

  it("bb terminal close --if-clean fails when the terminal is left open", async () => {
    const close = vi.fn(async () =>
      makeTerminalSession({ status: "running", lastUserInputAt: 2 }),
    );
    stubServerApi({ "v1.terminals.:terminalId.close.$post": close });

    await expect(
      runCommand(["terminal", "close", "term-1", "--if-clean"], register),
    ).rejects.toThrow("process.exit:1");

    expect(close).toHaveBeenCalledWith({
      param: { terminalId: "term-1" },
      json: { mode: "if-clean", reason: "user" },
    });
    expect(console.log).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(
      "Error: Terminal term-1 was left open because it received user input",
    );
  });

  it("preserves arbitrary stdin bytes and presses Enter with a carriage return", async () => {
    const input = Buffer.from([0xff, 0xfe, 0x00, 0x80]);

    const result = await resolveSendData(
      { enter: true, stdin: true },
      Readable.from([input]),
    );

    expect(result).toEqual(Buffer.concat([input, Buffer.from("\r")]));
  });

  it("splits large input into sequential requests at the wire byte limit", async () => {
    const send = vi.fn(
      async (_request: {
        json: { dataBase64: string };
        param: { terminalId: string };
      }) => makeTerminalSession(),
    );
    stubServerApi({ "v1.terminals.:terminalId.input.$post": send });
    const text = `${"a".repeat(TERMINAL_DATA_MAX_BYTES - 1)}🙂tail`;

    await runCommand(
      ["terminal", "send", "term-1", "--text", text, "--json"],
      register,
    );

    const sentBytes = Buffer.concat(
      send.mock.calls.map(([request]) =>
        Buffer.from(request.json.dataBase64, "base64"),
      ),
    );
    expect(send).toHaveBeenCalledTimes(2);
    expect(
      send.mock.calls.every(
        ([request]) =>
          Buffer.from(request.json.dataBase64, "base64").byteLength <=
          TERMINAL_DATA_MAX_BYTES,
      ),
    ).toBe(true);
    expect(sentBytes.toString("utf8")).toBe(text);
  });

  function outputResponse(args: {
    exitCode?: number | null;
    nextSeq: number;
    status?: string;
    text: string;
  }) {
    return {
      chunks:
        args.text.length === 0
          ? []
          : [
              {
                seq: args.nextSeq - 1,
                dataBase64: Buffer.from(args.text, "utf8").toString("base64"),
              },
            ],
      nextSeq: args.nextSeq,
      truncated: false,
      status: args.status ?? "running",
      exitCode: args.exitCode ?? null,
      closeReason: args.status === "exited" ? "process-exit" : null,
    };
  }

  it("prints a finished terminal's output and says how it exited", async () => {
    const write = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    stubServerApi({
      "v1.terminals.:terminalId.output.$get": vi.fn(async () =>
        outputResponse({
          exitCode: 2,
          nextSeq: 1,
          status: "exited",
          text: "build failed\n",
        }),
      ),
    });

    await runCommand(
      ["terminal", "output", "term-1", "--thread", "thr-1"],
      register,
    );

    expect(write).toHaveBeenCalledWith(Buffer.from("build failed\n", "utf8"));
    expect(collectLogLines(vi.mocked(console.error))).toEqual([
      "Terminal term-1 exited with code 2",
    ]);
  });

  it("prints output without colors or progress redraws with --plain", async () => {
    const write = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    stubServerApi({
      "v1.terminals.:terminalId.output.$get": vi.fn(async () =>
        outputResponse({
          nextSeq: 1,
          text: "\u001b[1mLocal\u001b[22m: http://localhost:5173/\r\n 10%\r 99%\r100%\r\n",
        }),
      ),
    });

    await runCommand(["terminal", "output", "term-1", "--plain"], register);

    expect(write).toHaveBeenCalledWith("Local: http://localhost:5173/\n100%\n");
  });

  it("fills in this thread when terminal list has no scope", async () => {
    vi.stubEnv("BB_THREAD_ID", "thr_current");

    await expect(
      runCommand(["terminal", "list", "--json"], register),
    ).rejects.toThrow("process.exit:1");

    expect(collectLogLines(vi.mocked(console.error))).toEqual([
      "Error: Provide exactly one terminal scope: --thread, --environment, or --machine/--host.",
      "For this thread's terminals add --thread thr_current.",
    ]);
    expect(
      JSON.parse(collectLogPayloads(vi.mocked(console.log)).at(-1) ?? "{}"),
    ).toEqual({
      ok: false,
      error: {
        code: "missing_required",
        message:
          "Provide exactly one terminal scope: --thread, --environment, or --machine/--host.",
        hint: "For this thread's terminals add --thread thr_current.",
      },
    });
  });

  it("says that the sign-in expired when attach cannot renew it", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "bb-cli-attach-"));
    vi.stubEnv("BB_DATA_DIR", dataDir);
    try {
      saveServerCredential("http://server", {
        privateJwk: generateDpopPrivateJwk(),
        accessToken: "bbt_expired",
        accessTokenExpiresAt: Date.now() - 1,
        credentialId: "acc_1",
        label: "bb CLI",
      });
      vi.mocked(fetch).mockResolvedValue(
        Response.json({ code: "unauthenticated" }, { status: 401 }),
      );

      await expect(
        runCommand(["terminal", "attach", "term-1"], register),
      ).rejects.toThrow("process.exit:1");

      expect(vi.mocked(console.error).mock.calls.flat().join("\n")).toContain(
        "This CLI's sign-in to http://server was revoked or expired. Run `bb access login --code <code>` again.",
      );
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("keeps stdout empty for a failure that was not asked for as JSON", async () => {
    await expect(runCommand(["terminal", "list"], register)).rejects.toThrow(
      "process.exit:1",
    );
    expect(collectLogPayloads(vi.mocked(console.log))).toEqual([]);
  });
});
