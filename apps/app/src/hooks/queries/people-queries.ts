import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { setMembership } from "@/lib/membership";
import { sdk } from "@/lib/sdk";
import { currentPersonQueryKey, peopleQueryKey } from "./query-keys";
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
