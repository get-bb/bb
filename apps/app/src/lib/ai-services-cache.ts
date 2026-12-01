import {
  systemAiServicesResponseSchema,
  type SystemAiServicesResponse,
} from "@bb/server-contract";
import { createLastKnownCache } from "@/lib/last-known-cache";

const aiServicesCache = createLastKnownCache({
  prefix: "bb.ai-services",
  version: "1",
  schema: systemAiServicesResponseSchema,
});

const AI_SERVICES_CACHE_KEY = aiServicesCache.key("all");

export function readCachedAiServicesView(): SystemAiServicesResponse | null {
  return aiServicesCache.read(AI_SERVICES_CACHE_KEY);
}

export function writeCachedAiServicesView(
  view: SystemAiServicesResponse,
): void {
  aiServicesCache.write(AI_SERVICES_CACHE_KEY, view);
}
