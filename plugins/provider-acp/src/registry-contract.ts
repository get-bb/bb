import { defineService, method } from "@get-bb/plugin";
import { z } from "zod";

export const registryAgentSchema = z.object({
  id: z.string(),
  name: z.string(),
  version: z.string(),
  description: z.string(),
  repository: z.string().nullable(),
  website: z.string().nullable(),
  authors: z.array(z.string()),
  license: z.string().nullable(),
  launch: z
    .object({
      kind: z.enum(["npx", "uvx"]),
      package: z.string(),
      args: z.array(z.string()),
      env: z.record(z.string(), z.string()),
    })
    .nullable(),
  binaryPlatforms: z.array(z.string()),
});

const registryAgentViewSchema = registryAgentSchema.extend({
  providerId: z.string(),
  status: z.enum([
    "available",
    "added",
    "update-available",
    "built-in",
    "manual-install",
  ]),
  command: z.string().nullable(),
  icon: z.string().nullable(),
});

const registryViewSchema = z.object({
  fetchedAt: z.number().nullable(),
  error: z.string().nullable(),
  agents: z.array(registryAgentViewSchema),
});
export type AcpRegistryView = z.infer<typeof registryViewSchema>;

const agentIdInputSchema = z.object({ id: z.string().min(1) }).strict();

export const AcpRegistry = defineService("provider-acp", {
  listRegistry: method({
    input: z.object({ refresh: z.boolean() }).strict(),
    output: registryViewSchema,
    alias: "listRegistry",
  }),
  addRegistryAgent: method({
    input: agentIdInputSchema,
    output: registryViewSchema,
    alias: "addRegistryAgent",
  }),
  removeAgent: method({
    input: agentIdInputSchema,
    output: registryViewSchema,
    alias: "removeAgent",
  }),
});
