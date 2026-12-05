import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { makeTempDir } from "@bb/test-helpers";
import { expect, it } from "vitest";
import { cancelEnvironmentHooks } from "../../src/command-handlers/environment-hook.js";
import { dispatchOnlineRpcCommand } from "../../src/command-dispatch.js";
import { createHarness } from "./dispatch-helpers.js";

it("streams hook output and cancels the process before the run RPC settles", async () => {
  const harness = createHarness();
  const path = await makeTempDir("bb-hook-dispatch-");
  await writeFile(
    join(path, ".bb-env-setup.sh"),
    "echo running-hook\nsleep 120\n",
  );
  const output: string[] = [];
  const options = harness.dispatchOptions({ dataDir: path });
  options.emitEnvironmentHookProgress = (message) => {
    output.push(message.entry.text);
    if (message.entry.text === "running-hook")
      void dispatchOnlineRpcCommand(
        {
          type: "environment.hook.cancel",
          operationId: "hook-1",
        },
        options,
        new AbortController().signal,
      );
  };
  await expect(
    dispatchOnlineRpcCommand(
      {
        type: "environment.hook.run",
        contributedEnv: [],
        resumeOnly: false,
        operationId: "hook-1",
        path,
        kind: "setup",
        timeoutMs: 5000,
      },
      options,
      new AbortController().signal,
    ),
  ).rejects.toThrow("cancelled");
  expect(output).toContain("running-hook");
  expect(output).toContain(".bb-env-setup.sh cancelled");
});

it("reconciles running and completed hook IDs without executing a second shell", async () => {
  const path = await makeTempDir("bb-hook-resume-");
  await writeFile(
    join(path, ".bb-env-setup.sh"),
    "echo once >> marker\nwhile [ ! -f proceed ]; do sleep 0.05; done\n",
  );
  const options = createHarness().dispatchOptions({ dataDir: path });
  const command = {
    type: "environment.hook.run" as const,
    contributedEnv: [],
    resumeOnly: false,
    operationId: "resume",
    path,
    kind: "setup" as const,
    timeoutMs: 5000,
  };
  const first = dispatchOnlineRpcCommand(
    command,
    options,
    new AbortController().signal,
  );
  await expect
    .poll(async () => readFile(join(path, "marker"), "utf8").catch(() => ""))
    .toBe("once\n");
  const resumed = dispatchOnlineRpcCommand(
    { ...command, resumeOnly: true },
    options,
    new AbortController().signal,
  );
  await writeFile(join(path, "proceed"), "");
  await Promise.all([first, resumed]);
  await dispatchOnlineRpcCommand(
    { ...command, resumeOnly: true },
    options,
    new AbortController().signal,
  );
  expect(await readFile(join(path, "marker"), "utf8")).toBe("once\n");
});

it("rejects unknown recovery and cancels delayed dispatch within this daemon", async () => {
  const path = await makeTempDir("bb-hook-unknown-");
  await writeFile(join(path, ".bb-env-setup.sh"), "echo unsafe > marker\n");
  const options = createHarness().dispatchOptions({ dataDir: path });
  await expect(
    dispatchOnlineRpcCommand(
      {
        type: "environment.hook.run",
        contributedEnv: [],
        resumeOnly: true,
        operationId: "unknown",
        path,
        kind: "setup",
        timeoutMs: 5000,
      },
      options,
      new AbortController().signal,
    ),
  ).rejects.toThrow("outcome is unknown");
  await expect(
    dispatchOnlineRpcCommand(
      { type: "environment.hook.cancel", operationId: "unknown" },
      options,
      new AbortController().signal,
    ),
  ).resolves.toEqual({ status: "unknown" });
  await expect(
    dispatchOnlineRpcCommand(
      {
        type: "environment.hook.run",
        contributedEnv: [],
        resumeOnly: false,
        operationId: "unknown",
        path,
        kind: "setup",
        timeoutMs: 5000,
      },
      options,
      new AbortController().signal,
    ),
  ).rejects.toThrow("cancelled before dispatch");
  await expect(readFile(join(path, "marker"))).rejects.toThrow();
});

