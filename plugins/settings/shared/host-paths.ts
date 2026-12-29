import { useMemo } from "react";
import { skipToken, useQuery } from "@tanstack/react-query";
import { Hosts } from "@get-bb/plugin";
import { useService } from "@get-bb/plugin/app";
import { readAgainOn } from "./queries";

type PathExistence = Readonly<Record<string, boolean>>;

export function useHostPathExistence(
  hostId: string | null,
  paths: readonly string[],
): PathExistence {
  const hosts = useService(Hosts);
  const sorted = useMemo(() => [...new Set(paths)].sort(), [paths]);
  const query = useQuery({
    queryKey: ["host-paths", hostId, sorted],
    queryFn:
      hostId !== null && sorted.length > 0
        ? async ({ signal }) =>
            (await hosts.pathsExist(hostId, { paths: sorted, signal }))
              .existence
        : skipToken,
    staleTime: 10_000,
    meta: readAgainOn("project-sources-changed"),
  });
  return query.data ?? {};
}

export function isHostPathMissing(
  existence: PathExistence,
  path: string,
): boolean {
  return existence[path] === false;
}
