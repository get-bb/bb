import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { setMembership } from "@/lib/membership";
import { personTextColor } from "@/lib/person-color";
import { sdk } from "@/lib/sdk";
import { currentPersonQueryKey, peopleQueryKey } from "./query-keys";
import { systemConfigQueryOptions } from "./system-queries";

export function useSharingEnabled(): boolean {
  const { data } = useQuery({ ...systemConfigQueryOptions(), enabled: false });
  return data?.experiments.sharing === true;
}

export function useCurrentPerson() {
  return useQuery({
    queryKey: currentPersonQueryKey(),
    queryFn: ({ signal }) => sdk.experimental_people.me({ signal }),
    enabled: useSharingEnabled(),
  });
}

export function useMembershipSync(): void {
  const isMember = useCurrentPerson().data?.person?.isOwner === false;
  useEffect(() => setMembership(isMember), [isMember]);
}

export interface OtherPerson {
  name: string;
  textColor: string;
}

const NAME_IS_LOADING = "\u00a0";

export function useOtherPerson(userId: string | undefined): OtherPerson | null {
  const myId = useCurrentPerson().data?.person?.id;
  const isOther = userId !== undefined && myId !== undefined && userId !== myId;
  const { data } = useQuery({
    queryKey: peopleQueryKey(),
    queryFn: ({ signal }) => sdk.experimental_people.list({ signal }),
    enabled: isOther,
  });
  if (!isOther) return null;
  if (data === undefined) return { name: NAME_IS_LOADING, textColor: "" };
  return {
    name: data.people.find(({ id }) => id === userId)?.name ?? "Someone",
    textColor: personTextColor(data.people, userId),
  };
}