it("reports unknown after daemon memory is lost without rerunning the script", async () => {
  const path = await makeTempDir("bb-hook-daemon-restart-");
  await writeFile(
    join(path, ".bb-env-setup.sh"),
    "echo started > started\nsleep 120\necho unsafe > completed\n",
  );
  const firstOptions = createHarness().dispatchOptions({ dataDir: path });
  const command = {
    type: "environment.hook.run" as const,
    contributedEnv: [],
    resumeOnly: false,
    operationId: "restart",
    path,
    kind: "setup" as const,
    timeoutMs: 5000,
  };
  const running = dispatchOnlineRpcCommand(
    command,
    firstOptions,
    new AbortController().signal,
  ).catch(() => undefined);
  await expect
    .poll(async () => readFile(join(path, "started"), "utf8").catch(() => ""))
    .toBe("started\n");
  const restored = createHarness().dispatchOptions({ dataDir: path });
  try {
    await expect(
      dispatchOnlineRpcCommand(
        { ...command, resumeOnly: true },
        restored,
        new AbortController().signal,
      ),
    ).rejects.toThrow("outcome is unknown");
    await expect(
      dispatchOnlineRpcCommand(
        { type: "environment.hook.cancel", operationId: "restart" },
        restored,
        new AbortController().signal,
      ),
    ).resolves.toEqual({ status: "unknown" });
    expect(await readFile(join(path, "started"), "utf8")).toBe("started\n");
  } finally {
    await dispatchOnlineRpcCommand(
      { type: "environment.hook.cancel", operationId: "restart" },
      firstOptions,
      new AbortController().signal,
    );
    await running;
  }
  await expect(readFile(join(path, "completed"))).rejects.toThrow();
});

it("cancels running hooks when the daemon shuts down", async () => {
  const path = await makeTempDir("bb-hook-shutdown-");
  await writeFile(
    join(path, ".bb-env-setup.sh"),
    "echo started > started\nsleep 120\necho unsafe > completed\n",
  );
  const options = createHarness().dispatchOptions({ dataDir: path });
  const running = dispatchOnlineRpcCommand(
    {
      type: "environment.hook.run",
      contributedEnv: [],
      resumeOnly: false,
      operationId: "shutdown",
      path,
      kind: "setup",
      timeoutMs: 600_000,
    },
    options,
    new AbortController().signal,
  );
  const settled = Promise.allSettled([running]);
  await expect
    .poll(async () => readFile(join(path, "started"), "utf8").catch(() => ""))
    .toBe("started\n");

  await cancelEnvironmentHooks(options.runtimeManager);

  expect(await settled).toEqual([
    {
      status: "rejected",
      reason: expect.objectContaining({
        message: expect.stringContaining("cancelled"),
      }),
    },
  ]);
  await expect(readFile(join(path, "completed"))).rejects.toThrow();
});

it.each(["setup", "teardown"] as const)(
  "injects %s contributions and forwards progress as-is",
  async (kind) => {
    const path = await makeTempDir("bb-hook-environment-");
    const secret = "hook-secret-fixture";
    await writeFile(
      join(path, `.bb-env-${kind}.sh`),
      'test "$HOOK_PLAIN" = configured || exit 1\nprintf "%s" "$GH_TOKEN" > received\nprintf "%s\\n" "$GH_TOKEN"\nexit 1\n',
    );
    const options = createHarness().dispatchOptions({ dataDir: path });
    const output: string[] = [];
    options.emitEnvironmentHookProgress = (message) =>
      output.push(message.entry.text);
    const command = {
      type: "environment.hook.run" as const,
      contributedEnv: [
        {
          name: "GH_TOKEN",
          value: secret,
          source: { core: "machine-environment" as const },
          reason: "test",
          recordValue: false,
        },
        {
          name: "HOOK_PLAIN",
          value: "configured",
          source: { core: "machine-environment" as const },
          reason: "test",
          recordValue: false,
        },
      ],
      resumeOnly: false,
      operationId: `env-${kind}`,
      path,
      kind,
      timeoutMs: 5000,
    };
    if (kind === "setup")
      await expect(
        dispatchOnlineRpcCommand(
          command,
          options,
          new AbortController().signal,
        ),
      ).rejects.toThrow("exit code 1");
    else
      await dispatchOnlineRpcCommand(
        command,
        options,
        new AbortController().signal,
      );
    expect(await readFile(join(path, "received"), "utf8")).toBe(secret);
    expect(output.join("\n")).toContain(secret);
    expect(process.env.GH_TOKEN).not.toBe(secret);
  },
);

