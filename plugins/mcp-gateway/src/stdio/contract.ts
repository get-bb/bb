import { createHash } from "node:crypto";
import { defineService, method } from "@get-bb/plugin";
import { z } from "zod";
import { canonicalJson } from "../proposal.js";
import {
  MAX_ARGS,
  MAX_ENV,
  absolutePathSchema,
  argumentSchema,
  commandNameSchema,
  envNameSchema,
  envValueSchema,
  normalizeSpec,
} from "./spec.js";
import type { LaunchSpec } from "./spec.js";

export const MAX_MESSAGE_BYTES = 4 * 1024 * 1024;

export function launchDigest(spec: LaunchSpec): string {
  const normal = normalizeSpec(spec);
  return createHash("sha256")
    .update(
      canonicalJson({
        version: 1,
        hostId: normal.hostId,
        command: normal.command,
        args: normal.args,
        cwd: normal.cwd,
        env: normal.env,
      }),
    )
    .digest("hex");
}

const hostLaunchSchema = z.strictObject({
  command: absolutePathSchema,
  args: z.array(argumentSchema).max(MAX_ARGS),
  cwd: absolutePathSchema.nullable(),
  env: z.array(envNameSchema).max(MAX_ENV),
});
export type HostLaunch = z.infer<typeof hostLaunchSchema>;

export function hostDigest(hostId: string, launch: HostLaunch): string {
  return launchDigest({ hostId, ...launch });
}

const sessionSchema = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/u);

export const exitSchema = z.strictObject({
  code: z.number().int().nullable(),
  signal: z.string().nullable(),
  error: z.string().nullable(),
});
export type ProcessExit = z.infer<typeof exitSchema>;

export const StdioHost = defineService(
  "bb--mcp-gateway/stdio",
  {
    resolve: method({
      input: z.strictObject({
        command: commandNameSchema,
        cwd: absolutePathSchema.nullable(),
      }),
      output: z.strictObject({
        path: z.string().nullable(),
        home: z.string(),
        cwdExists: z.boolean(),
        platform: z.string(),
      }),
    }),
    start: method({
      input: z.strictObject({
        session: sessionSchema,
        hostId: z.string().min(1),
        launch: hostLaunchSchema,
        digest: z.string().regex(/^[0-9a-f]{64}$/u),
        env: z.record(envNameSchema, envValueSchema),
      }),
      output: z.strictObject({ pid: z.number().int() }),
    }),
    write: method({
      input: z.strictObject({
        session: sessionSchema,
        messages: z.array(z.string().max(MAX_MESSAGE_BYTES)).min(1).max(256),
      }),
      output: z.strictObject({ written: z.number().int() }),
    }),
    read: method({
      input: z.strictObject({
        session: sessionSchema,
        after: z.number().int().min(0),
        waitMs: z.number().int().min(0).max(30_000),
      }),
      output: z.strictObject({
        messages: z.array(z.string()),
        next: z.number().int(),
        stderr: z.array(z.string()),
        exit: exitSchema.nullable(),
      }),
    }),
    stop: method({
      input: z.strictObject({ session: sessionSchema }),
      output: z.strictObject({ stopped: z.boolean() }),
    }),
  },
  { on: "host" },
);
