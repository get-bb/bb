import { useQuery } from "@tanstack/react-query";
import { providerInfoSchema } from "@bb/domain";
import { Providers } from "@get-bb/plugin";
import { useService } from "@get-bb/plugin/app";
import { readAgainOn } from "./queries";
import { remembered } from "./remembered";

export const PROVIDERS_KEY = ["providers", "list"];
const lastProviders = remembered("providers", providerInfoSchema.array());
export const providerChanges = readAgainOn(
  "config-changed",
  "provider-registrations-changed",
  "host-connected",
  "host-disconnected",
  "provider-cli-status-changed",
);

export function useProviders() {
  const providers = useService(Providers);
  return useQuery({
    queryKey: PROVIDERS_KEY,
    queryFn: async ({ signal }) => {
      const list = await providers.list({ signal });
      lastProviders.write(list);
      return list;
    },
    staleTime: 60_000,
    placeholderData: () => {
      const last = lastProviders.read();
      return last?.length ? last : undefined;
    },
    meta: providerChanges,
  });
}
