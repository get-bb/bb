import { useMemo } from "react";
import { usePanelParams } from "./navigation";
import { readPluginBrowseParams } from "@bb/shared-ui/lib/plugin-browse";

export function usePluginCollectionParams() {
  const { params: searchParams, change: changeSearchParams } = usePanelParams();
  const browseParams = useMemo(
    () => readPluginBrowseParams(searchParams),
    [searchParams],
  );
  return {
    searchParams,
    ...browseParams,
    changeSearchParams,
  };
}
