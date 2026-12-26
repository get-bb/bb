import {
  sandboxInput,
  execInput,
  machineInput,
  machineOutput,
  dockerfileSchema,
  ModalSandbox,
} from "./contract.js";
import type { ModalContext } from "./context.js";
import type { DebugSandbox } from "./debug-sandbox.js";
import {
  CliError,
  cliCommand,
  defineCli,
  type CliContext,
} from "@get-bb/plugin/server";
import path from "node:path";
import type { z } from "zod";
import type { ImageDefinition } from "./image-definition.js";
import type { ModalLaunchOptionsStore } from "./launch-options.js";

export function registerRpcAndCli(
  ctx: Pick<
    ModalContext,
    "cli" | "environments" | "files" | "provide" | "threads"
  >,
  image: ImageDefinition,
  launchOptions: ModalLaunchOptionsStore,
  inspect: () => Promise<{ available: boolean; message: string }>,
  debug: DebugSandbox,
  inspectMachine: (
    input: z.infer<typeof machineInput>,
  ) => Promise<z.infer<typeof machineOutput>>,
) {
  ctx.provide(ModalSandbox, {
    inspectMachine: (input) => inspectMachine(input),
    buildImage: () => debug.build(),
    runSandbox: () => debug.run(),
    execSandbox: (input) => debug.exec(input),
    stopSandbox: (input) => debug.stop(input),
    inspectAccount: () => inspect(),
    image: () => image.get(),
    setImage: ({ dockerfile }) => image.set(dockerfile),
    resetImage: () => image.reset(),
    launchOptions: () => launchOptions.get(),
    setLaunchOptions: (value) => launchOptions.set(value),
  });
  async function readDockerfile(file: string, context: CliContext) {
    let hostId: string | undefined;
    if (context.threadId) {
      const thread = await ctx.threads.get(context.threadId);
      if (!thread.environmentId)
        throw new Error("The current thread has no machine folder");
      const environment = await ctx.environments.get(thread.environmentId);
      if (!environment.hostId)
        throw new Error("The current thread has no machine folder");
      hostId = environment.hostId;
    }
    if (!path.isAbsolute(file) && !context.cwd)
      throw new Error("A relative --file requires the CLI working directory");
    const files =
      hostId === undefined ? ctx.files.defaultHost() : ctx.files.onHost(hostId);
    const result = await files.read({
      path: path.resolve(context.cwd ?? "/", file),
      signal: context.signal,
    });
    if (result.contentEncoding !== "utf8")
      throw new Error("Dockerfile must be UTF-8 text");
    return dockerfileSchema.parse(result.content);
  }
  const jsonOption = {
    json: {
      type: "boolean",
      description: "Emit the raw result as JSON instead of readable text",
    },
  } as const;
  ctx.cli.register(
    defineCli({
      name: "modal",
      summary: "Configure, build and debug Modal images",
      description:
        "Debug sandboxes are ephemeral: they run the saved image for 30 minutes and carry no machine secrets.",
      commands: {
        "machine inspect": cliCommand({
          summary: "Inspect Modal compute and the last saved snapshot",
          positionals: [
            {
              name: "host-id",
              description: "BB host whose Modal machine is inspected",
              required: true,
            },
          ],
          options: jsonOption,
          async run(input) {
            const result = await inspectMachine(
              machineInput.parse({ hostId: input.positionals["host-id"] }),
            );
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify(result)
                : result.summary,
            };
          },
        }),
        "image build": cliCommand({
          summary: "Build or reuse the saved image",
          options: jsonOption,
          async run(input, context) {
            const result = await debug.build(context.signal);
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify(result)
                : `${result.logs}${result.imageId}`,
            };
          },
        }),
        "sandbox run": cliCommand({
          summary: "Run the saved image in a 30-minute debug sandbox",
          options: jsonOption,
          async run(input, context) {
            const result = await debug.run(context.signal);
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify(result)
                : result.sandboxId,
              stderr: input.options.json ? "" : result.logs,
            };
          },
        }),
        "sandbox exec": cliCommand({
          summary: "Execute a command in a debug sandbox",
          description:
            "Everything after `--` is the command; it is never parsed as options.",
          positionals: [
            {
              name: "sandbox-id",
              description: "Debug sandbox started by bb modal sandbox run",
              required: true,
            },
          ],
          passthrough: true,
          options: jsonOption,
          async run(input, context) {
            if (input.passthrough.length === 0) {
              throw new CliError(
                "bb modal sandbox exec requires a command after --",
                {
                  code: "missing_command",
                  hint: "Write bb modal sandbox exec <sandbox-id> -- bash -lc 'echo hi'.",
                },
              );
            }
            const result = await debug.exec(
              execInput.parse({
                sandboxId: input.positionals["sandbox-id"],
                command: input.passthrough,
              }),
              context.signal,
            );
            return {
              exitCode: result.exitCode,
              stdout: input.options.json
                ? JSON.stringify(result)
                : result.stdout,
              stderr: input.options.json ? "" : result.stderr,
            };
          },
        }),
        "sandbox stop": cliCommand({
          summary: "Stop a debug sandbox",
          positionals: [
            {
              name: "sandbox-id",
              description: "Debug sandbox started by bb modal sandbox run",
              required: true,
            },
          ],
          options: jsonOption,
          async run(input) {
            const result = await debug.stop(
              sandboxInput.parse({
                sandboxId: input.positionals["sandbox-id"],
              }),
            );
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify(result)
                : `Stopped ${result.sandboxId}`,
            };
          },
        }),
        "image show": cliCommand({
          summary: "Show the Dockerfile used for new machines",
          options: jsonOption,
          async run(input) {
            const result = await image.get();
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify(result)
                : result.dockerfile,
            };
          },
        }),
        "image set": cliCommand({
          summary: "Save a Dockerfile for future machines",
          options: {
            file: {
              type: "string",
              required: true,
              placeholder: "PATH",
              aliases: ["dockerfile", "path"],
              description:
                "Dockerfile to save; a relative path resolves from the CLI working directory on the thread's host",
            },
            ...jsonOption,
          },
          async run(input, context) {
            const result = await image.set(
              await readDockerfile(input.options.file, context),
            );
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify(result)
                : "Saved the Dockerfile for future machines.",
            };
          },
        }),
        "image reset": cliCommand({
          summary: "Restore the bundled Dockerfile",
          options: jsonOption,
          async run(input) {
            const result = await image.reset();
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify(result)
                : "Restored the bundled Dockerfile for future machines.",
            };
          },
        }),
        "account inspect": cliCommand({
          summary: "Test the configured Modal account",
          options: jsonOption,
          async run(input) {
            const result = await inspect();
            return {
              exitCode: result.available ? 0 : 1,
              stdout: input.options.json
                ? JSON.stringify(result)
                : result.message,
            };
          },
        }),
      },
    }),
  );
}
