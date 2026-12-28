import { defineService, method } from "@get-bb/plugin";
import { z } from "zod";
import { MEMORY_KINDS, type MemoryKind } from "./memory-kinds.js";

export type MemoryScope = "global" | "project";

export interface MemoryRecord {
  id: string;
  scope: MemoryScope;
  projectId: string | null;
  name: string;
  summary: string;
  details: string;
  kind: MemoryKind;
  tags: string[];
  importance: number;
  pinned: boolean;
  sourceThreadId: string | null;
  writeReason: string;
  version: number;
  createdAt: number;
  updatedAt: number;
}

const memoryKindSchema = z.enum(MEMORY_KINDS);
const memoryRecordSchema: z.ZodType<MemoryRecord> = z
  .object({
    id: z.string(),
    scope: z.enum(["global", "project"]),
    projectId: z.string().nullable(),
    name: z.string(),
    summary: z.string(),
    details: z.string(),
    kind: memoryKindSchema,
    tags: z.array(z.string()),
    importance: z.number().int().min(0).max(100),
    pinned: z.boolean(),
    sourceThreadId: z.string().nullable(),
    writeReason: z.string(),
    version: z.number().int().positive(),
    createdAt: z.number(),
    updatedAt: z.number(),
  })
  .strict();

const memoryUpdateInputSchema = z
  .object({
    id: z.string(),
    expectedVersion: z.number().int().positive(),
    summary: z.string(),
    details: z.string(),
    kind: memoryKindSchema,
    tags: z.array(z.string()),
    importance: z.number().int().min(0).max(100),
    pinned: z.boolean(),
  })
  .strict();

export const Memory = defineService("memory", {
  listMemories: method({
    access: "own",
    output: z.object({ memories: z.array(memoryRecordSchema) }).strict(),
    alias: "listMemories",
  }),
  updateMemory: method({
    access: "own",
    input: memoryUpdateInputSchema,
    output: z.object({ memory: memoryRecordSchema }).strict(),
    alias: "updateMemory",
  }),
  deleteMemory: method({
    access: "own",
    input: z
      .object({
        id: z.string(),
        expectedVersion: z.number().int().positive(),
      })
      .strict(),
    output: z
      .object({
        deleted: z
          .object({ id: z.string(), version: z.number().int().positive() })
          .strict(),
      })
      .strict(),
    alias: "deleteMemory",
  }),
});
