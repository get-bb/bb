import { defineService, method } from "@get-bb/plugin";
import { z } from "zod";

export const dockerfileSchema = z.string().min(1).max(65_536);

const nameSchema = z.string().trim().min(1).max(80);

export const sandboxPresetSchema = z
  .object({
    name: nameSchema,
    cpu: z.number().positive(),
    memoryMiB: z.number().int().positive(),
  })
  .strict();

export const modalImageSchema = z.discriminatedUnion("source", [
  z
    .object({
      name: nameSchema,
      source: z.literal("dockerfile"),
      dockerfile: dockerfileSchema,
    })
    .strict(),
  z
    .object({
      name: nameSchema,
      source: z.literal("image-id"),
      imageId: z.string().trim().min(1).max(200),
    })
    .strict(),
]);

export const modalLaunchOptionsSchema = z
  .object({
    presets: z.array(sandboxPresetSchema).max(20),
    images: z.array(modalImageSchema).min(1).max(20),
  })
  .strict();

export type SandboxPreset = z.infer<typeof sandboxPresetSchema>;
export type ModalImage = z.infer<typeof modalImageSchema>;
export type ModalLaunchOptions = z.infer<typeof modalLaunchOptionsSchema>;

export const sandboxInput = z.object({ sandboxId: z.string().min(1) }).strict();
export const execInput = sandboxInput.extend({
  command: z.array(z.string().max(65_536)).min(1).max(128),
});
const buildOutput = z.object({ imageId: z.string(), logs: z.string() });
const runOutput = buildOutput.extend({
  sandboxId: z.string(),
  expiresAt: z.number(),
});
const execOutput = z.object({
  exitCode: z.number(),
  stdout: z.string(),
  stderr: z.string(),
});

export const machineInput = z.object({ hostId: z.string().min(1) }).strict();
export const machineOutput = z.object({
  summary: z.string(),
  values: z.object({
    state: z.enum(["running", "suspended", "missing"]),
    expiresAt: z.number().nullable(),
    snapshotImageId: z.string().nullable(),
  }),
});

const definitionSchema = z.object({
  dockerfile: z.string(),
  customized: z.boolean(),
});

const noInput = z.object({}).strict();

export const ModalSandbox = defineService("environment-modal-sandbox", {
  inspectMachine: method({
    input: machineInput,
    output: machineOutput,
    alias: "machine.inspect",
  }),
  buildImage: method({
    input: noInput,
    output: buildOutput,
    alias: "image.build",
  }),
  runSandbox: method({
    input: noInput,
    output: runOutput,
    alias: "sandbox.run",
  }),
  execSandbox: method({
    input: execInput,
    output: execOutput,
    alias: "sandbox.exec",
  }),
  stopSandbox: method({
    input: sandboxInput,
    output: sandboxInput,
    alias: "sandbox.stop",
  }),
  image: method({
    input: noInput,
    output: definitionSchema,
    alias: "image.definition",
  }),
  setImage: method({
    input: z.object({ dockerfile: dockerfileSchema }).strict(),
    output: definitionSchema,
    alias: "image.set",
  }),
  resetImage: method({
    input: noInput,
    output: definitionSchema,
    alias: "image.reset",
  }),
  launchOptions: method({
    input: noInput,
    output: modalLaunchOptionsSchema,
    alias: "launch.options",
  }),
  setLaunchOptions: method({
    input: modalLaunchOptionsSchema,
    output: modalLaunchOptionsSchema,
    alias: "launch.options.set",
  }),
  inspectAccount: method({
    input: noInput,
    output: z.object({ available: z.boolean(), message: z.string() }),
    alias: "account.inspect",
  }),
});
