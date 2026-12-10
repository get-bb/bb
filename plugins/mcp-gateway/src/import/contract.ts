import { z } from "zod";
import type { ConnectionOrigin } from "../connections.js";
import type { Connection } from "../service.js";

export const importSourceSchema = z.enum([
  "claude-user",
  "claude-project",
  "mcp-json",
  "codex-config",
  "opencode",
  "gemini",
]);
export type ImportSource = z.infer<typeof importSourceSchema>;

export const foundServerSchema = z.strictObject({
  key: z.string(),
  source: importSourceSchema,
  agent: z.string(),
  path: z.string(),
  name: z.string(),
  transport: z.enum(["http", "sse", "stdio"]),
  url: z.string().nullable(),
  command: z.string().nullable(),
  args: z.array(z.string()),
  cwd: z.string().nullable(),
  envNames: z.array(z.string()),
  headerNames: z.array(z.string()),
  needsValues: z.array(z.string()),
  importable: z.boolean(),
  reason: z.string().nullable(),
  existing: z.string().nullable(),
});
export type FoundServer = z.infer<typeof foundServerSchema>;

export const importScanInputSchema = z.strictObject({
  hostId: z.string().min(1),
  projectPath: z.string().min(1).nullable().default(null),
});

export const importScanSchema = z.strictObject({
  hostId: z.string(),
  hostName: z.string(),
  projectPath: z.string().nullable(),
  found: z.array(foundServerSchema),
  unreadable: z.array(z.strictObject({ path: z.string(), error: z.string() })),
});
export type ImportScan = z.infer<typeof importScanSchema>;

export const importApplyInputSchema = z.strictObject({
  hostId: z.string().min(1),
  projectPath: z.string().min(1).nullable().default(null),
  keys: z.array(z.string()).min(1).max(50),
  homeProjectId: z.string().min(1).nullable().default(null),
  enabled: z.boolean().default(true),
});

export interface ImportApplied {
  added: { connection: Connection; needsValues: string[] }[];
  skipped: { key: string; reason: string }[];
}

export interface ImportService {
  scan(input: z.input<typeof importScanInputSchema>): Promise<ImportScan>;

  apply(
    input: z.input<typeof importApplyInputSchema>,
    origin: Pick<ConnectionOrigin, "createdBy">,
  ): Promise<ImportApplied>;
}
