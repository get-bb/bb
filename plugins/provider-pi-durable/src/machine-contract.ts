import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const MAX_EXEC_OUTPUT_CHARS = 200_000;
export const MAX_READ_CHARS = 200_000;
export const DEFAULT_EXEC_TIMEOUT_MS = 120_000;
export const MAX_EXEC_TIMEOUT_MS = 600_000;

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
  exec: {
    input: z
      .object({
        callId: z.string().min(1),
        command: z.string().min(1),
        cwd: z.string().nullable(),
        timeoutMs: z.number().int().positive().max(MAX_EXEC_TIMEOUT_MS),
      })
      .strict(),
    output: z
      .object({
        cwd: z.string(),
        exitCode: z.number().int().nullable(),
        output: z.string(),
        truncated: z.boolean(),
        timedOut: z.boolean(),
        durationMs: z.number(),
        startError: z.string().nullable(),
      })
      .strict(),
  },
  read: {
    experimental_retryable: true,
    input: z.object({ path: z.string().min(1) }).strict(),
    output: z
      .object({
        path: z.string(),
        content: z.string(),
        truncated: z.boolean(),
        bytes: z.number().int(),
      })
      .strict(),
  },
  write: {
    input: z.object({ path: z.string().min(1), content: z.string() }).strict(),
    output: z
      .object({
        path: z.string(),
        created: z.boolean(),
        bytes: z.number().int(),
        diff: z.string(),
      })
      .strict(),
  },
  edit: {
    input: z
      .object({
        path: z.string().min(1),
        oldText: z.string().min(1),
        newText: z.string(),
      })
      .strict(),
    output: z.object({ path: z.string(), diff: z.string() }).strict(),
  },
});

export const machineHostSignals = {
  execOutput: {
    payload: z.object({ callId: z.string(), text: z.string() }).strict(),
  },
} as const;
