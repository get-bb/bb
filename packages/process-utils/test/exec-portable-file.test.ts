import { createProcessLifeline } from "@bb/test-helpers";
import { expect, it, vi, onTestFinished } from "vitest";
import {
  execPortableFile,
  sanitizeInheritedChildProcessEnv,
} from "../src/index.js";

const options = {
  cwd: process.cwd(),
  env: process.env,
  maxBuffer: 1024,
  timeout: 5_000,
};

it.each(["stdout", "stderr"])(
  "bounds buffered %s and stops the child",
  async (stream) => {
    await expect(
      execPortableFile(
        process.execPath,
        [
          "-e",
          `
    process.${stream}.write("é".repeat(1024));
    setInterval(() => {}, 1000);
  `,
        ],
        options,
      ),
    ).rejects.toMatchObject({
      code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
      message: `${stream} maxBuffer length exceeded`,
      [stream]: "é".repeat(512),
    });
  },
);

it("does not reintroduce sanitized parent runtime settings", async () => {
  vi.stubEnv("BB_PROCESS_PARENT_SECRET", "parent-only");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const output = await execPortableFile(
    process.execPath,
    [
      "-e",
      'process.stdout.write(JSON.stringify([process.env.BB_PROCESS_PARENT_SECRET ?? null, process.env.PROVIDER_TOKEN]) + "\\n");',
    ],
    {
      ...options,
      env: sanitizeInheritedChildProcessEnv({
        env: { ...process.env, PROVIDER_TOKEN: "preserved-token" },
      }),
    },
  );
  expect(output).toEqual({
    stdout: '[null,"preserved-token"]\n',
    stderr: "",
  });
});

it("streams split UTF-8 stderr and closes stdin after writing the input", async () => {
  const chunks: string[] = [];
  const output = await execPortableFile(
    process.execPath,
    [
      "-e",
      `
    const fs = require("node:fs");
    process.stdout.write(fs.readFileSync(0, "utf8"));
    const message = Buffer.from("é日本語");
    process.stderr.write(message.subarray(0, 1));
    setTimeout(() => process.stderr.write(message.subarray(1)), 50);
  `,
    ],
    {
      ...options,
      input: "hello 日本語",
      onStderr: (chunk) => chunks.push(chunk),
    },
  );
  expect(output).toEqual({ stdout: "hello 日本語", stderr: "é日本語" });
  expect(chunks.join("")).toBe("é日本語");
});

it("cancels a command with its descendants and retains prior output", async () => {
  const controller = new AbortController();
  const lifeline = await createProcessLifeline();
  onTestFinished(() => lifeline.close());
  let output = "";
  await expect(
    execPortableFile(
      process.execPath,
      [
        "-e",
        `
    const { spawn } = require("node:child_process");
    process.on("SIGTERM", () => process.exit(0));
    ${lifeline.holdSource("command")}
    const child = spawn(process.execPath, ["-e", ${JSON.stringify(`${lifeline.holdSource("descendant")}setInterval(() => {}, 1000)`)}], { stdio: "ignore" });
    child.once("spawn", () => process.stderr.write(JSON.stringify([process.pid, child.pid]) + "\\n"));
    setInterval(() => {}, 1000);
  `,
      ],
      {
        ...options,
        signal: controller.signal,
        onStderr: (chunk) => {
          output += chunk;
          if (output.endsWith("\n")) {
            void lifeline
              .waitForHolders(2)
              .then(() => controller.abort("cancelled by caller"));
          }
        },
      },
    ),
  ).rejects.toMatchObject({
    name: "AbortError",
    code: "ABORT_ERR",
    cause: "cancelled by caller",
    killed: true,
    signal: "SIGTERM",
    stderr: expect.stringContaining("["),
  });
  expect(lifeline.holders.map((holder) => holder.label).sort()).toEqual([
    "command",
    "descendant",
  ]);
  await Promise.all(lifeline.holders.map((holder) => holder.exited));
});

it.skipIf(process.platform === "win32")(
  "finishes cancellation while a detached helper still holds both output pipes",
  async () => {
    const controller = new AbortController();
    const lifeline = await createProcessLifeline();
    onTestFinished(() => lifeline.close());
    const helper = `
      ${lifeline.holdSource("detached")}
      setTimeout(() => process.exit(0), 30_000);
    `;
    const command = execPortableFile(
      process.execPath,
      [
        "-e",
        `
          process.stdout.write("started");
          process.stderr.write("progress");
          require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(helper)}], {
            detached: true, stdio: ["ignore", 1, 2]
          }).unref();
        `,
      ],
      { ...options, signal: controller.signal },
    );
    const [holder] = await lifeline.waitForHolders(1);
    controller.abort();
    await expect(command).rejects.toMatchObject({
      code: "ABORT_ERR",
      stdout: "started",
      stderr: "progress",
    });
    expect(holder?.alive()).toBe(true);
  },
);
