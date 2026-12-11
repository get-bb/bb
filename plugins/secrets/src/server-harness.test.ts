import { describe, expect, it, vi } from "vitest";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import plugin from "./server.js";

describe("secrets plugin server", () => {
  it("requests multiple values once and writes them without returning them", async () => {
    let writtenContent = "";
    const host = createFakePluginHost({
      pluginId: "secrets",
      sdk: {
        threads: {
          async get() {
            return { environmentId: "env-test" };
          },
        },
        environments: {
          async get() {
            return { hostId: "host-test" };
          },
        },
        hosts: {
          async list() {
            return [{ id: "host-test", name: "test-host" }];
          },
        },
        files: {
          async read() {
            return {
              content: "OTHER=value\nAPI_KEY=old\n",
              contentEncoding: "utf8",
              sha256: "before",
            };
          },
          async write(args) {
            writtenContent = args.content;
            return { outcome: "written", sha256: "after", sizeBytes: 1 };
          },
        },
      },
    });
    plugin(host.bb as unknown as Parameters<typeof plugin>[0]);

    const command = host.harness.runCli(
      [
        "request",
        "API_KEY",
        "TOKEN",
        "--write-env",
        ".env.local",
        "--purpose",
        "Configure the app",
        "--describe",
        "API_KEY",
        "Primary API key",
      ],
      { threadId: "thr-test", cwd: "/outside/workspace/plugin" },
    );
    await vi.waitFor(() =>
      expect(host.harness.pendingInteractions).toHaveLength(1),
    );
    const pending = host.harness.pendingInteractions[0]!;
    expect(pending.title).toBe("Add secrets");
    expect(pending.payload).toMatchObject({
      purpose: "Configure the app",
      destination: {
        kind: "dotenv",
        path: "/outside/workspace/plugin/.env.local",
        machine: "test-host",
      },
      fields: [{ name: "API_KEY" }, { name: "TOKEN" }],
    });
    host.harness.submitInteraction(pending.id, {
      values: { API_KEY: "secret-one", TOKEN: "secret-two" },
    });

    const result = await command;
    expect(result.exitCode).toBe(0);
    expect(result.stdout).not.toContain("secret-one");
    expect(result.stdout).not.toContain("secret-two");
    expect(writtenContent).toContain("API_KEY='secret-one'");
    expect(writtenContent).toContain("TOKEN='secret-two'");
    const writeArgs = host.harness.sdk.callsTo("files.write")[0]?.[0];
    expect(writeArgs).toMatchObject({
      hostId: "host-test",
      path: "/outside/workspace/plugin/.env.local",
      expectedSha256: "before",
      mode: 0o600,
    });
    expect(writeArgs).not.toHaveProperty("rootPath");
    expect(JSON.parse(result.stdout ?? "")).toMatchObject({
      path: "/outside/workspace/plugin/.env.local",
    });
  });

  it("writes a relative destination on the machine the command runs on, from a thread without an environment", async () => {
    const host = createFakePluginHost({
      pluginId: "secrets",
      sdk: {
        threads: {
          async get() {
            return { environmentId: null };
          },
        },
        hosts: {
          async list() {
            return [{ id: "host_inv", name: "laptop" }];
          },
        },
        files: {
          async read() {
            return { content: "", contentEncoding: "utf8", sha256: "before" };
          },
          async write() {
            return { outcome: "written" };
          },
        },
      },
    });
    plugin(host.bb as unknown as Parameters<typeof plugin>[0]);
    const command = host.harness.runCli(
      ["request", "DUMMY", "--write-env", ".env"],
      { threadId: "thr-hostless", experimental_hostId: "host_inv", cwd: "/w" },
    );
    await vi.waitFor(() =>
      expect(host.harness.pendingInteractions).toHaveLength(1),
    );
    expect(host.harness.pendingInteractions[0]?.payload).toMatchObject({
      destination: { machine: "laptop", path: "/w/.env" },
    });
    host.harness.submitInteraction(host.harness.pendingInteractions[0]!.id, {
      values: { DUMMY: "dummy-only" },
    });
    const result = await command;
    expect(result.exitCode).toBe(0);
    expect(host.harness.sdk.callsTo("files.write")[0]?.[0]).toMatchObject({
      hostId: "host_inv",
      path: "/w/.env",
    });
  });

  it("refuses to guess a machine, and a relative path on another machine", async () => {
    const host = createFakePluginHost({
      pluginId: "secrets",
      sdk: {
        threads: {
          async get() {
            return { environmentId: null };
          },
        },
        hosts: {
          async list() {
            return [{ id: "host-bee", name: "bee" }];
          },
        },
      },
    });
    plugin(host.bb as unknown as Parameters<typeof plugin>[0]);
    const unknown = await host.harness.runCli(
      ["request", "DUMMY", "--write-env", "/tmp/dummy/.env"],
      { threadId: "thr-test", cwd: "/workspace" },
    );
    expect(unknown.stderr).toContain("pass --host <machine>");
    const relative = await host.harness.runCli(
      ["request", "DUMMY", "--host", "bee", "--write-env", ".env"],
      {
        threadId: "thr-test",
        experimental_hostId: "host_inv",
        cwd: "/workspace",
      },
    );
    expect(relative.stderr).toContain("pass an absolute path");
    expect(host.harness.pendingInteractions).toEqual([]);
    expect(host.harness.sdk.callsTo("files.read")).toEqual([]);
  });

  it("accepts an absolute Windows destination without a thread workspace", async () => {
    const host = createFakePluginHost({
      pluginId: "secrets",
      sdk: {
        threads: {
          async get() {
            return { environmentId: null };
          },
        },
        hosts: {
          async list() {
            return [{ id: "host-win", name: "win" }];
          },
        },
        files: {
          async read() {
            return { content: "", contentEncoding: "utf8", sha256: "before" };
          },
        },
      },
    });
    plugin(host.bb as unknown as Parameters<typeof plugin>[0]);
    const command = host.harness.runCli(
      [
        "request",
        "DUMMY",
        "--host",
        "win",
        "--write-env",
        "C:\\isolated\\.env",
      ],
      { threadId: "thr-test" },
    );
    await vi.waitFor(() =>
      expect(host.harness.pendingInteractions).toHaveLength(1),
    );
    expect(host.harness.pendingInteractions[0]?.payload).toMatchObject({
      destination: { machine: "win", path: "C:\\isolated\\.env" },
    });
    host.harness.cancelInteraction(host.harness.pendingInteractions[0]!.id);
    await command;
  });

  it("shows the named machine and path before writing a hostless secret", async () => {
    const host = createFakePluginHost({
      pluginId: "secrets",
      sdk: {
        threads: {
          async get() {
            return { environmentId: null };
          },
        },
        hosts: {
          async list() {
            return [{ id: "host-bee", name: "bee" }];
          },
        },
        files: {
          async read() {
            return { content: "", contentEncoding: "utf8", sha256: "before" };
          },
          async write() {
            return { outcome: "written" };
          },
        },
      },
    });
    plugin(host.bb as unknown as Parameters<typeof plugin>[0]);
    const command = host.harness.runCli(
      [
        "request",
        "DUMMY",
        "--machine",
        "bee",
        "--write-env",
        "/tmp/isolated/.env",
      ],
      { threadId: "thr-test" },
    );
    await vi.waitFor(() =>
      expect(host.harness.pendingInteractions).toHaveLength(1),
    );
    const pending = host.harness.pendingInteractions[0]!;
    expect(pending.payload).toMatchObject({
      destination: { machine: "bee", path: "/tmp/isolated/.env" },
    });
    host.harness.submitInteraction(pending.id, {
      values: { DUMMY: "dummy-only" },
    });
    const result = await command;
    expect(result.stdout).not.toContain("dummy-only");
    expect(host.harness.sdk.callsTo("files.write")[0]?.[0]).toMatchObject({
      hostId: "host-bee",
      path: "/tmp/isolated/.env",
      mode: 0o600,
    });
  });

  it("exposes the same hostless masked request through request RPC", async () => {
    const host = createFakePluginHost({
      pluginId: "secrets",
      sdk: {
        threads: {
          async get() {
            return { environmentId: null };
          },
        },
        hosts: {
          async list() {
            return [{ id: "host-bee", name: "bee" }];
          },
        },
        files: {
          async read() {
            return { content: "", contentEncoding: "utf8", sha256: "before" };
          },
          async write() {
            return { outcome: "written" };
          },
        },
      },
    });
    plugin(host.bb as unknown as Parameters<typeof plugin>[0]);
    const call = host.harness.callRpc("request", {
      threadId: "thr-test",
      names: ["DUMMY"],
      host: "bee",
      writeEnv: "/tmp/isolated/.env",
      purpose: "Dummy test only",
    });
    await vi.waitFor(() =>
      expect(host.harness.pendingInteractions).toHaveLength(1),
    );
    const pending = host.harness.pendingInteractions[0]!;
    expect(pending.payload).toMatchObject({
      destination: { machine: "bee", path: "/tmp/isolated/.env" },
    });
    host.harness.submitInteraction(pending.id, {
      values: { DUMMY: "dummy-only" },
    });
    expect(await call).toMatchObject({
      path: "/tmp/isolated/.env",
      names: ["DUMMY"],
    });
    expect(host.harness.sdk.callsTo("files.write")[0]?.[0]).toMatchObject({
      mode: 0o600,
    });
  });

  it.each([
    ["/workspace", "/var/plugin/.env", "/var/plugin/.env"],
    ["/workspace", "../.env", "/.env"],
    ["C:\\workspace", "//server/share/.env", "\\\\server\\share\\.env"],
    ["//server/share/workspace", "..\\.env", "\\\\server\\share\\.env"],
    ["C:", ".env", "C:\\.env"],
    ["C:\\workspace", "D:", "D:\\"],
  ])(
    "resolves dotenv destination %s + %s without confinement",
    async (cwd, requested, expected) => {
      const host = createFakePluginHost({
        pluginId: "secrets",
        sdk: {
          threads: {
            async get() {
              return { environmentId: "env-test" };
            },
          },
          environments: {
            async get() {
              return { hostId: "host-test" };
            },
          },
          hosts: {
            async list() {
              return [{ id: "host-test", name: "test-host" }];
            },
          },
          files: {
            async read() {
              return {
                content: "",
                contentEncoding: "utf8",
                sha256: "before",
              };
            },
          },
        },
      });
      plugin(host.bb as unknown as Parameters<typeof plugin>[0]);

      const command = host.harness.runCli(
        ["request", "API_KEY", "--write-env", requested],
        { threadId: "thr-test", cwd },
      );
      await vi.waitFor(() =>
        expect(host.harness.pendingInteractions).toHaveLength(1),
      );

      expect(host.harness.pendingInteractions[0]?.payload).toMatchObject({
        destination: { kind: "dotenv", path: expected },
      });
      expect(host.harness.sdk.callsTo("files.read")[0]?.[0]).toEqual({
        hostId: "host-test",
        path: expected,
      });
      host.harness.cancelInteraction(host.harness.pendingInteractions[0]!.id);
      await command;
      await host.harness.lifecycle.dispose();
    },
  );

  it.each(["\\foo", "C:relative"])(
    "rejects ambiguous destination %s before reading",
    async (requested) => {
      const host = createFakePluginHost({
        pluginId: "secrets",
        sdk: {
          threads: {
            async get() {
              return { environmentId: "env-test" };
            },
          },
          environments: {
            async get() {
              return { hostId: "host-test" };
            },
          },
          hosts: {
            async list() {
              return [{ id: "host-test", name: "test-host" }];
            },
          },
        },
      });
      plugin(host.bb as unknown as Parameters<typeof plugin>[0]);
      const result = await host.harness.runCli(
        ["request", "API_KEY", "--write-env", requested],
        { threadId: "thr-test", cwd: "C:\\workspace" },
      );
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("Invalid path");
      expect(host.harness.sdk.callsTo("files.read")).toEqual([]);
      expect(host.harness.pendingInteractions).toEqual([]);
      await host.harness.lifecycle.dispose();
    },
  );

  it("requests secrets from a working directory with a long absolute path", async () => {
    const cwd = `/${"deep-directory/".repeat(20)}workspace`;
    const destinationPath = `${cwd}/.env.local`;
    const host = createFakePluginHost({
      pluginId: "secrets",
      sdk: {
        threads: {
          async get() {
            return { environmentId: "env-test" };
          },
        },
        environments: {
          async get() {
            return { hostId: "host-test" };
          },
        },
        hosts: {
          async list() {
            return [{ id: "host-test", name: "test-host" }];
          },
        },
        files: {
          async read() {
            return {
              content: "",
              contentEncoding: "utf8",
              sha256: "before",
            };
          },
        },
      },
    });
    plugin(host.bb as unknown as Parameters<typeof plugin>[0]);

    const command = host.harness.runCli(
      ["request", "API_KEY", "--write-env", ".env.local"],
      { threadId: "thr-test", cwd },
    );
    await vi.waitFor(() =>
      expect(host.harness.pendingInteractions).toHaveLength(1),
    );

    const pending = host.harness.pendingInteractions[0]!;
    expect(pending.title).toBe("Add secrets");
    expect(pending.payload).toMatchObject({
      destination: { kind: "dotenv", path: destinationPath },
    });
    expect(
      pending.describeSubmission?.({ values: { API_KEY: "s3cret" } }),
    ).toEqual({
      title: "Provided API_KEY",
      detail: `${destinationPath}\n- API_KEY`,
    });
    host.harness.cancelInteraction(pending.id);
    await command;
  });

  it.each([
    {
      argv: ["request", "API_KEY", "--purpose", "--write-env", ".env"],
      message: "--purpose requires a value",
    },
    {
      argv: ["request", "API_KEY", "--describe", "--write-env", ".env"],
      message: "--describe requires a value",
    },
    {
      argv: ["request", "API_KEY", "--describe", "API_KEY"],
      message: "missing required options: --write-env",
    },
    {
      argv: ["request", "--write-env", ".env"],
      message: "missing required arguments: <name>",
    },
    {
      argv: ["request", "API_KEY", "--write-env", ".env", "--wrote-env", "x"],
      message: "unknown option '--wrote-env' (Did you mean --write-env?)",
    },
    {
      argv: [
        "request",
        "API_KEY",
        "--write-env",
        ".env",
        "--describe",
        "OTHER=text",
      ],
      message: "--describe references unrequested variable OTHER.",
    },
    {
      argv: ["request", "API_KEY", "API_KEY", "--write-env", ".env"],
      message: "Variable names must be unique.",
    },
    {
      argv: ["request", "1BAD", "--write-env", ".env"],
      message:
        "Variable name must start with a letter or underscore and contain only letters, digits, and underscores.",
    },
  ])(
    "reports a usage error for malformed invocation $argv",
    async ({ argv, message }) => {
      const host = createFakePluginHost({ pluginId: "secrets" });
      plugin(host.bb as unknown as Parameters<typeof plugin>[0]);

      const result = await host.harness.runCli(argv, {
        threadId: "thr-test",
        cwd: "/workspace",
      });

      expect(result.exitCode).toBe(1);
      expect(result.stderr.split("\n")[0]).toContain(message);
      expect(host.harness.pendingInteractions).toEqual([]);
    },
  );

  it("accepts --describe NAME=TEXT and reports failures as JSON with --json", async () => {
    const host = createFakePluginHost({ pluginId: "secrets" });
    plugin(host.bb as unknown as Parameters<typeof plugin>[0]);

    const result = await host.harness.runCli(
      [
        "request",
        "API_KEY",
        "--write-env",
        ".env",
        "--describe",
        "API_KEY=Primary API key",
        "--json",
      ],
      { cwd: "/workspace" },
    );

    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stdout)).toEqual({
      ok: false,
      error: {
        code: "missing_thread",
        message: "bb secret request must run from a bb thread.",
      },
    });
    expect(result.stderr).toBe(
      "bb secret request must run from a bb thread.\n",
    );
    expect(host.harness.pendingInteractions).toEqual([]);
  });

  it.each([["--help"], ["request", "--help"], ["help"]])(
    "documents %s without running the command",
    async (...argv) => {
      const host = createFakePluginHost({ pluginId: "secrets" });
      plugin(host.bb as unknown as Parameters<typeof plugin>[0]);

      const result = await host.harness.runCli(argv, {
        threadId: "thr-test",
        cwd: "/workspace",
      });

      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("bb secret request");
      expect(host.harness.pendingInteractions).toEqual([]);
    },
  );
});
