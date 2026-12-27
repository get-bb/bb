import { defineService, method } from "@get-bb/plugin";
import { z } from "zod";

export const MAX_READ_CHARS = 200_000;
export const DEFAULT_EXEC_TIMEOUT_MS = 120_000;
export const MAX_EXEC_TIMEOUT_MS = 600_000;
export const MAX_LONG_EXEC_TIMEOUT_MS = 4 * 60 * 60_000;

export const MAX_READ_WAIT_MS = 30_000;
export const PUT_CHUNK_BYTES = 4 * 1024 * 1024;
export const PICTURE_FILE_MAX_BYTES = 64 * 1024 * 1024;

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

export const MachineHost = defineService(
  "bb--harness/machine",
  {
    describe: method({
      retryable: true,
      output: z
        .object({
          hostname: z.string(),
          platform: z.string(),
          homeDirectory: z.string(),
        })
        .strict(),
    }),
    commandStart: method({
      input: z
        .object({
          id: commandId,
          command: z.string().min(1),
          cwd: z.string().nullable(),
          env: z.record(
            z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/u),
            z.string(),
          ),
          timeoutMs: z.number().int().positive().max(MAX_LONG_EXEC_TIMEOUT_MS),
        })
        .strict(),
      output: z.object({ started: z.boolean() }).strict(),
    }),
    commandRead: method({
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
          shell: z.enum(["bash", "sh", "cmd"]).nullable(),
          timedOut: z.boolean(),
          truncated: z.boolean(),
          killed: z.boolean(),
          durationMs: z.number().nullable(),
        })
        .strict(),
    }),
    commandKill: method({
      input: z.object({ id: commandId }).strict(),
      output: z.object({ state: commandState }).strict(),
    }),
    read: method({
      input: z
        .object({
          path: z.string().min(1),
          offset: z.number().int().nonnegative().optional(),
          picture: z
            .object({
              maxEdge: z.number().int().positive(),
              maxPixels: z.number().int().positive(),
              maxBytes: z.number().int().positive(),
            })
            .strict()
            .nullable()
            .optional(),
        })
        .strict(),
      output: z.discriminatedUnion("status", [
        z
          .object({
            status: z.literal("read"),
            path: z.string(),
            content: z.string(),
            truncated: z.boolean(),
            chars: z.number().int(),
            bytes: z.number().int(),
          })
          .strict(),
        z
          .object({
            status: z.literal("picture"),
            path: z.string(),
            bytes: z.number().int(),
            mimeType: z.string(),
            width: z.number().int().nullable(),
            height: z.number().int().nullable(),
            shown: z
              .object({
                data: z.string(),
                mimeType: z.string(),
                width: z.number().int(),
                height: z.number().int(),
              })
              .strict()
              .nullable(),
            refusal: z.string().nullable(),
          })
          .strict(),
        z.object({ status: z.literal("failed"), error: z.string() }).strict(),
      ]),
    }),
    projectSkills: method({
      retryable: true,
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
    }),
    write: method({
      input: z
        .object({ id: commandId, path: z.string().min(1), content: z.string() })
        .strict(),
      output: changeOutcome,
    }),
    putFile: method({
      input: z
        .object({
          id: commandId,
          path: z.string().min(1),
          offset: z.number().int().nonnegative(),
          data: z.string(),
          size: z.number().int().nonnegative(),
          sha256: z.string().regex(/^[0-9a-f]{64}$/u),
        })
        .strict(),
      output: z.union([
        z
          .object({
            status: z.literal("received"),
            next: z.number().int().nonnegative(),
          })
          .strict(),
        changeOutcome,
      ]),
    }),
    edit: method({
      input: z
        .object({
          id: commandId,
          path: z.string().min(1),
          oldText: z.string().min(1),
          newText: z.string(),
        })
        .strict(),
      output: changeOutcome,
    }),
  },
  { on: "host" },
);
