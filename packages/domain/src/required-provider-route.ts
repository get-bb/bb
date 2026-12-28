import { z } from "zod";

export const REQUIRED_PROVIDER_ROUTE_METADATA_KEY = "bb.requiredProviderRoute";
const providerRouteEnvNameSchema = z.string().regex(/^[A-Z_][A-Z0-9_]*$/u);
export const requiredProviderRouteSchema = z
  .object({
    providerId: z.string().min(1),
    marker: z
      .object({
        name: providerRouteEnvNameSchema,
        value: z.string().min(1),
      })
      .strict(),
    requiredEnv: z.array(providerRouteEnvNameSchema).min(1),
  })
  .strict();
