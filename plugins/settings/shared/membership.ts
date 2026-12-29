import { useQuery } from "@tanstack/react-query";
import { People } from "@get-bb/plugin";
import { useService } from "@get-bb/plugin/app";
import { useSystemConfig } from "./config";
import { readAgainOn } from "./queries";

export function useIsMember(): boolean {
  const people = useService(People);
  const sharing = useSystemConfig()?.experiments.sharing === true;
  const { data } = useQuery({
    queryKey: ["me"],
    queryFn: () => people.me(),
    enabled: sharing,
    meta: readAgainOn("people-changed"),
  });
  return data?.isOwner === false;
}
