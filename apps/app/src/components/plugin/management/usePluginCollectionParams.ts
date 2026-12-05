import { useCallback, useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { readPluginBrowseParams } from "@bb/shared-ui/lib/plugin-browse";

export function usePluginCollectionParams() {
  const [searchParams, setSearchParams] = useSearchParams();
  const browseParams = useMemo(
    () => readPluginBrowseParams(searchParams),
    [searchParams],
  );
  const changeSearchParams = useCallback(
    (change: (next: URLSearchParams) => void, replace = true) => {
      setSearchParams(
        (current) => {
          const next = new URLSearchParams(current);
          change(next);
          return next;
        },
        { replace },
      );
    },
    [setSearchParams],
  );
  return {
    searchParams,
    ...browseParams,
    changeSearchParams,
  };
}
