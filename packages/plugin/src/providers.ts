import * as v from "valibot";
import { defineService, local, method } from "./contract.js";

const id = v.pipe(v.string(), v.nonEmpty());
const model = v.object({
  id: v.string(),
  model: v.string(),
  reasoningDiscovery: v.picklist(["known", "unknown"]),
  supportedReasoningEfforts: v.array(v.object({ reasoningEffort: v.string() })),
  defaultReasoningEffort: v.string(),
});
export const modelCatalog = v.object({
  models: v.array(model),
  selectedOnlyModels: v.array(model),
  modelLoadError: v.nullable(v.object({ providerId: id, code: id })),
});
export const modelQuery = v.strictObject({
  environmentId: id,
  selectedModel: v.optional(id),
});
export const Providers = defineService("providers", {
  list: method({
    id,
    output: v.array(
      v.object({
        id,
        available: v.boolean(),
        capabilities: v.object({ permissionModes: v.array(id) }),
      }),
    ),
  }),
  models:
    local<
      (
        providerId: string,
        input: v.InferOutput<typeof modelQuery>,
        signal?: AbortSignal,
      ) => Promise<v.InferOutput<typeof modelCatalog>>
    >(),
});
