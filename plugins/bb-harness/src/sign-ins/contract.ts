import { defineService, method, state } from "@get-bb/plugin";
import { z } from "zod";

const kindSchema = z.enum(["subscription", "key"]);

export const signInSchema = z.object({
  kind: kindSchema,
  subscription: z.boolean(),
  at: z.number(),
  expiresAt: z.number().optional(),
  models: z.number(),
});
export type SignIn = z.infer<typeof signInSchema>;

export const signInAccountSchema = signInSchema.extend({
  id: z.string(),
  label: z.string(),
  isDefault: z.boolean(),
  ranOut: z.boolean().optional(),
});
export type SignInAccount = z.infer<typeof signInAccountSchema>;

export const signInProviderSchema = z.object({
  id: z.string(),
  name: z.string(),
  featured: z.boolean(),
  methods: z.array(
    z.object({
      kind: kindSchema,
      label: z.string(),
      subscription: z.boolean(),
    }),
  ),
  signIn: signInSchema.nullable(),
  accounts: z.array(signInAccountSchema),
  multipleAccounts: z.boolean(),
});
export type SignInProvider = z.infer<typeof signInProviderSchema>;

export const signInStepSchema = z.object({
  id: z.string(),
  rev: z.number(),
  provider: z.string(),
  kind: kindSchema,
  status: z.enum(["waiting", "done", "failed", "cancelled"]),
  prompt: z
    .object({
      id: z.string(),
      type: z.enum(["text", "secret", "select", "manual_code"]),
      message: z.string(),
      allowEmpty: z.boolean().optional(),
      placeholder: z.string().optional(),
      options: z
        .array(
          z.object({
            id: z.string(),
            label: z.string(),
            description: z.string().optional(),
          }),
        )
        .optional(),
    })
    .nullable(),
  authUrl: z
    .object({ url: z.string(), instructions: z.string().optional() })
    .nullable(),
  deviceCode: z
    .object({
      userCode: z.string(),
      verificationUri: z.string(),
      expiresAt: z.number().optional(),
    })
    .nullable(),
  progress: z.string().nullable(),
  notes: z.array(
    z.object({
      message: z.string(),
      links: z
        .array(z.object({ url: z.string(), label: z.string().optional() }))
        .optional(),
    }),
  ),
  error: z.string().nullable(),
});
export type SignInStepView = z.infer<typeof signInStepSchema>;

export const signInsListSchema = z.object({
  holder: z.literal("server"),
  providers: z.array(signInProviderSchema),
});
export type SignInsList = z.infer<typeof signInsListSchema>;

export const SIGN_INS_TAG = "sign-ins";

export const SignInsService = defineService("bb--harness", {
  list: state({
    alias: "signIns.list",
    tags: () => [SIGN_INS_TAG],
    output: signInsListSchema,
  }),
  start: method({
    alias: "signIns.start",
    input: z.object({
      provider: z.string().min(1),
      kind: kindSchema,
      account: z.string().min(1).optional(),
      add: z.boolean().optional(),
    }),
    output: signInStepSchema,
  }),
  step: method({
    alias: "signIns.step",
    input: z.object({
      id: z.string().min(1),
      rev: z.number().optional(),
      waitMs: z.number().min(0).max(25_000).optional(),
    }),
    output: signInStepSchema,
  }),
  answer: method({
    alias: "signIns.answer",
    input: z.object({
      id: z.string().min(1),
      promptId: z.string().min(1),
      value: z.string().max(8_192),
    }),
    output: signInStepSchema,
  }),
  cancel: method({
    alias: "signIns.cancel",
    input: z.object({ id: z.string().min(1) }),
    output: signInStepSchema,
  }),
  setKey: method({
    alias: "signIns.setKey",
    input: z.object({
      provider: z.string().min(1),
      key: z.string().min(1).max(8_192),
      account: z.string().min(1).optional(),
      add: z.boolean().optional(),
    }),
    output: signInProviderSchema,
  }),
  signOut: method({
    alias: "signIns.signOut",
    input: z.object({
      provider: z.string().min(1),
      account: z.string().min(1).optional(),
    }),
    output: signInProviderSchema,
  }),
  rename: method({
    alias: "signIns.rename",
    input: z.object({
      provider: z.string().min(1),
      account: z.string().min(1),
      label: z.string().max(80),
    }),
    output: signInProviderSchema,
  }),
  setDefault: method({
    alias: "signIns.setDefault",
    input: z.object({
      provider: z.string().min(1),
      account: z.string().min(1),
    }),
    output: signInProviderSchema,
  }),
});