it.each(["setup", "teardown"] as const)(
  "streams multiline contributed environment values from %s hook lines",
  async (kind) => {
    const path = await makeTempDir("bb-hook-multiline-");
    await writeFile(
      join(path, `.bb-env-${kind}.sh`),
      'printf "%s\\n" "$MULTILINE" | while IFS= read -r line; do printf "%s\\n" "$line"; sleep 0.05; done\nprintf "%s\\n" "$MULTILINE" | while IFS= read -r line; do printf "%s\\n" "$line"; sleep 0.05; done >&2\n',
    );
    const output: string[] = [];
    const options = createHarness().dispatchOptions({ dataDir: path });
    options.emitEnvironmentHookProgress = (message) => {
      output.push(message.entry.text);
    };
    await dispatchOnlineRpcCommand(
      {
        type: "environment.hook.run",
        contributedEnv: [
          {
            name: "MULTILINE",
            value: "HEADER\nPRIVATE_BODY\nFOOTER",
            source: { core: "machine-environment" as const },
            reason: "test",
            recordValue: false,
          },
        ],
        resumeOnly: false,
        operationId: `output-${kind}`,
        path,
        kind,
        timeoutMs: 5000,
      },
      options,
      new AbortController().signal,
    );
    expect(output.join("\n")).toContain("PRIVATE_BODY");
  },
);

it("applies hook NODE_ENV and PATH contributions after sanitizing inherited state", async () => {
  const path = await makeTempDir("bb-hook-overrides-");
  await writeFile(
    join(path, ".bb-env-setup.sh"),
    'printf "NODE_ENV=%s\\nPATH=%s\\n" "$NODE_ENV" "$PATH"; sleep 0.1\n',
  );
  const output: string[] = [];
  const options = createHarness().dispatchOptions({ dataDir: path });
  options.emitEnvironmentHookProgress = (message) => {
    output.push(message.entry.text);
  };
  const contributedPath =
    process.platform === "win32"
      ? `C:\\review-toolchain;${process.env.PATH ?? ""}`
      : "/review-toolchain:/usr/bin:/bin";
  const contributedEnv = Object.entries({
    NODE_ENV: "production",
    PATH: contributedPath,
  }).map(([name, value]) => ({
    name,
    value,
    source: { core: "machine-environment" as const },
    reason: "test",
    recordValue: false,
  }));
  await dispatchOnlineRpcCommand(
    {
      type: "environment.hook.run",
      contributedEnv,
      resumeOnly: false,
      operationId: "overrides",
      path,
      kind: "setup",
      timeoutMs: 5000,
    },
    options,
    new AbortController().signal,
  );
  expect(output).toContain("NODE_ENV=production");
  if (process.platform === "win32") {
    expect(output).toContainEqual(
      expect.stringMatching(/^PATH=[^:]*:\/c\/review-toolchain:/u),
    );
  } else {
    expect(output).toContainEqual(
      expect.stringMatching(
        /^PATH=\/review-toolchain:\/usr\/bin:\/bin(?::|$)/u,
      ),
    );
  }
});

it("reports a failing setup as setup_script_failed with keyed transcript entries", async () => {
  const path = await makeTempDir("bb-hook-setup-failure-");
  await writeFile(
    join(path, ".bb-env-setup.sh"),
    "printf 'script diagnostic\\n'\nexit 7\n",
  );
  const options = createHarness().dispatchOptions({ dataDir: path });
  const entries: Array<{ key: string; status: string | null }> = [];
  options.emitEnvironmentHookProgress = (message) =>
    entries.push({ key: message.entry.key, status: message.entry.status });

  await expect(
    dispatchOnlineRpcCommand(
      {
        type: "environment.hook.run",
        contributedEnv: [],
        resumeOnly: false,
        operationId: "setup-failure",
        path,
        kind: "setup",
        timeoutMs: 5000,
      },
      options,
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({
    code: "setup_script_failed",
    message: expect.stringContaining("failed with exit code 7"),
  });
  expect(entries).toEqual([
    { key: "setup-started", status: "started" },
    { key: "setup-output-1", status: null },
    { key: "setup-failed", status: "failed" },
  ]);
});

it("runs a finished hook again when the server asks for a fresh run", async () => {
  const path = await makeTempDir("bb-hook-rerun-");
  await writeFile(
    join(path, ".bb-env-setup.sh"),
    "echo run >> marker\ntest -f fixed\n",
  );
  const options = createHarness().dispatchOptions({ dataDir: path });
  const command = {
    type: "environment.hook.run" as const,
    contributedEnv: [],
    resumeOnly: false,
    operationId: "rerun",
    path,
    kind: "setup" as const,
    timeoutMs: 5000,
  };
  const run = (resumeOnly: boolean) =>
    dispatchOnlineRpcCommand(
      { ...command, resumeOnly },
      options,
      new AbortController().signal,
    );

  await expect(run(false)).rejects.toMatchObject({
    code: "setup_script_failed",
  });
  await expect(run(true)).rejects.toMatchObject({
    code: "setup_script_failed",
  });
  await writeFile(join(path, "fixed"), "");
  await expect(run(false)).resolves.toEqual({});
  expect(await readFile(join(path, "marker"), "utf8")).toBe("run\nrun\n");
});
