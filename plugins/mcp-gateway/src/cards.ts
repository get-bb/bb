import { z } from "zod";

export const DIGEST_PATTERN = /^[0-9a-f]{64}$/u;
const digestSchema = z.string().regex(DIGEST_PATTERN);
const proposalIdSchema = z.string().min(1).max(64);

export const cardRowSchema = z.strictObject({
  label: z.string(),
  value: z.string(),
  mono: z.boolean(),
  detail: z.string().nullable(),
});
export type CardRow = z.infer<typeof cardRowSchema>;

export const projectsChoiceSchema = z.enum(["all", "project"]);
export type ProjectsChoice = z.infer<typeof projectsChoiceSchema>;
export const threadsChoiceSchema = z.enum(["every", "thread", "none"]);
export type ThreadsChoice = z.infer<typeof threadsChoiceSchema>;

export const audienceChoiceSchema = z.strictObject({
  projects: projectsChoiceSchema,
  threads: threadsChoiceSchema,
  digest: digestSchema,
});
export type AudienceChoice = z.infer<typeof audienceChoiceSchema>;

export const audiencePickerSchema = z.strictObject({
  projects: z
    .array(
      z.strictObject({
        value: projectsChoiceSchema,
        label: z.string(),
        detail: z.string(),
      }),
    )
    .min(1),
  threads: z
    .array(
      z.strictObject({
        value: threadsChoiceSchema,
        label: z.string(),
        detail: z.string(),
      }),
    )
    .min(1),
  choices: z.array(audienceChoiceSchema).min(1),
});
export type AudiencePicker = z.infer<typeof audiencePickerSchema>;

export const approvalPayloadSchema = z.strictObject({
  proposalId: proposalIdSchema,
  digest: digestSchema,
  audience: audiencePickerSchema.nullable(),
  title: z.string(),
  rows: z.array(cardRowSchema),
  warnings: z.array(z.string()),
  requestedBy: z.string(),
  reason: z.string().nullable(),
  approveLabel: z.string(),
  destructive: z.boolean(),
  cardAddress: z.string().optional(),
});
export type ApprovalPayload = z.infer<typeof approvalPayloadSchema>;

export const approvalResponseSchema = z.discriminatedUnion("decision", [
  z.strictObject({
    decision: z.literal("approve"),
    proposalId: proposalIdSchema,
    digest: digestSchema,
  }),
  z.strictObject({
    decision: z.literal("decline"),
    proposalId: proposalIdSchema,
  }),
]);
export type ApprovalResponse = z.infer<typeof approvalResponseSchema>;

export const toolApprovalPayloadSchema = z.strictObject({
  proposalId: proposalIdSchema,
  digest: digestSchema,
  title: z.string(),
  rows: z.array(cardRowSchema),
  warnings: z.array(z.string()),
  note: z.string(),
});
export type ToolApprovalPayload = z.infer<typeof toolApprovalPayloadSchema>;

export const toolApprovalDecisionSchema = z.enum(["once", "thread", "decline"]);
export type ToolApprovalDecision = z.infer<typeof toolApprovalDecisionSchema>;

export const toolApprovalResponseSchema = z.strictObject({
  decision: toolApprovalDecisionSchema,
  proposalId: proposalIdSchema,
  digest: digestSchema,
});
export type ToolApprovalResponse = z.infer<typeof toolApprovalResponseSchema>;

export const SECRET_VALUE_MAX_LENGTH = 8192;
export const secretValueSchema = z
  .string()
  .trim()
  .min(1, "enter a value")
  .max(SECRET_VALUE_MAX_LENGTH, "the value is too long")
  .refine((value) => !/[\r\n\0]/u.test(value), "the value must be one line");

export const SECRET_AREA_MAX_LENGTH = 16384;
export const secretAreaValueSchema = z
  .string()
  .trim()
  .min(1, "enter a value")
  .max(SECRET_AREA_MAX_LENGTH, "the value is too long")
  .refine((value) => !value.includes("\0"), "the value has a null byte");

export const secretDisplaySchema = z.enum(["masked", "plain", "area"]);
export type SecretDisplay = z.infer<typeof secretDisplaySchema>;

export function secretValueSchemaFor(display: SecretDisplay | undefined) {
  return display === "area" ? secretAreaValueSchema : secretValueSchema;
}

export const secretFieldSchema = z.strictObject({
  name: z.string(),
  description: z.string().nullable(),
  placeholder: z.string().nullable(),
  display: secretDisplaySchema.optional(),
});
export type SecretField = z.infer<typeof secretFieldSchema>;

export const secretPayloadSchema = z.strictObject({
  proposalId: proposalIdSchema,
  digest: digestSchema,
  title: z.string(),
  description: z.string(),
  fields: z.array(secretFieldSchema).min(1),
  saveLabel: z.string(),
});
export type SecretPayload = z.infer<typeof secretPayloadSchema>;

export const secretResponseSchema = z.strictObject({
  proposalId: proposalIdSchema,
  digest: digestSchema,
  values: z.record(z.string(), z.string().max(SECRET_AREA_MAX_LENGTH)),
});
export type SecretResponse = z.infer<typeof secretResponseSchema>;

export function keyPlaceholder(name: string): string | null {
  return name.toLowerCase() === "authorization"
    ? "Paste the key; bb sends it as Bearer"
    : null;
}
