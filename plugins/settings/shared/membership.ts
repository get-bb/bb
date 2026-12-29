import { useQuery } from "@tanstack/react-query";
import { People } from "@get-bb/plugin";
import { useService } from "@get-bb/plugin/app";
import { useSystemConfig } from "./config";
import { readAgainOn } from "./queries";

export function useMembership(): boolean | null {
  const people = useService(People);
  const config = useSystemConfig();
  const sharing = config?.experiments.sharing === true;
  const { data, isLoading } = useQuery({
    queryKey: ["me"],
    queryFn: () => people.me(),
    enabled: sharing,
    meta: readAgainOn("people-changed"),
  });
  return config === null || isLoading ? null : data?.isOwner === false;
}

export function useIsMember(): boolean {
  return useMembership() === true;
}
