import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const MAX_READ_CHARS = 200_000;
export const DEFAULT_EXEC_TIMEOUT_MS = 120_000;
export const MAX_EXEC_TIMEOUT_MS = 600_000;

export const MAX_READ_WAIT_MS = 30_000;

const commandId = z.string().regex(/^[A-Za-z0-9_-]{8,80}$/u);
const commandState = z.enum([
  "running",
  "exited",
  "lost",
  "dropped",
  "unknown",
]);
const changeOutcome = z.discriminatedUnion("status", [
  z
    .object({
      status: z.enum(["applied", "repeated"]),
      path: z.string(),
      created: z.boolean(),
      bytes: z.number().int(),
      diff: z.string(),
    })
    .strict(),
  z.object({ status: z.literal("failed"), error: z.string() }).strict(),
]);

export const machineHostContract = defineRpcContract({
  describe: {
    experimental_retryable: true,
    input: z.object({}).strict(),
    output: z
      .object({
        hostname: z.string(),
        platform: z.string(),
        homeDirectory: z.string(),
      })
      .strict(),
  },
  commandStart: {
    input: z
      .object({
        id: commandId,
        command: z.string().min(1),
        cwd: z.string().nullable(),
        timeoutMs: z.number().int().positive().max(MAX_EXEC_TIMEOUT_MS),
      })
      .strict(),
    output: z.object({ started: z.boolean() }).strict(),
  },
  commandRead: {
    input: z
      .object({
        id: commandId,
        offset: z.number().int().nonnegative(),
        waitMs: z.number().int().nonnegative().max(MAX_READ_WAIT_MS),
      })
      .strict(),
    output: z
      .object({
        state: commandState,
        chunk: z.string(),
        nextOffset: z.number().int().nonnegative(),
        cwd: z.string().nullable(),
        exitCode: z.number().int().nullable(),
        startError: z.string().nullable(),
        timedOut: z.boolean(),
        truncated: z.boolean(),
        killed: z.boolean(),
        durationMs: z.number().nullable(),
      })
      .strict(),
  },
  commandKill: {
    input: z.object({ id: commandId }).strict(),
    output: z.object({ state: commandState }).strict(),
  },
  read: {
    input: z.object({ path: z.string().min(1) }).strict(),
    output: z.discriminatedUnion("status", [
      z
        .object({
          status: z.literal("read"),
          path: z.string(),
          content: z.string(),
          truncated: z.boolean(),
          bytes: z.number().int(),
        })
        .strict(),
      z.object({ status: z.literal("failed"), error: z.string() }).strict(),
    ]),
  },
  projectSkills: {
    experimental_retryable: true,
    input: z.object({ directory: z.string().min(1) }).strict(),
    output: z
      .object({
        root: z.string(),
        skills: z.array(
          z
            .object({
              name: z.string(),
              description: z.string(),
              path: z.string(),
              files: z.array(z.string()),
            })
            .strict(),
        ),
      })
      .strict(),
  },
  write: {
    input: z
      .object({ id: commandId, path: z.string().min(1), content: z.string() })
      .strict(),
    output: changeOutcome,
  },
  edit: {
    input: z
      .object({
        id: commandId,
        path: z.string().min(1),
        oldText: z.string().min(1),
        newText: z.string(),
      })
      .strict(),
    output: changeOutcome,
  },
});
