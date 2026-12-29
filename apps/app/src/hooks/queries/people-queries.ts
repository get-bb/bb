import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { setMembership, useIsMember } from "@/lib/membership";
import { sdk } from "@/lib/sdk";
import {
  currentPersonQueryKey,
  managedHostsQueryKey,
  peopleQueryKey,
} from "./query-keys";
import { systemConfigQueryOptions } from "./system-queries";

/** From the config that the app has already; it asks for nothing itself. */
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

/**
 * The machines that somebody other than the owner may change. Null for the
 * owner, who may change all of them.
 */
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

/** Keeps `useIsMember` right. Called once, by the app itself. */
export function useMembershipSync(): void {
  const isMember = useCurrentPerson().data?.person?.isOwner === false;
  useEffect(() => setMembership(isMember), [isMember]);
}

/**
 * The name of somebody else, for what they wrote or answered. Null for
 * yourself, so nothing changes while one person uses a bb.
 */
export function useNameOfOther(userId: string | undefined): string | null {
  const { data: me } = useCurrentPerson();
  const { data } = useQuery({
    queryKey: peopleQueryKey(),
    queryFn: ({ signal }) => sdk.experimental_people.list({ signal }),
    enabled: userId !== undefined && me?.several === true,
  });
  if (userId === undefined || userId === me?.person?.id) return null;
  return data?.people.find(({ id }) => id === userId)?.name ?? null;
}
