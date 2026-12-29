import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { setMembership, useIsMember } from "@/lib/membership";
import { personTextColor } from "@/lib/person-color";
import { sdk } from "@/lib/sdk";
import {
  currentPersonQueryKey,
  managedHostsQueryKey,
  peopleQueryKey,
} from "./query-keys";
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

export function useManagedHostIds(
  hosts: readonly { id: string }[] | undefined,
): ReadonlySet<string> | null {
  const isMember = useIsMember();
  const { data } = useQuery({
    queryKey: managedHostsQueryKey((hosts ?? []).map(({ id }) => id)),
    queryFn: async ({ signal }) =>
      (await sdk.experimental_people.shared({ signal })).machines
        .filter(({ mayChange }) => mayChange)
        .map(({ id }) => id),
    enabled: isMember && hosts !== undefined,
  });
  return useMemo(() => (isMember ? new Set(data) : null), [data, isMember]);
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
